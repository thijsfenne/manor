// Per-cut modules, so the other fourteen cuts of the family stay out of the bundle.
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular'
import { Geist_400Regular_Italic } from '@expo-google-fonts/geist/400Regular_Italic'
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium'
import { Geist_500Medium_Italic } from '@expo-google-fonts/geist/500Medium_Italic'
import { useFonts } from 'expo-font'
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, useNavigationContainerRef } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef } from 'react'
import { AppState, TextInput, useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardController, KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { ConnectionProvider, useConnection } from '@/providers/ConnectionProvider'
import { WorkspaceProvider } from '@/providers/WorkspaceProvider'
import { WindowInsetsProvider } from '@/lib/windowInsets'
import { lockPortrait } from '@/lib/viewerOrientation'
import { chatIdFromNotificationResponse, Notifications } from '@/lib/notifications'
import { notificationOpen, tabsStand } from '@/lib/notificationRoute'
import { NoticeStack } from '@/components/NoticeStack'
import { NotificationFaces } from '@/components/NotificationFaces'
import { colors } from '@/theme'
import { benchLaunchChat, benchMark, benchStartup, benchTour } from '@/lib/bench'

benchMark('js', benchStartup())

// The first use of AppState asks iOS a question that waits for its main thread. Asked here
// it answers at once; asked by the first screen, while iOS mounts that screen, it held the
// chat list back by about 0.1 s.
void AppState.currentState

/** How long after the first render iOS prepares its keyboard. */
const KEYBOARD_PRELOAD_MS = 1500

export default function RootLayout() {
  const scheme = useColorScheme()
  // The app declares every orientation so a full-screen viewer may turn with the phone
  // (see `useTurnsWithPhone`); everything else is held upright from here.
  useEffect(lockPortrait, [])
  // Preparing the keyboard keeps the first tap in a composer quick, but holds the main thread
  // for about 0.3 s. The provider does it during the start, in front of the chat list, so it
  // waits here until that list stands. It borrows the focus, so an input that already has it
  // keeps it: that keyboard is up or on its way and needs no preparing.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!KeyboardController.isVisible() && TextInput.State.currentlyFocusedInput() === null) KeyboardController.preload()
    }, KEYBOARD_PRELOAD_MS)
    return () => clearTimeout(timer)
  }, [])
  // The four cuts of the UI face, from the app bundle rather than the network. Nothing
  // renders until they are registered: an unknown family falls back to the system font
  // silently, which would show as one frame of the wrong typeface on every cold start.
  const [fontsLoaded] = useFonts({
    Geist_400Regular,
    Geist_500Medium,
    Geist_400Regular_Italic,
    Geist_500Medium_Italic,
  })

  useEffect(() => {
    if (fontsLoaded) benchMark('fonts')
  }, [fontsLoaded])
  if (!fontsLoaded) return null

  return (
    // The inbox rows swipe, and a swipe needs the gesture root above the navigator.
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* The chat composer sticks to the keyboard through the keyboard controller,
          which tracks the keyboard natively from this provider down. */}
      <KeyboardProvider preload={false}>
      <SafeAreaProvider>
      <WindowInsetsProvider>
        <ThemeProvider value={scheme === 'dark' ? DarkTheme : DefaultTheme}>
          <ConnectionProvider>
            <WorkspaceProvider>
              <NotificationNavigation />
              {/* The four tabs and every screen reached from them live one level down,
                  each in its tab's own stack (see `(tabs)/_layout.tsx`). */}
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
                <Stack.Screen name="(tabs)" />
              </Stack>
              <ForegroundNotices />
              <NotificationFaces />
              <StatusBar style="auto" />
            </WorkspaceProvider>
          </ConnectionProvider>
        </ThemeProvider>
      </WindowInsetsProvider>
      </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}

/** Lands a tapped push or an in-app notice on its chat, the same way for both. */
function useOpenNotified() {
  const navigation = useNavigationContainerRef()
  return useCallback((chatId: string) => {
    const open = notificationOpen(navigation.isReady() ? navigation.getRootState() : undefined, chatId)
    if (open === 'stay') return
    if (open === 'reset') router.dismissAll()
    router.push({ pathname: '/chat/[id]', params: { id: chatId } })
  }, [navigation])
}

/** Runs `then` once the tabs can take a push, which at a cold start is after the first screens. */
function useWhenTabsStand() {
  const navigation = useNavigationContainerRef()
  return useCallback((then: () => void) => {
    const stand = () => navigation.isReady() && tabsStand(navigation.getRootState())
    if (stand()) {
      then()
      return
    }
    const stop = navigation.addListener('state', () => {
      if (!stand()) return
      stop()
      then()
    })
    return stop
  }, [navigation])
}

function NotificationNavigation() {
  const response = Notifications.useLastNotificationResponse()
  const { ready, origin } = useConnection()
  const openNotified = useOpenNotified()
  const whenTabsStand = useWhenTabsStand()
  const handled = useRef<string | null>(null)
  const noMac = ready && origin === null

  useEffect(() => void benchTour(), [])
  useEffect(() => {
    const chatId = benchLaunchChat()
    if (chatId !== null) return whenTabsStand(() => openNotified(chatId))
  }, [openNotified, whenTabsStand])

  useEffect(() => {
    const chatId = chatIdFromNotificationResponse(response)
    const responseId = response?.notification.request.identifier ?? null
    if (chatId === null || responseId === null || handled.current === responseId) return
    const take = () => {
      handled.current = responseId
      void Notifications.clearLastNotificationResponseAsync()
    }
    // Without a Mac there is no chat to open, and it must not open after the next pairing.
    if (noMac) {
      take()
      return
    }
    return whenTabsStand(() => {
      take()
      openNotified(chatId)
    })
  }, [noMac, openNotified, response, whenTabsStand])

  return null
}

function ForegroundNotices() {
  const openNotified = useOpenNotified()
  return <NoticeStack onOpen={(target) => {
    if ('chatId' in target) openNotified(target.chatId)
    else if (target.page === 'scheduled') router.push('/routines')
  }} />
}

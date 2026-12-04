import type { AgentConfig } from '@manor/contracts'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { BackHandler, Keyboard, StyleSheet, View, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { ReduceMotion, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { AgentPage } from '@/components/AgentPage'
import { DM_OVERVIEW_HEADER_HEIGHT } from '@/components/DmIdentity'
import { EdgeScrim, SCRIM_REACH, ScrimInsetsContext } from '@/components/EdgeScrim'
import { pagerSettle } from '@/lib/pagerSettle'
import { colors } from '@/theme'

const SPRING = { damping: 26, stiffness: 240, mass: 0.8, overshootClamping: true }
/** Downward travel before a swipe is the page's to close; sideways, it is nobody's. */
const ACTIVE_Y = 14
const FAIL_X = 14
/** A slow release closes the page once it is a third of the way down, as a sheet does. */
const STAYS_OPEN_ABOVE = 2 / 3
/** Reduced motion swaps the slide for a fade this long. */
const FADE_MS = 200

interface AgentOverlayProps {
  agent: AgentConfig
  chatId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 0 closed, 1 open; owned by the chat, since its header's face and name follow it too. */
  progress: SharedValue<number>
}

/**
 * Her overview, slid up from the bottom over her DM. It lives inside the chat rather than
 * as a pushed screen so the header's face and name can stay above it: the page slides
 * under them while the pill behind the name goes and her role settles under it. Close in the header, Android's
 * back and a swipe down from the top of the page close it. Reduced motion fades it instead.
 * It slides and never scales, which keeps the safe-area insets inside it true.
 */
export function AgentOverlay({ agent, chatId, open, onOpenChange, progress }: AgentOverlayProps) {
  const { height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const still = useReducedMotion()
  const navigation = useNavigation()
  // Where the page is heading, so a swipe's own settle is not restarted without its speed
  // when the `open` it reports comes back.
  const heading = useSharedValue<0 | 1>(open ? 1 : 0)
  // Where the page was when the finger took it, and the finger's travel at the moment the
  // page started to follow: a swipe that begins on scrolled content scrolls it home first
  // and only then pulls the page down, and one that grabs the page on its way up holds it there.
  const dragStart = useSharedValue(1)
  const dragFrom = useSharedValue(0)
  const scrollY = useSharedValue(0)
  // Mounted the moment it opens, and unmounted only once it has slid away again.
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)

  // The stack's back swipe would leave the chat with the page still over it.
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !open })
    return () => navigation.setOptions({ gestureEnabled: true })
  }, [open, navigation])

  // The composer's keys belong to the chat under the page. On focus only: a list opened
  // from the page stands on top and takes its own back.
  useFocusEffect(useCallback(() => {
    if (!open) return
    Keyboard.dismiss()
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onOpenChange(false)
      return true
    })
    return () => sub.remove()
  }, [open, onOpenChange]))

  /** Moves the page to `to` (1 is open); `velocity` in progress per second carries a fling on. */
  const animateTo = useCallback((to: 0 | 1, velocity: number) => {
    'worklet'
    heading.set(to)
    const settled = (finished?: boolean) => {
      'worklet'
      if (finished !== true || heading.get() !== 0) return
      // The next opening mounts the page fresh, at its top.
      scrollY.set(0)
      runOnJS(setMounted)(false)
    }
    // The fade is the reduced motion, so the system setting must not skip it too.
    progress.set(still
      ? withTiming(to, { duration: FADE_MS, reduceMotion: ReduceMotion.Never }, settled)
      : withSpring(to, { ...SPRING, velocity }, settled))
  }, [heading, progress, scrollY, still])

  // The face in the header, the header's close and Android's back move it without a swipe.
  // Closing first lets go of the keys, which blurs a Name or Title field while it is still
  // mounted, so the edit in it saves.
  useEffect(() => {
    const to = open ? 1 : 0
    if (!open && mounted) Keyboard.dismiss()
    if (heading.get() !== to) animateTo(to, 0)
  }, [open, mounted, heading, animateTo])

  // A swipe can close before React hears of it, so it lets go of the keys itself, while a
  // Name or Title field is still mounted to save on blur. A plain function: the worklet may
  // call it but cannot carry `Keyboard` across to the UI thread.
  const swiped = useCallback((stays: boolean) => {
    if (!stays) Keyboard.dismiss()
    onOpenChange(stays)
  }, [onOpenChange])

  const scroll = Gesture.Native()
  const pan = Gesture.Pan()
    .enabled(open)
    .activeOffsetY(ACTIVE_Y)
    .failOffsetX([-FAIL_X, FAIL_X])
    .simultaneousWithExternalGesture(scroll)
    .onStart(() => {
      dragStart.set(progress.get())
      dragFrom.set(0)
    })
    .onUpdate((event) => {
      // Content scrolled down takes the swipe until it is back at its top.
      if (progress.get() >= 1 && scrollY.get() > 0) {
        dragFrom.set(event.translationY)
        return
      }
      progress.set(Math.min(1, dragStart.get() - (event.translationY - dragFrom.get()) / height))
    })
    .onEnd((event, success) => {
      if (progress.get() >= 1) return
      const to = pagerSettle(progress.get(), event.velocityY, !success, heading.get(), STAYS_OPEN_ABOVE)
      // Reported before the move, as the pager does, so the `open` effect finds it under way.
      heading.set(to)
      runOnJS(swiped)(to === 1)
      animateTo(to, -event.velocityY / height)
    })

  const sheet = useAnimatedStyle(() => (still
    ? { opacity: progress.get() }
    : { transform: [{ translateY: (1 - progress.get()) * height }] }))
  const top = insets.top + DM_OVERVIEW_HEADER_HEIGHT
  const scrimInsets = useMemo(() => ({ top, bottom: insets.bottom }), [top, insets.bottom])

  if (!mounted) return null
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        pointerEvents={open ? 'auto' : 'none'}
        style={[StyleSheet.absoluteFill, styles.sheet, sheet]}
      >
        <ScrimInsetsContext.Provider value={scrimInsets}>
          <View style={[styles.body, { paddingTop: top, paddingBottom: insets.bottom }]}>
            <AgentPage agent={agent} chatId={chatId} key={agent.id} swipe={{ gesture: scroll, scrollY }} />
          </View>
        </ScrimInsetsContext.Provider>
        <EdgeScrim edge="bottom" height={insets.bottom + SCRIM_REACH} />
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  sheet: { zIndex: 1, backgroundColor: colors.background },
  body: { flex: 1 },
})

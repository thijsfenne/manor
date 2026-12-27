/*
 * THESIS: A subagent reads as its own conversation one step behind the chat that started it, watched and never written to.
 * FIRST VIEWPORT: Back and the task above, where it runs and how it started, then its work, with the way to the parent where the composer would be.
 */
import { chatSubagents, subagentStateOf, subagentTask } from '@manor/client-runtime/turn-trace'
import { chatOf, personaOf, rowsOf, subagentSummaryOf, threadOf, withSessionTitle } from '@manor/client-runtime/state'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSharedValue } from 'react-native-reanimated'

import { ConnectGate } from '@/components/ConnectGate'
import { ChatHeader } from '@/components/ChatHeader'
import { SubagentConversation } from '@/components/SubagentConversation'
import { Text } from '@/components/Text'
import { useWorkspace, useWorkspaceSocket } from '@/providers/WorkspaceProvider'
import { SubagentDirectory } from '@/lib/subagentContext'
import { colors, fonts, spacing } from '@/theme'

export default function SubagentScreen() {
  const { callId, chatId, rootId } = useLocalSearchParams<{ callId: string; chatId: string; rootId: string }>()
  return <ConnectGate><SubagentContent callId={callId} chatId={chatId} key={`${chatId}:${callId}`} rootId={rootId} /></ConnectGate>
}

/**
 * `chatId` is the chat whose turn launched this subagent, which for a nested one is its
 * parent's own thread. `rootId` is the chat at the top of the line, which holds the
 * thread while this screen shows it.
 */
function SubagentContent({ callId, chatId, rootId }: { callId: string; chatId: string; rootId: string }) {
  const { workspace, status, openSubagentThread, openThreadInBackground, retainChats, prepareSubagentRetain } = useWorkspace()
  const launchThread = threadOf(workspace, chatId)
  const launchLoaded = launchThread.hasSnapshot
  const subagent = useMemo(
    () => chatSubagents(rowsOf(launchThread)).find((candidate) => candidate.step.toolCallId === callId),
    [launchThread, callId],
  )
  const childId = subagent?.step.subagent?.childChatId
  const summaryOf = useCallback((id: string) => subagentSummaryOf(workspace, id), [workspace.subagents, workspace.threads])
  // The child's own turn rows read the directory from context, as the chat screen's do.
  const listedSubagents = workspace.subagents
  const directory = useMemo(() => (id: string) => listedSubagents.find((child) => child.id === id), [listedSubagents])
  const connected = status === 'live'
  // A new socket holds neither thread, so what is shown is asked for again on it.
  const socket = useWorkspaceSocket()
  const handoffCancelRef = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    handoffCancelRef.current?.()
    handoffCancelRef.current = null
  }, [])

  // Retain the launch chain without marking parent chats viewed/read, and use a separate
  // effect for `childId` so resolving it never drops the parent's ref-count to zero.
  useFocusEffect(useCallback(() => retainChats([chatId, rootId]), [chatId, retainChats, rootId]))
  useFocusEffect(useCallback(() => {
    if (childId !== undefined) return retainChats([childId])
  }, [childId, retainChats]))

  // Reload the launch thread in the background if it was evicted (e.g. after switching tabs
  // on a finished >4 MB chat) so this screen never hangs on "Loading subagent…".
  const requestedLaunchRef = useRef<string | null>(null)
  useFocusEffect(useCallback(() => {
    if (!connected || socket === 0 || launchLoaded || chatId === '') {
      requestedLaunchRef.current = null
      return
    }
    const key = `${chatId}:${rootId}`
    if (requestedLaunchRef.current !== key) {
      requestedLaunchRef.current = key
      if (chatId === rootId) openThreadInBackground(chatId)
      else openSubagentThread(chatId, rootId)
    }
    return () => { requestedLaunchRef.current = null }
  }, [chatId, connected, socket, launchLoaded, openSubagentThread, openThreadInBackground, rootId]))

  useFocusEffect(useCallback(() => {
    if (connected && socket > 0 && childId !== undefined) openSubagentThread(childId, rootId)
  }, [childId, connected, socket, openSubagentThread, rootId]))

  const parentLabel = useMemo(() => {
    if (chatId !== rootId) return summaryOf(chatId)?.title ?? 'Subagent'
    const chat = chatOf(workspace, chatId)
    if (chat === null) return 'Chat'
    return chat.kind === 'dm' ? personaOf(workspace.bots, chat.memberIds[0] ?? 'unknown').name : withSessionTitle(chat).title
  }, [chatId, rootId, summaryOf, workspace.chats, workspace.bots])

  // The way in was a push, so the parent stands underneath with its place kept.
  const openParent = useCallback(() => {
    if (router.canGoBack()) {
      prepareSubagentRetain([chatId, rootId])
      router.back()
    } else if (chatId === rootId) {
      prepareSubagentRetain([rootId])
      router.replace({ pathname: '/chat/[id]', params: { id: chatId } })
    } else {
      router.replace('/')
    }
  }, [chatId, prepareSubagentRetain, rootId])
  const openChild = useCallback((nextCallId: string) => {
    if (childId === undefined) return
    handoffCancelRef.current = prepareSubagentRetain([childId, chatId, rootId])
    router.push({ pathname: '/subagent/[callId]', params: { callId: nextCallId, chatId: childId, rootId } })
  }, [chatId, childId, prepareSubagentRetain, rootId])

  const scrollY = useSharedValue(0)
  const title = subagent === undefined ? 'Subagent' : subagentTask(subagent.step)
  const header = (
    <ChatHeader
      botIds={[]}
      bots={workspace.bots}
      onBack={openParent}
      scrollY={scrollY}
      subtitle={connected ? parentLabel : status === 'connecting' ? 'Connecting…' : 'Offline'}
      title={title}
    />
  )

  if (subagent === undefined) {
    return (
      <View style={styles.screen}>
        {header}
        <View style={styles.missing}>
          <Text style={styles.missingText}>{launchThread.hasSnapshot ? 'This subagent is no longer in the chat.' : 'Loading subagent…'}</Text>
        </View>
      </View>
    )
  }

  return (
    <SubagentDirectory.Provider value={directory}>
    <View style={styles.screen}>
      <SubagentConversation
        bots={workspace.bots}
        connected={connected}
        onOpenChild={openChild}
        onOpenParent={openParent}
        scrollY={scrollY}
        state={subagentStateOf(subagent, summaryOf)}
        subagent={subagent}
        summary={childId === undefined ? undefined : summaryOf(childId)}
        childId={childId}
      />
      {header}
    </View>
    </SubagentDirectory.Provider>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  missingText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, textAlign: 'center' },
})

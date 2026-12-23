/*
 * THESIS: One quiet Sessions list makes open work and settled history legible: projects first, standalone Sessions below; it refuses a grouped card dashboard.
 * OWN-WORLD: Quiet House neutrals, flat edge-to-edge rows, muted metadata, persona accents, and rounded floating native chrome.
 * STORY: the user sees what needs attention, finds finished threads, and starts a project conversation on their Mac with one hand.
 * FIRST VIEWPORT: The Sessions title sits above active rows; Settled follows; a New session button sits at the bottom right, searching lives in the Search tab. Compose keeps context through project and host-folder selection with native sheet motion.
 * FORM: Operate, a messaging inbox.
 * FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
 */
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CircleCheckIcon from '@hugeicons/core-free-icons/CircleCheckIcon'
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import FolderOffIcon from '@hugeicons/core-free-icons/FolderOffIcon'
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon'
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import type { AgentConfig } from '@manor/contracts'
import { EmptyState } from '@/components/EmptyState'
import { ProjectMark } from '@/components/ProjectMark'
import { markLetters } from '@manor/client-runtime/project-icons'
import {
  inbox,
  projectThreads,
  sameStructure,
  type InboxChat,
  type ProjectThreadRow,
} from '@manor/client-runtime/state'
import { sessionsListEmpty } from '@manor/client-runtime/session-overview-ui'
import { router } from 'expo-router'
import { memo, useCallback, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import ReanimatedSwipeable, {
  type SwipeableMethods,
  type SwipeableProps,
} from 'react-native-gesture-handler/ReanimatedSwipeable'
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { ConnectGate } from '@/components/ConnectGate'
import { DisclosureChevron } from '@/components/DisclosureChevron'
import { ScrimFlatList } from '@/components/EdgeScrim'
import { GlassPressable } from '@/components/GlassPressable'
import { KeyboardFooter } from '@/components/KeyboardFooter'
import { SectionScaffold } from '@/components/SectionScaffold'
import { UsageButton } from '@/components/UsageButton'
import { SessionMark } from '@/components/SessionMark'
import { Text } from '@/components/Text'
import { relativeTime } from '@/lib/time'
import { useWorkspaceActions, useWorkspaceListed, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { colors, fonts, glassTints, radius, spacing, squircle, tracking, useScheme } from '@/theme'
import { useBenchScreen } from '@/lib/bench'

type InboxRow =
  | { kind: 'section-header'; key: string; label: string; first?: true }
  | { kind: 'thread'; key: string; row: ProjectThreadRow }
  | { kind: 'standalone-empty'; key: string; projectWorkOpen: boolean }
  | { kind: 'active'; key: string; entry: InboxChat }
  | { kind: 'settled-header'; key: string; count: number }
  | { kind: 'settled'; key: string; entry: InboxChat }

/** The settled history pages in at the end of the scroll, twenty rows at a time. */
const INITIAL_SETTLED_COUNT = 20
const SETTLED_PAGE_SIZE = 20

/** The running Session count beside a project thread. */
const runningLabel = (count: number): string => `${count} running`

export default function HomeScreen() {
  return (
    <ConnectGate>
      <ProjectInbox />
    </ConnectGate>
  )
}

function ProjectInbox() {
  const listed = useWorkspaceListed()
  const hasDirectory = useWorkspaceSelector((workspace) => workspace.hasDirectory)
  const status = useWorkspaceStatus()
  const { openChat, prefetchChat, setChatSettled } = useWorkspaceActions()
  const insets = useSafeAreaInsets()
  const scheme = useScheme()
  const [settledOpen, setSettledOpen] = useState(true)
  const [visibleSettled, setVisibleSettled] = useState(INITIAL_SETTLED_COUNT)
  // The desktop sidebar's two sections from the same selectors (2026-10-12): Projects,
  // whose rows carry the Sessions their thread started, then Sessions, which leaves
  // those Sessions out. The Search tab still reaches every Session, a thread's included.
  // Subscribed via `useWorkspaceListed` so this screen stays completely idle while
  // individual threads load, fill or stream behind an open chat.
  const agents = listed.agents
  const directory = useMemo(() => inbox(listed, { hideThreadSessions: true }), [listed])
  const threads = useMemo(() => projectThreads(listed), [listed])
  const rows = useMemo<InboxRow[]>(() => {
    const result: InboxRow[] = []
    // Project threads first, in the projects' own order, then the Sessions no thread started.
    if (threads.length > 0) {
      result.push({ kind: 'section-header', key: 'projects-header', label: 'Project threads', first: true })
      result.push(...threads.map((row) => ({ kind: 'thread' as const, key: `thread:${row.chat.id}`, row })))
      result.push({ kind: 'section-header', key: 'standalone-header', label: 'Standalone sessions' })
      if (directory.unsettled.length === 0) {
        result.push({ kind: 'standalone-empty', key: 'standalone-empty', projectWorkOpen: threads.some((row) => row.running > 0 || row.waiting) })
      }
    }
    result.push(...directory.unsettled.map((entry) => ({
      kind: 'active' as const,
      key: `active:${entry.chat.id}`,
      entry,
    })))
    if (directory.settled.length > 0) {
      result.push({ kind: 'settled-header', key: 'settled-header', count: directory.settled.length })
      if (settledOpen) {
        // Only the first page is a row; the rest arrives via onEndReached.
        result.push(...directory.settled.slice(0, visibleSettled).map((entry) => ({
          kind: 'settled' as const,
          key: `settled:${entry.chat.id}`,
          entry,
        })))
      }
    }
    return result
  }, [directory.settled, directory.unsettled, settledOpen, threads, visibleSettled])
  useBenchScreen('sessions', rows.length > 0)

  const loadMoreSettled = () => {
    if (!settledOpen || directory.settled.length <= visibleSettled) return
    setVisibleSettled((count) => Math.min(count + SETTLED_PAGE_SIZE, directory.settled.length))
  }

  const enterChat = useCallback((chatId: string) => {
    openChat(chatId)
    router.push({ pathname: '/chat/[id]', params: { id: chatId } })
  }, [openChat])

  const empty = hasDirectory
    ? { title: 'No Sessions yet', copy: 'Start one with New session below.' }
    : status === 'offline'
      ? { title: 'No connection to your Mac', copy: 'Open Manor on your Mac.' }
      : status === 'connecting'
        ? { title: 'Connecting to your Mac' }
        : { title: 'Loading Sessions' }

  const toolbar = (scrim: ReactNode) => (
    <KeyboardFooter enabled={false} sink={insets.bottom} pointerEvents="box-none" style={styles.toolbarArea}>
      {scrim}
      <View pointerEvents="box-none" style={styles.toolbar}>
        <GlassPressable
          accessibilityLabel="New session"
          fallbackColor={colors.text}
          fallbackStyle={styles.buttonShadow}
          hitSlop={6}
          onPress={() => router.push('/new-chat')}
          radius={25}
          tintColor={glassTints.primary[scheme]}
        >
          <View style={styles.newSessionContent}>
            <Text maxFontSizeMultiplier={1.35} style={styles.newSessionLabel}>New session</Text>
          </View>
        </GlassPressable>
      </View>
    </KeyboardFooter>
  )

  return (
    <SectionScaffold compactTitle title="Sessions" toolbar={toolbar} trailing={<UsageButton />}>
      <ScrimFlatList
        contentContainerStyle={[styles.list, rows.length === 0 && styles.emptyList]}
        data={rows}
        keyExtractor={(row) => row.key}
        onEndReached={loadMoreSettled}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={
          <EmptyState icon={CellsIcon} title={empty.title} body={empty.copy} />
        }
        renderItem={({ item }) => {
          if (item.kind === 'section-header') {
            return (
              <View style={[styles.sectionHeader, item.first === true && styles.sectionHeaderFirst]}>
                <Text accessibilityRole="header" style={styles.settledLabel}>{item.label}</Text>
              </View>
            )
          }
          if (item.kind === 'standalone-empty') {
            // No button: New session floats over this list at all times.
            return <EmptyState compact icon={directory.settled.length === 0 || item.projectWorkOpen ? CellsIcon : CircleCheckIcon} title={sessionsListEmpty(directory.settled.length, item.projectWorkOpen)} />
          }
          if (item.kind === 'thread') {
            return <ThreadRow row={item.row} time={relativeTime(item.row.lastActivityAt)} onPrefetch={prefetchChat} onEnter={enterChat} />
          }
          if (item.kind === 'settled-header') {
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: settledOpen }}
                onPress={() => setSettledOpen((open) => !open)}
                style={({ pressed }) => [styles.settledHeader, pressed && styles.pressed]}
              >
                <DisclosureChevron open={settledOpen}>
                  <HugeiconsIcon color={colors.dim} icon={ArrowDown01Icon} size={16} strokeWidth={1.7} />
                </DisclosureChevron>
                <Text style={styles.settledLabel}>Settled</Text>
                <Text style={styles.settledCount}>{item.count}</Text>
              </Pressable>
            )
          }
          return (
            <SessionRow
              agents={agents}
              entry={item.entry}
              onEnter={enterChat}
              onPrefetch={prefetchChat}
              onSettle={setChatSettled}
              settled={item.kind === 'settled'}
              time={relativeTime(item.entry.chat.lastMessageAt)}
            />
          )
        }}
      />
    </SectionScaffold>
  )
}

/**
 * A Session with its swipe. The list is built again on every change in any chat, so a row
 * compares what it shows; `time` comes from the list, since a row that keeps still would not age.
 */
const SessionRow = memo(function SessionRow({ entry, settled, agents, time, onPrefetch, onEnter, onSettle }: {
  entry: InboxChat
  settled: boolean
  agents: AgentConfig[]
  time: string
  onPrefetch: (chatId: string) => void
  onEnter: (chatId: string) => void
  onSettle: (chatId: string, settled: boolean) => boolean
}) {
  const chatId = entry.chat.id
  const Row = settled ? SettledRow : ActiveRow
  return (
    <SettleSwipe settled={settled} onSwipe={() => onSettle(chatId, !settled)}>
      <Row agents={agents} entry={entry} onPress={() => onEnter(chatId)} onPressIn={() => onPrefetch(chatId)} time={time} />
    </SettleSwipe>
  )
}, sameStructure)

/**
 * The library types its children against the React 18 typings it ships with, which
 * reject this app's React 19 `ReactNode`. Same component, this app's element type.
 */
const Swipeable = ReanimatedSwipeable as unknown as ComponentType<
  Omit<SwipeableProps, 'children'> & { children?: ReactElement; ref?: Ref<SwipeableMethods> }
>

/** How wide the action under a swiped row is, and how far a swipe has to go to fire it. */
const SWIPE_ACTION_WIDTH = 96

/**
 * Swipe a row left to settle it, or to pick a settled one back up. The row leaves
 * the list under the finger on the optimistic update; when the send fails (Mac
 * offline) the row is closed again rather than left hanging on a promise.
 */
function SettleSwipe({
  settled,
  onSwipe,
  children,
}: {
  settled: boolean
  onSwipe: () => boolean
  children: ReactElement
}) {
  const ref = useRef<SwipeableMethods>(null)
  return (
    <Swipeable
      friction={2}
      overshootRight={false}
      ref={ref}
      renderRightActions={(_progress, drag) => <SwipeAction drag={drag} settled={settled} />}
      rightThreshold={SWIPE_ACTION_WIDTH * 0.75}
      onSwipeableWillOpen={() => {
        // Only a right panel exists, so any open is the settle gesture; the direction
        // the library reports is the row's travel, which this must not depend on.
        onSwipe()
        // A refused send must not leave the row sitting open on a promise.
        ref.current?.close()
      }}
    >
      {children}
    </Swipeable>
  )
}

function SwipeAction({ drag, settled }: { drag: SharedValue<number>; settled: boolean }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: drag.value + SWIPE_ACTION_WIDTH }] }))
  return (
    <Animated.View style={[styles.swipeAction, settled ? styles.swipeUnsettle : styles.swipeSettle, style]}>
      <HugeiconsIcon color={colors.onPrimary} icon={settled ? Undo02Icon : Tick02Icon} size={20} strokeWidth={2} />
      <Text style={styles.swipeLabel}>{settled ? 'Unsettle' : 'Settle'}</Text>
    </Animated.View>
  )
}

function ActiveRow({
  entry,
  agents,
  time,
  onPressIn,
  onPress,
}: {
  entry: InboxChat
  agents: AgentConfig[]
  time: string
  onPressIn: () => void
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityLabel={`Open ${entry.chat.title}`}
      accessibilityRole="button"
      onPressIn={onPressIn}
      onPress={onPress}
      style={({ pressed }) => [styles.activeRow, pressed && styles.rowPressed]}
    >
      {/* The room first, the conversation second, as on the desktop. */}
      <View style={styles.rowMeta}>
        {entry.noProject === true
          ? <HugeiconsIcon color={colors.muted} icon={FolderOffIcon} size={14} strokeWidth={1.7} />
          : <ProjectMark color={entry.projectColor} icon={entry.projectIcon} letters={entry.projectLetters} size={14} src={entry.projectIconSrc} strokeWidth={1.7} />}
        <Text numberOfLines={1} style={styles.projectName}>
          {entry.noProject === true ? 'No project' : entry.projectName || 'Project'}
          {entry.viaThread === true ? <Text style={styles.viaThread}>{' via project thread'}</Text> : null}
        </Text>
        <Standing entry={entry} time={time} />
      </View>
      <View style={styles.titleRow}>
        <Text numberOfLines={1} style={styles.chatTitle}>{entry.chat.title}</Text>
        <SessionMark agents={agents} chat={entry.chat} stackSize={24} />
      </View>
    </Pressable>
  )
}

/**
 * A project, which opens its thread. Its Sessions live behind it, so the right side
 * carries the one thing they want: a dot when the user has a move, else the ones running, else
 * when it last spoke.
 */
const ThreadRow = memo(function ThreadRow({ row, time, onPrefetch, onEnter }: { row: ProjectThreadRow; time: string; onPrefetch: (chatId: string) => void; onEnter: (chatId: string) => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open project thread ${row.project.name}${row.waiting ? ', needs you' : ''}`}
      accessibilityRole="button"
      onPressIn={() => onPrefetch(row.chat.id)}
      onPress={() => onEnter(row.chat.id)}
      style={({ pressed }) => [styles.threadRow, pressed && styles.rowPressed]}
    >
      <ProjectMark color={row.project.color} icon={row.project.icon} letters={markLetters(row.project)} size={16} src={row.project.repoIconSrc} strokeWidth={1.7} />
      <Text numberOfLines={1} style={styles.threadName}>{row.project.name}</Text>
      {row.waiting ? (
        <View style={styles.waitingDot} />
      ) : row.running > 0 ? (
        <Text style={styles.time}>{runningLabel(row.running)}</Text>
      ) : (
        <Text style={styles.time}>{time}</Text>
      )}
    </Pressable>
  )
}, sameStructure)

/**
 * The top-right slot: what the chat wants from the user, or when it last spoke.
 * Waiting is the loudest, then Working, then Done for an unread answer.
 */
function Standing({ entry, time }: { entry: InboxChat; time: string }) {
  if (entry.waiting) return <Text style={styles.waiting}>Waiting</Text>
  if (entry.running) return <Text style={styles.runningText}>Working</Text>
  if (entry.unread) return <Text style={styles.doneText}>Done</Text>
  return <Text style={styles.time}>{time}</Text>
}

function SettledRow({ entry, agents, time, onPressIn, onPress }: { entry: InboxChat; agents: AgentConfig[]; time: string; onPressIn: () => void; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open settled Session ${entry.chat.title}`}
      accessibilityRole="button"
      onPressIn={onPressIn}
      onPress={onPress}
      style={({ pressed }) => [styles.quietRow, pressed && styles.rowPressed]}
    >
      <ProjectMark color={entry.projectColor} icon={entry.projectIcon} letters={entry.projectLetters} size={14} src={entry.projectIconSrc} strokeWidth={1.7} />
      <Text numberOfLines={1} style={styles.quietTitle}>{entry.chat.title}</Text>
      <SessionMark agents={agents} chat={entry.chat} />
      <Text style={styles.time}>{time}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  list: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingHorizontal: spacing.md,
  },
  emptyList: { flexGrow: 1 },
  activeRow: {
    minHeight: 72,
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    ...squircle,
  },
  rowPressed: { backgroundColor: colors.surface2 },
  rowMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  projectName: { flex: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 13 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  chatTitle: {
    flex: 1,
    color: colors.text,
    fontFamily: fonts.sans,
    fontSize: 17,
    fontWeight: '500',
    letterSpacing: -0.2,
    lineHeight: 22,
  },
  waiting: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  waitingDot: { width: 8, height: 8, borderRadius: radius.round, backgroundColor: colors.warning },
  runningText: { color: colors.busy, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  doneText: { color: colors.ok, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  time: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12, fontVariant: ['tabular-nums'] },
  sectionHeader: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
  },
  sectionHeaderFirst: { marginTop: 0 },
  threadRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    ...squircle,
  },
  threadName: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 17, fontWeight: '500', letterSpacing: -0.2 },
  viaThread: { color: colors.dim, fontFamily: fonts.sans, fontSize: 13 },
  settledHeader: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
  },
  settledLabel: { flex: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 15, fontWeight: '500' },
  settledCount: { color: colors.dim, fontFamily: fonts.sans, fontSize: 13, fontVariant: ['tabular-nums'] },
  quietRow: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    ...squircle,
  },
  quietTitle: { flex: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 17, lineHeight: 22 },
  toolbarArea: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    left: 0,
    paddingTop: spacing.md,
  },
  toolbar: { width: '100%', maxWidth: 760, alignSelf: 'center', alignItems: 'flex-end' },
  newSessionContent: { height: 50, justifyContent: 'center', paddingHorizontal: spacing.xl },
  newSessionLabel: {
    color: colors.onPrimary,
    fontFamily: fonts.sans,
    fontSize: 17,
    fontWeight: '500',
    letterSpacing: tracking.body,
  },
  buttonShadow: {
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 8,
  },
  pressed: { opacity: 0.64 },
  swipeAction: {
    width: SWIPE_ACTION_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: radius.md,
    ...squircle,
  },
  swipeSettle: { backgroundColor: colors.ok },
  swipeUnsettle: { backgroundColor: colors.muted },
  swipeLabel: { color: colors.onPrimary, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
})

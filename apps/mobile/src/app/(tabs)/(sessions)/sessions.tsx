/*
 * THESIS: One quiet Sessions list makes open work and settled history legible: projects first, standalone Sessions below; it refuses a grouped card dashboard.
 * OWN-WORLD: Quiet House neutrals, flat edge-to-edge rows, muted metadata, persona accents, and rounded floating native chrome.
 * STORY: the user sees what needs attention, finds finished threads behind one line, and starts a project conversation on their Mac with one hand.
 * FIRST VIEWPORT: The Sessions title sits above active rows; one quiet Settled line ends the list beside the New session button at the bottom right and opens a sheet, searching lives in the Search tab. New session keeps context through project and host-folder selection with native sheet motion.
 * FORM: Operate, a messaging inbox.
 * FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
 */
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CircleCheckIcon from '@hugeicons/core-free-icons/CircleCheckIcon'
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon'
import FolderOffIcon from '@hugeicons/core-free-icons/FolderOffIcon'
import Tick02Icon from '@hugeicons/core-free-icons/Tick02Icon'
import Undo02Icon from '@hugeicons/core-free-icons/Undo02Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import type { BotConfig } from '@manor/contracts'
import { EmptyState } from '@/components/EmptyState'
import { ProjectMark } from '@/components/ProjectMark'
import { markLetters, projectIcon } from '@manor/client-runtime/project-icons'
import {
  inbox,
  projectThreads,
  sameStructure,
  type InboxChat,
  threadCount,
  type ProjectThreadRow,
  type WorkThreadRow,
} from '@manor/client-runtime/state'
import { sessionsListEmpty } from '@manor/client-runtime/session-overview-ui'
import { router } from 'expo-router'
import { memo, useCallback, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode, type Ref } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import ReanimatedSwipeable, {
  type SwipeableMethods,
  type SwipeableProps,
} from 'react-native-gesture-handler/ReanimatedSwipeable'
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { BRANCH_ROOM, Branches } from '@/components/Branches'
import { ConnectGate } from '@/components/ConnectGate'
import { ScrimFlatList } from '@/components/EdgeScrim'
import { GlassPressable } from '@/components/GlassPressable'
import { FOOTER_GAP, KeyboardFooter } from '@/components/KeyboardFooter'
import { SectionScaffold, TOOLBAR_SPACE } from '@/components/SectionScaffold'
import { Sheet } from '@/components/Sheet'
import { UsageButton } from '@/components/UsageButton'
import { SessionMark } from '@/components/SessionMark'
import { Text } from '@/components/Text'
import { relativeTime } from '@/lib/time'
import { useWorkspaceActions, useWorkspaceListed, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { colors, fonts, glassTints, radius, spacing, squircle, tracking, useScheme } from '@/theme'
import { useBenchScreen } from '@/lib/bench'

type InboxRow =
  | { kind: 'section-header'; key: string; label: string; divided?: true }
  | { kind: 'thread'; key: string; row: ProjectThreadRow }
  | { kind: 'work-thread'; key: string; row: WorkThreadRow; onward: boolean }
  | { kind: 'active'; key: string; entry: InboxChat }

/** The settled history pages in at the end of the scroll, twenty rows at a time. */
const SETTLED_PAGE_SIZE = 20

/** The height of New session and of the Settled line beside it. */
const TOOLBAR_CONTROL = 50

/** A work thread's row, which its piece of the line is drawn to the middle of. */
const WORK_THREAD_ROW = 44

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
  const [settledOpen, setSettledOpen] = useState(false)
  // The desktop sidebar's two sections from the same selectors (2026-10-12): Projects,
  // whose rows carry the Sessions their thread started, then Sessions, which leaves
  // those Sessions out. The Search tab still reaches every Session, a thread's included.
  // Subscribed via `useWorkspaceListed` so this screen stays completely idle while
  // individual threads load, fill or stream behind an open chat.
  const bots = listed.bots
  const directory = useMemo(() => inbox(listed, { hideThreadSessions: true }), [listed])
  const threads = useMemo(() => projectThreads(listed), [listed])
  const rows = useMemo<InboxRow[]>(() => {
    const result: InboxRow[] = []
    // Project threads first, in the projects' own order, then the Sessions no thread started.
    if (threads.length > 0) {
      result.push({ kind: 'section-header', key: 'projects-header', label: 'Project threads' })
      for (const row of threads) {
        result.push({ kind: 'thread', key: `thread:${row.chat.id}`, row })
        result.push(...row.threads.map((entry, index) => ({ kind: 'work-thread' as const, key: `work-thread:${entry.thread.id}`, row: entry, onward: index < row.threads.length - 1 })))
      }
      result.push({ kind: 'section-header', key: 'standalone-header', label: 'Standalone sessions', divided: true })
    }
    result.push(...directory.unsettled.map((entry) => ({
      kind: 'active' as const,
      key: `active:${entry.chat.id}`,
      entry,
    })))
    return result
  }, [directory.unsettled, threads])
  useBenchScreen('sessions', rows.length > 0)

  const settledCount = directory.settled.length
  const standaloneEmpty = threads.length > 0 && directory.unsettled.length === 0
  const projectWorkOpen = threads.some((row) => row.running > 0 || row.waiting)
  // The last row was unsettled: the sheet goes with the line that opened it, and stays gone.
  if (settledOpen && settledCount === 0) setSettledOpen(false)

  const enterChat = useCallback((chatId: string) => {
    openChat(chatId)
    router.push({ pathname: '/chat/[id]', params: { id: chatId } })
  }, [openChat])

  const closeSettled = useCallback(() => setSettledOpen(false), [])

  const empty = hasDirectory
    ? settledCount > 0 ? { title: sessionsListEmpty(settledCount) } : { title: 'No Sessions yet', copy: 'Start one with New session below.' }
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
        contentContainerStyle={[styles.list, (rows.length === 0 || standaloneEmpty || settledCount > 0) && styles.fillList, (standaloneEmpty || settledCount > 0) && styles.settledLineList]}
        data={rows}
        keyExtractor={(row) => row.key}
        ListEmptyComponent={
          <EmptyState icon={CellsIcon} title={empty.title} body={empty.copy} />
        }
        ListFooterComponent={
          <>
            {/* In the footer, the one part of the list that can take the room left over. No
                button: New session floats over this list at all times. */}
            {standaloneEmpty ? (
              <EmptyState compact icon={settledCount === 0 || projectWorkOpen ? CellsIcon : CircleCheckIcon} style={styles.standaloneEmpty} title={sessionsListEmpty(settledCount)} />
            ) : null}
            {settledCount > 0 ? (
              <Pressable
                accessibilityLabel={`Settled, ${settledCount}`}
                accessibilityRole="button"
                onPress={() => setSettledOpen(true)}
                style={({ pressed }) => [styles.settledLine, pressed && styles.pressed]}
              >
                <Text maxFontSizeMultiplier={1.35} style={styles.settledLabel}>Settled</Text>
                <Text maxFontSizeMultiplier={1.35} style={styles.settledCount}>{settledCount}</Text>
                <HugeiconsIcon color={colors.dim} icon={ArrowRight01Icon} size={16} strokeWidth={1.7} />
              </Pressable>
            ) : standaloneEmpty ? <View style={styles.settledRoom} /> : null}
          </>
        }
        ListFooterComponentStyle={standaloneEmpty ? styles.emptyFooter : settledCount > 0 && styles.settledFooter}
        renderItem={({ item }) => {
          if (item.kind === 'section-header') {
            return (
              <View style={[styles.sectionHeader, item.divided === true && styles.sectionHeaderDivided]}>
                <Text accessibilityRole="header" style={styles.sectionLabel}>{item.label}</Text>
              </View>
            )
          }
          if (item.kind === 'thread') {
            return <ThreadRow row={item.row} time={relativeTime(item.row.lastActivityAt)} onPrefetch={prefetchChat} onEnter={enterChat} />
          }
          if (item.kind === 'work-thread') {
            return <WorkThreadLine row={item.row} onward={item.onward} onPrefetch={prefetchChat} onEnter={enterChat} />
          }
          return (
            <SessionRow
              bots={bots}
              entry={item.entry}
              onEnter={enterChat}
              onPrefetch={prefetchChat}
              onSettle={setChatSettled}
              settled={false}
              time={relativeTime(item.entry.chat.lastMessageAt)}
            />
          )
        }}
      />
      <SettledSheet
        bots={bots}
        entries={directory.settled}
        onClose={closeSettled}
        onEnter={enterChat}
        onPrefetch={prefetchChat}
        onSettle={setChatSettled}
        open={settledOpen}
      />
    </SectionScaffold>
  )
}

interface SettledListProps {
  bots: BotConfig[]
  entries: InboxChat[]
  onPrefetch: (chatId: string) => void
  onEnter: (chatId: string) => void
  onSettle: (chatId: string, settled: boolean) => boolean
}

/** The settled history, behind the line at the foot of the list. */
function SettledSheet({ open, onClose, onEnter, ...list }: SettledListProps & { open: boolean; onClose: () => void }) {
  // Another screen cannot be pushed under a sheet iOS still presents, so the way on waits for it to go.
  const after = useRef<string | null>(null)
  const leave = useCallback((chatId: string) => {
    if (Platform.OS === 'ios') after.current = chatId
    onClose()
    if (Platform.OS !== 'ios') onEnter(chatId)
  }, [onClose, onEnter])
  const count = list.entries.length
  return (
    <Sheet
      onClose={onClose}
      onDismiss={() => {
        const chatId = after.current
        after.current = null
        if (chatId !== null) onEnter(chatId)
      }}
      open={open}
      subtitle={`${count} ${count === 1 ? 'Session' : 'Sessions'}`}
      title="Settled"
    >
      <SettledList {...list} onEnter={leave} />
    </Sheet>
  )
}

/** Its own component, so every opening of the sheet starts at the first page again. */
function SettledList({ bots, entries, onEnter, onPrefetch, onSettle }: SettledListProps) {
  const [visible, setVisible] = useState(SETTLED_PAGE_SIZE)
  return (
    <ScrimFlatList
      contentContainerStyle={[styles.list, styles.sheetList]}
      data={entries.slice(0, visible)}
      keyExtractor={(entry) => entry.chat.id}
      onEndReached={() => {
        if (visible < entries.length) setVisible(visible + SETTLED_PAGE_SIZE)
      }}
      onEndReachedThreshold={0.4}
      renderItem={({ item }) => (
        <SessionRow
          bots={bots}
          entry={item}
          onEnter={onEnter}
          onPrefetch={onPrefetch}
          onSettle={onSettle}
          settled
          time={relativeTime(item.chat.lastMessageAt)}
        />
      )}
    />
  )
}

/**
 * A Session with its swipe. The list is built again on every change in any chat, so a row
 * compares what it shows; `time` comes from the list, since a row that keeps still would not age.
 */
const SessionRow = memo(function SessionRow({ entry, settled, bots, time, onPrefetch, onEnter, onSettle }: {
  entry: InboxChat
  settled: boolean
  bots: BotConfig[]
  time: string
  onPrefetch: (chatId: string) => void
  onEnter: (chatId: string) => void
  onSettle: (chatId: string, settled: boolean) => boolean
}) {
  const chatId = entry.chat.id
  const Row = settled ? SettledRow : ActiveRow
  return (
    <SettleSwipe settled={settled} onSwipe={() => onSettle(chatId, !settled)}>
      <Row bots={bots} entry={entry} onPress={() => onEnter(chatId)} onPressIn={() => onPrefetch(chatId)} time={time} />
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

/** The room a Session works in: its project's mark, or a crossed-out folder without one. */
function RoomMark({ entry }: { entry: InboxChat }) {
  return entry.noProject === true
    ? <HugeiconsIcon color={colors.muted} icon={FolderOffIcon} size={14} strokeWidth={1.7} />
    : <ProjectMark color={entry.projectColor} icon={entry.projectIcon} letters={entry.projectLetters} size={14} src={entry.projectIconSrc} strokeWidth={1.7} />
}

function ActiveRow({
  entry,
  bots,
  time,
  onPressIn,
  onPress,
}: {
  entry: InboxChat
  bots: BotConfig[]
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
        <RoomMark entry={entry} />
        <Text numberOfLines={1} style={styles.projectName}>
          {entry.noProject === true ? 'No project' : entry.projectName || 'Project'}
        </Text>
        <Standing entry={entry} time={time} />
      </View>
      <View style={styles.titleRow}>
        <Text numberOfLines={1} style={styles.chatTitle}>{entry.chat.title}</Text>
        <SessionMark bots={bots} chat={entry.chat} stackSize={24} />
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

/** A work thread under the project it belongs to, on the line a Session hangs from its group. */
const WorkThreadLine = memo(function WorkThreadLine({ row, onward, onPrefetch, onEnter }: { row: WorkThreadRow; onward: boolean; onPrefetch: (chatId: string) => void; onEnter: (chatId: string) => void }) {
  const { thread, chat, waiting } = row
  return (
    <Pressable
      accessibilityLabel={`Open work thread ${thread.title}, ${row.done} of ${row.total} Sessions done${waiting ? ', needs you' : ''}`}
      accessibilityRole="button"
      onPressIn={() => onPrefetch(chat.id)}
      onPress={() => onEnter(chat.id)}
      style={({ pressed }) => [styles.threadRow, styles.workThreadRow, pressed && styles.rowPressed]}
    >
      <Branches centre={WORK_THREAD_ROW / 2} left={spacing.md} onward={onward} />
      <HugeiconsIcon color={colors.muted} icon={projectIcon(thread.icon)} size={16} strokeWidth={1.7} />
      <Text numberOfLines={1} style={styles.workThreadName}>{thread.title}</Text>
      {waiting ? <View style={styles.waitingDot} /> : null}
      <Text style={styles.time}>{threadCount(row)}</Text>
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

function SettledRow({ entry, bots, time, onPressIn, onPress }: { entry: InboxChat; bots: BotConfig[]; time: string; onPressIn: () => void; onPress: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open settled Session ${entry.chat.title}`}
      accessibilityRole="button"
      onPressIn={onPressIn}
      onPress={onPress}
      style={({ pressed }) => [styles.quietRow, pressed && styles.quietRowPressed]}
    >
      <RoomMark entry={entry} />
      <Text numberOfLines={1} style={styles.quietTitle}>{entry.chat.title}</Text>
      <SessionMark bots={bots} chat={entry.chat} />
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
  // The first row rests clear of the header's scrim.
  sheetList: { paddingTop: spacing.md },
  fillList: { flexGrow: 1 },
  // The line stands in the strip the scaffold keeps free for New session, level with it.
  settledLineList: { paddingBottom: FOOTER_GAP - TOOLBAR_SPACE },
  // Down to the foot of a short list, and clear of the last row of a long one.
  settledFooter: { marginTop: 'auto', paddingTop: spacing.md },
  // The empty state stands halfway between its heading and New session; the margin mirrors the heading's own.
  emptyFooter: { flexGrow: 1 },
  standaloneEmpty: { flexGrow: 1, marginBottom: spacing.xs },
  settledRoom: { height: TOOLBAR_CONTROL },
  activeRow: {
    minHeight: 64,
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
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
  // Close to its own rows, so the heading reads as theirs. Inset by margin, so the line is too.
  sectionHeader: { marginTop: spacing.sm, marginHorizontal: spacing.md, paddingBottom: spacing.xs },
  // The line between the two sections, halfway between the last row and the heading.
  sectionHeaderDivided: { marginTop: spacing.xl, paddingTop: spacing.xl, borderTopWidth: 1, borderTopColor: colors.line },
  threadRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    ...squircle,
  },
  threadName: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 17, fontWeight: '500', letterSpacing: -0.2 },
  workThreadRow: { minHeight: WORK_THREAD_ROW, paddingLeft: spacing.md + BRANCH_ROOM },
  workThreadName: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 15 },
  sectionLabel: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500' },
  // As tall as the New session button beside it, and only as wide as its words.
  settledLine: {
    height: TOOLBAR_CONTROL,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  settledLabel: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, fontWeight: '500' },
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
  quietRowPressed: { backgroundColor: colors.sheetPressed },
  quietTitle: { flex: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 17, lineHeight: 22 },
  toolbarArea: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    left: 0,
    paddingTop: spacing.md,
  },
  toolbar: { width: '100%', maxWidth: 760, alignSelf: 'center', alignItems: 'flex-end' },
  newSessionContent: { height: TOOLBAR_CONTROL, justifyContent: 'center', paddingHorizontal: spacing.xl },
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

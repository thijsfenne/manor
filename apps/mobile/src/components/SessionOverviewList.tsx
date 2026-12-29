import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon'
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import CancelCircleIcon from '@hugeicons/core-free-icons/CancelCircleIcon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CircleCheckIcon from '@hugeicons/core-free-icons/CircleCheckIcon'
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import HourglassIcon from '@hugeicons/core-free-icons/HourglassIcon'
import Progress03Icon from '@hugeicons/core-free-icons/Progress03Icon'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import type { BotConfig } from '@manor/contracts'
import { projectIcon } from '@manor/client-runtime/project-icons'
import { SESSION_ROW_TEXT, groupedOverview, needsUser, ownRowText, sectionCount, threadCardKey, trackCount, type GroupName, type SessionEntry, type SessionGroup as Group, type SessionOverview, type SessionOverviewGroup, type SessionOverviewRow, type ThreadUpdate } from '@manor/client-runtime/state'
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { QUIET_PAGE_SIZE, SESSION_OVERVIEW_EMPTY, isGroupFolded, isQuietSection, projectSessionsEmpty, readGroupFolds, readSessionOverviewUI, setGroupFolded, subscribeSessionOverviewUI, updateSessionOverviewUI } from '@manor/client-runtime/session-overview-ui'
import { Pressable, StyleSheet, View, useWindowDimensions, type ColorValue, type TextStyle } from 'react-native'
import Animated, { Easing, FadeIn, LayoutAnimationConfig, LinearTransition, ReduceMotion } from 'react-native-reanimated'

import '@/lib/sessionGroupFile'
import { BRANCH_ROOM, Branches } from '@/components/Branches'
import { DisclosureChevron } from '@/components/DisclosureChevron'
import { ScrimScrollView } from '@/components/EdgeScrim'
import { EmptyState } from '@/components/EmptyState'
import { PlanRing } from '@/components/PlanRing'
import { ProviderMark } from '@/components/ProviderMark'
import { SessionMark } from '@/components/SessionMark'
import { ShimmerText } from '@/components/ShimmerText'
import { Text } from '@/components/Text'
import { ThreadUpdateRow } from '@/components/ThreadUpdateRow'
import { relativeTime } from '@/lib/time'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

/** Project thread states use the same English labels and marks as the Mac; a fold with no rows drops to dim, and Waiting shows only with rows. */
const GROUPS: { id: SessionOverviewGroup; label: string; icon: IconSvgElement; tone: ColorValue }[] = [
  { id: 'waiting', label: 'Needs you', icon: AlertCircleIcon, tone: colors.warning },
  { id: 'working', label: 'Working', icon: Progress03Icon, tone: colors.busy },
  { id: 'background', label: 'Waiting', icon: HourglassIcon, tone: colors.muted },
  { id: 'settled', label: 'Settled', icon: CircleCheckIcon, tone: colors.dim },
]

/** The Mac's FOLD_TRAVEL: a fold rising from the foot with its first Session, and sinking back. Opening a fold glides its neighbours along the same way. */
const TRAVEL = LinearTransition.duration(360).easing(Easing.bezier(0.4, 0, 0.2, 1)).reduceMotion(ReduceMotion.System)
const JOIN = FadeIn.duration(360).reduceMotion(ReduceMotion.System)

/** A row under a group's head: a full touch target, taller only when the user's own text size needs it. */
const CHILD_HEIGHT = 44
const CHILD_LINE = 19

/** A fold's mark carries its colour only with rows, and Working only while one of them runs. */
const lit = (id: SessionOverviewGroup, entries: readonly SessionEntry[]) =>
  id === 'working' ? entries.some((entry) => entry.kind === 'group' ? entry.group.running : entry.row.status === 'working') : entries.length > 0

/**
 * A project thread's Sessions on the phone, grouped as the Mac's overview beside the
 * thread (2026-10-11), with the fold state they share. A tap opens the Session as its
 * own screen; Settled starts folded on every visit. Folds without live work sit at the
 * foot, and one rises from there when its first Session arrives, as on the Mac. A Session
 * gone quiet without a result stays under Working with the circle check (2026-11-28).
 * A Track and a Session that proposed others stand as a group, placed as on the Mac
 * (`groupedOverview`, 2026-12-26).
 */
export function SessionOverviewList({ threadId, overview, bots, updates, changeable, onOpen, onRevealProposal, onChangeAnswer }: {
  threadId: string
  overview: SessionOverview
  /** Resolves a Multiple session's faces, the way the home list does. */
  bots: BotConfig[]
  /** The thread's small updates, newest first, folded at the very foot; no fold while there are none. */
  updates: readonly ThreadUpdate[]
  /** The answers among them the user may still replace, by note id. */
  changeable: ReadonlyMap<string, unknown>
  onOpen: (chatId: string) => void
  /** Goes to a proposal's card in the thread, where its Accept is. */
  onRevealProposal: (rowKey: string) => void
  onChangeAnswer: (noteId: string) => void
}) {
  const read = () => readSessionOverviewUI(threadId)
  // Settled folds again when the overview closes, so each visit from the thread starts on
  // what is live. A Session pushed over the overview keeps it mounted, and its unfold.
  useEffect(() => () => updateSessionOverviewUI(threadId, (current) => ({ ...current, open: { ...current.open, settled: false } })), [threadId])
  const { open: unfolded, visibleSettled } = useSyncExternalStore(subscribeSessionOverviewUI, read, read)
  const folds = useSyncExternalStore(subscribeSessionOverviewUI, readGroupFolds, readGroupFolds)
  const grouped = useMemo(() => groupedOverview(overview), [overview])
  const shownSettled = grouped.settled.slice(0, visibleSettled)
  const moreSettled = grouped.settled.length - shownSettled.length
  const live = GROUPS.filter(({ id }) => !isQuietSection(id) && grouped[id].length > 0)
  const started = overview.settled.length + overview.archived.length + overview.tracks.length > 0
  const none = projectSessionsEmpty(started)
  // A row without a Session leads to its card, in this thread or in the Track that holds it.
  const follow = (entry: SessionOverviewRow, chatId?: string) =>
    entry.chat !== null ? onOpen(entry.chat.id) : chatId === undefined ? onRevealProposal(threadCardKey(entry)) : onOpen(chatId)
  const row = (entry: SessionOverviewRow, id: SessionOverviewGroup, extra: { from?: GroupName | undefined; fold?: ReactNode; folded?: string | undefined } = {}) => {
    const { from, fold, folded } = extra
    if (entry.state === 'dropped') return <DroppedRow entry={entry} />
    const done = entry.status === 'done'
    const plan = id === 'working' && !done ? entry.chat?.planProgress : undefined
    // What the user owes stands beside the title of a row that names its group or its source.
    const asks = (from !== undefined && needsUser(entry.status)) || entry.state === 'failed' ? ownRowText(entry.state) : undefined
    const spoken = [asks ?? (from !== undefined && needsUser(entry.status) ? 'Needs you' : undefined), folded, plan === undefined ? undefined : `${plan.done} of ${plan.total} tasks done`].filter((part) => part !== undefined).join(', ')
    return (
      <View style={styles.item}>
        <Pressable
          accessibilityLabel={entry.chat === null ? entry.state === 'proposed' ? `Show proposal ${entry.title}` : `Show ${entry.title} in the thread` : `Open ${entry.title}`}
          accessibilityRole="button"
          accessibilityValue={spoken === '' ? undefined : { text: spoken }}
          onPress={() => follow(entry, from?.chatId)}
          style={({ pressed }) => [styles.itemOpen, pressed && styles.pressed]}
        >
          <View style={[styles.titleRow, fold !== undefined && styles.titleBesideFold]}>
            <Text numberOfLines={1} style={[styles.title, id === 'settled' && styles.quietTitle]}>{entry.title}</Text>
            {asks === undefined ? null : <Text style={styles.asks}>{asks}</Text>}
            {folded === undefined ? null : <Text style={styles.planCount}>{folded}</Text>}
            {/* A working Session's tasks progress, the count its card shows; nothing before it has a card. */}
            {plan === undefined || folded !== undefined ? null : (
              <View style={styles.plan}>
                <PlanRing done={plan.done} fill={colors.busy} size={14} total={plan.total} track={colors.line} />
                <Text style={styles.planCount}>{plan.done}/{plan.total}</Text>
              </View>
            )}
            {/* Gone quiet without a result: Done, with the Settled fold's check, until it is settled. */}
            {done && folded === undefined ? <HugeiconsIcon color={colors.dim} icon={CircleCheckIcon} size={16} strokeWidth={1.7} /> : null}
          </View>
          {/* The runtime mark ends the line, where the Mac's overview puts it. */}
          <View style={styles.lineRow}>
            {from === undefined ? entry.line === '' ? null : <Text numberOfLines={1} style={styles.line}>{entry.line}</Text> : (
              <View style={styles.from}>
                <HugeiconsIcon color={colors.dim} icon={from.icon === undefined ? CellsIcon : projectIcon(from.icon)} size={14} strokeWidth={1.7} />
                <Text numberOfLines={1} style={styles.line}>{from.title}</Text>
              </View>
            )}
            {entry.chat !== null ? <SessionMark bots={bots} chat={entry.chat} /> : entry.driver === undefined ? null : <ProviderMark driver={entry.driver} size={16} />}
          </View>
        </Pressable>
        {fold === undefined ? null : <View style={styles.titleFold}>{fold}</View>}
      </View>
    )
  }
  const group = (entry: Group, id: SessionOverviewGroup, from?: GroupName) => {
    const { head, title } = entry
    const folded = isGroupFolded(folds, entry.key, id)
    const fold = <GroupFold folded={folded} title={title} onToggle={() => setGroupFolded(entry.key, !folded)} />
    return (
      <View>
        {head.kind === 'session' ? row(head.row, id, { from, fold, folded: folded ? `${entry.done} of ${entry.total} done` : undefined }) : (
          <View style={styles.item}>
            <Pressable
              accessibilityLabel={`Open Track ${title}, ${entry.done} of ${entry.total} Sessions done`}
              accessibilityRole="button"
              onPress={() => onOpen(head.chatId)}
              style={({ pressed }) => [styles.threadHead, pressed && styles.pressed]}
            >
              <HugeiconsIcon color={colors.muted} icon={projectIcon(head.track.icon)} size={16} strokeWidth={1.7} />
              <Title text={title} on={folded && entry.running} style={styles.title} />
              <Text style={styles.count}>{trackCount(entry)}</Text>
            </Pressable>
            {fold}
          </View>
        )}
        {/* The rows the list draws with are simply there; only those a fold opens to fade in. */}
        <LayoutAnimationConfig skipEntering>
          {folded ? null : (
            <View style={styles.children}>
              {entry.children.map((child, index) => (
                <Animated.View key={child.key} entering={JOIN}>
                  <ChildRow row={child} onward={index < entry.children.length - 1} onPress={() => follow(child, head.kind === 'track' ? head.chatId : undefined)} />
                </Animated.View>
              ))}
            </View>
          )}
        </LayoutAnimationConfig>
      </View>
    )
  }

  const section = ({ id, label, icon, tone }: (typeof GROUPS)[number]) => {
    const entries = grouped[id]
    const emptyTitle = SESSION_OVERVIEW_EMPTY[id]
    return (
      <Animated.View key={id} layout={TRAVEL} style={styles.group}>
        {entries.length === 0 && emptyTitle !== undefined ? (
          <EmptyFold icon={icon} label={label} title={emptyTitle} />
        ) : (
          <>
            <FoldHeader
              color={lit(id, entries) ? tone : colors.dim}
              count={sectionCount(id, entries)}
              icon={icon}
              label={label}
              onToggle={() => updateSessionOverviewUI(threadId, (current) => ({ ...current, open: { ...current.open, [id]: !current.open[id] } }))}
              open={unfolded[id]}
            />
            {!unfolded[id] ? null : (id === 'settled' ? shownSettled : entries).map((entry) => (
              <Animated.View key={entry.key} layout={TRAVEL}>
                {entry.kind === 'group' ? group(entry.group, id, entry.from) : row(entry.row, id, { from: entry.from })}
              </Animated.View>
            ))}
            {id !== 'settled' || !unfolded[id] || moreSettled <= 0 ? null : (
              <Pressable
                accessibilityRole="button"
                onPress={() => updateSessionOverviewUI(threadId, (current) => ({ ...current, visibleSettled: current.visibleSettled + QUIET_PAGE_SIZE }))}
                style={({ pressed }) => [styles.item, styles.itemOpen, pressed && styles.pressed]}
              >
                <Text style={styles.line}>Show {Math.min(QUIET_PAGE_SIZE, moreSettled)} more</Text>
              </Pressable>
            )}
          </>
        )}
      </Animated.View>
    )
  }

  // One keyed array, so a fold keeps its view as it changes places and can travel there.
  return (
    <ScrimScrollView contentContainerStyle={styles.content}>
      {[
        ...live.map(section),
        <View key="room" style={styles.room}>
          {live.length > 0 ? null : <EmptyState icon={CellsIcon} title={none.title} body={none.description} />}
        </View>,
        ...GROUPS.filter((group) => !live.includes(group) && (SESSION_OVERVIEW_EMPTY[group.id] !== undefined || grouped[group.id].length > 0)).map(section),
        updates.length === 0 ? null : (
          <Animated.View key="updates" layout={TRAVEL}>
            <UpdatesFold threadId={threadId} updates={updates} changeable={changeable} onChangeAnswer={onChangeAnswer} />
          </Animated.View>
        ),
      ]}
    </ScrimScrollView>
  )
}

/** A title that shimmers while its Session works. */
const Title = ({ text, on, style }: { text: string; on: boolean; style: TextStyle }) => on
  ? <View style={styles.shimmer}><ShimmerText style={[style, styles.shimmering]} text={text} /></View>
  : <Text numberOfLines={1} style={style}>{text}</Text>

/** Folds a group beside what opens its head. */
function GroupFold({ folded, title, onToggle }: { folded: boolean; title: string; onToggle: () => void }) {
  return (
    <Pressable
      accessibilityLabel={`${folded ? 'Expand' : 'Collapse'} ${title}`}
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
    >
      <DisclosureChevron open={!folded}>
        <HugeiconsIcon color={colors.dim} icon={ArrowDown01Icon} size={16} strokeWidth={1.7} />
      </DisclosureChevron>
    </Pressable>
  )
}

/** The states a row shows with a mark, read out in words. */
const STATE_WORD: Partial<Record<SessionOverviewRow['state'], string>> = { working: 'Working', waiting: 'Waiting', done: 'Done' }

/** One Session under a head: icon, title, where it stands, and who runs it in the same column as on a normal row. */
function ChildRow({ row, onward, onPress }: { row: SessionOverviewRow; onward: boolean; onPress: () => void }) {
  const { fontScale } = useWindowDimensions()
  const height = Math.max(CHILD_HEIGHT, Math.ceil(CHILD_LINE * fontScale) + spacing.md)
  const { state, chat } = row
  const asks = needsUser(row.status)
  const working = state === 'working'
  const quiet = state === 'done' || state === 'merged' || state === 'dropped' || state === 'waiting' || state === 'planned'
  const text = SESSION_ROW_TEXT[state]
  const mark = state === 'done' ? CircleCheckIcon : state === 'waiting' ? HourglassIcon : undefined
  const since = chat === null ? null : relativeTime(working ? chat.createdAt : row.at)
  return (
    <Pressable
      accessibilityLabel={`${chat === null ? 'Show' : 'Open'} ${row.title}, ${text ?? STATE_WORD[state] ?? 'Done'}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.child, { height }, pressed && styles.pressed]}
    >
      <Branches centre={height / 2} left={spacing.md} onward={onward} />
      <View>
        <HugeiconsIcon color={working || asks ? colors.muted : colors.dim} icon={CellsIcon} size={16} strokeWidth={1.7} />
        {working ? <View style={styles.workingDot} /> : null}
      </View>
      <Title text={row.title} on={working} style={asks ? styles.childAsking : styles.childTitle} />
      {text !== undefined ? <Text style={asks ? styles.asks : styles.state}>{text}</Text>
        : mark !== undefined ? <HugeiconsIcon color={colors.dim} icon={mark} size={14} strokeWidth={1.7} />
          : since === null ? null : <Text style={styles.state}>{since}</Text>}
      <View style={[styles.mark, quiet && styles.quietMark]}>{row.driver === undefined ? null : <ProviderMark driver={row.driver} size={15} />}</View>
    </Pressable>
  )
}

/** A Session its Track dropped before it started: one quiet line with nothing to open. */
function DroppedRow({ entry }: { entry: SessionOverviewRow }) {
  return (
    <View accessible accessibilityLabel={`${entry.title}, ${SESSION_ROW_TEXT.dropped}`} style={styles.dropped}>
      <HugeiconsIcon color={colors.dim} icon={CancelCircleIcon} size={16} strokeWidth={1.7} />
      <Text numberOfLines={1} style={styles.line}>{entry.title}</Text>
      <Text style={styles.state}>{SESSION_ROW_TEXT.dropped}</Text>
    </View>
  )
}

/** A fold's header, filled at the top and at the foot alike, as on the Mac. */
function FoldHeader({ label, icon, color, count, open, onToggle }: {
  label: string
  icon: IconSvgElement
  color: ColorValue
  /** Left out where the number says nothing, as on Updates. */
  count?: number
  open: boolean
  onToggle: () => void
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={6} onPress={onToggle} style={styles.foldHeader}>
      {/* The Mac's resting fill is surface-2 at half strength; a dynamic colour cannot be
          mixed at use time, so the full fill sits behind at half opacity and goes whole on press. */}
      {({ pressed }) => (
        <>
          <View style={[styles.foldFill, pressed && styles.foldFillPressed]} />
          <HugeiconsIcon color={color} icon={icon} size={16} strokeWidth={1.7} />
          <Text numberOfLines={1} style={styles.foldLabel}>{label}</Text>
          <Text style={styles.foldCount}>{count}</Text>
          <DisclosureChevron open={open}>
            <HugeiconsIcon color={colors.dim} icon={ArrowDown01Icon} size={16} strokeWidth={1.7} />
          </DisclosureChevron>
        </>
      )}
    </Pressable>
  )
}

/** A fold without rows, closed at the foot. Its own state, so it starts closed each time it empties. */
function EmptyFold({ label, icon, title }: { label: string; icon: IconSvgElement; title: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <FoldHeader color={colors.dim} count={0} icon={icon} label={label} onToggle={() => setOpen(!open)} open={open} />
      {open ? <EmptyState compact icon={icon} title={title} /> : null}
    </>
  )
}

/** What the thread wrote, answered, reported and learned on its own, closed until it is asked for. */
function UpdatesFold({ threadId, updates, changeable, onChangeAnswer }: {
  threadId: string
  updates: readonly ThreadUpdate[]
  changeable: ReadonlyMap<string, unknown>
  onChangeAnswer: (noteId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [visible, setVisible] = useState(QUIET_PAGE_SIZE)
  const more = updates.length - visible
  return (
    <>
      <FoldHeader color={colors.dim} icon={Clock01Icon} label="Updates" onToggle={() => setOpen(!open)} open={open} />
      {!open ? null : updates.slice(0, visible).map((update) => {
        const { key, noteId } = update
        return <ThreadUpdateRow key={key} threadId={threadId} update={update} {...(noteId === undefined || !changeable.has(noteId) ? {} : { onChangeAnswer: () => onChangeAnswer(noteId) })} />
      })}
      {!open || more <= 0 ? null : (
        <Pressable accessibilityRole="button" onPress={() => setVisible(visible + QUIET_PAGE_SIZE)} style={({ pressed }) => [styles.item, styles.itemOpen, pressed && styles.pressed]}>
          <Text style={styles.line}>Show {Math.min(QUIET_PAGE_SIZE, more)} more</Text>
        </Pressable>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  item: { flexDirection: 'row', borderRadius: radius.md, ...squircle, backgroundColor: colors.sheetSurface },
  itemOpen: { flex: 1, minWidth: 0, gap: 2, padding: spacing.md },
  // The chevron ends the title's line, so the runtime mark under it keeps the column of every other row.
  titleFold: { position: 'absolute', top: 0, right: 0 },
  titleBesideFold: { paddingRight: 26 },
  pressed: { opacity: 0.7 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 15, lineHeight: 20 },
  quietTitle: { color: colors.muted },
  plan: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  planCount: { color: colors.muted, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  lineRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.sm },
  line: { flex: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  from: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  asks: { color: colors.warning, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500', lineHeight: 16 },
  group: { gap: spacing.sm },
  threadHead: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md },
  count: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12, fontVariant: ['tabular-nums'] },
  fold: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  children: { paddingRight: spacing.md },
  child: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md + BRANCH_ROOM },
  childTitle: { flex: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 14, lineHeight: CHILD_LINE },
  childAsking: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 14, lineHeight: CHILD_LINE },
  // The shimmer is as wide as its words, so its box fills the line instead.
  shimmer: { flex: 1, minWidth: 0, flexDirection: 'row' },
  shimmering: { flex: undefined },
  state: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  mark: { width: 16, alignItems: 'center' },
  quietMark: { opacity: 0.6 },
  workingDot: { position: 'absolute', right: -3, bottom: -2, width: 9, height: 9, borderRadius: 5, borderWidth: 1.5, borderColor: colors.background, backgroundColor: colors.busy },
  dropped: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md },
  room: { flexGrow: 1 },
  foldHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  foldFill: { ...StyleSheet.absoluteFill, borderRadius: radius.md, ...squircle, backgroundColor: colors.surface2, opacity: 0.5 },
  foldFillPressed: { opacity: 1 },
  foldLabel: { flexShrink: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500' },
  foldCount: { flex: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 12, fontVariant: ['tabular-nums'] },
})

import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon'
import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CircleCheckIcon from '@hugeicons/core-free-icons/CircleCheckIcon'
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import HourglassIcon from '@hugeicons/core-free-icons/HourglassIcon'
import Progress03Icon from '@hugeicons/core-free-icons/Progress03Icon'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import type { AgentConfig } from '@manor/contracts'
import type { SessionOverview, SessionOverviewGroup, SessionOverviewRow, ThreadUpdate } from '@manor/client-runtime/state'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { QUIET_PAGE_SIZE, SESSION_OVERVIEW_EMPTY, isQuietSection, projectSessionsEmpty, readSessionOverviewUI, subscribeSessionOverviewUI, updateSessionOverviewUI } from '@manor/client-runtime/session-overview-ui'
import { Pressable, ScrollView, StyleSheet, View, type ColorValue } from 'react-native'
import Animated, { Easing, LinearTransition, ReduceMotion } from 'react-native-reanimated'

import { DisclosureChevron } from '@/components/DisclosureChevron'
import { EmptyState } from '@/components/EmptyState'
import { PlanRing } from '@/components/PlanRing'
import { SessionMark } from '@/components/SessionMark'
import { Text } from '@/components/Text'
import { ThreadUpdateRow } from '@/components/ThreadUpdateRow'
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

/**
 * A project thread's Sessions on the phone, grouped as the Mac's overview beside the
 * thread (2026-10-11), with the fold state they share. A tap opens the Session as its
 * own screen; Settled starts folded on every visit. Folds without live work sit at the
 * foot, and one rises from there when its first Session arrives, as on the Mac. A Session
 * gone quiet without a result stays under Working with the circle check (2026-11-28).
 */
export function SessionOverviewList({ threadId, overview, agents, updates, changeable, inset, onOpen, onRevealProposal, onChangeAnswer }: {
  threadId: string
  /** Room for the header floating above the list and the tab bar below it. */
  inset: { top: number; bottom: number }
  overview: SessionOverview
  /** Resolves a Multiple session's faces, the way the home list does. */
  agents: AgentConfig[]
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
  const shownSettled = overview.settled.slice(0, visibleSettled)
  const moreSettled = overview.settled.length - shownSettled.length
  const live = GROUPS.filter(({ id }) => !isQuietSection(id) && overview[id].length > 0)
  const started = overview.settled.length + overview.archived.length > 0
  const none = projectSessionsEmpty(started)
  const row = (entry: SessionOverviewRow, quiet: boolean, working = false) => {
    const done = entry.status === 'done'
    const plan = working && !done ? entry.chat?.planProgress : undefined
    return (
      <Pressable
        key={entry.key}
        accessibilityLabel={entry.chat === null ? `Show proposal ${entry.title}` : `Open ${entry.title}`}
        accessibilityRole="button"
        accessibilityValue={plan === undefined ? undefined : { text: `${plan.done} of ${plan.total} tasks done` }}
        onPress={() => (entry.chat === null ? onRevealProposal(entry.key) : onOpen(entry.chat.id))}
        style={({ pressed }) => [styles.item, pressed && styles.pressed]}
      >
        <View style={styles.titleRow}>
          <Text numberOfLines={1} style={[styles.title, quiet && styles.quietTitle]}>{entry.title}</Text>
          {/* A working Session's tasks progress, the count its card shows; nothing before it has a card. */}
          {plan === undefined ? null : (
            <View style={styles.plan}>
              <PlanRing done={plan.done} fill={colors.busy} size={14} total={plan.total} track={colors.line} />
              <Text style={styles.planCount}>{plan.done}/{plan.total}</Text>
            </View>
          )}
          {/* Gone quiet without a result: Done, with the Settled fold's check, until it is settled. */}
          {done ? <HugeiconsIcon color={colors.dim} icon={CircleCheckIcon} size={16} strokeWidth={1.7} /> : null}
        </View>
        {/* The runtime mark ends the line, where the Mac's overview puts it. */}
        <View style={styles.lineRow}>
          {entry.line === '' ? null : <Text numberOfLines={1} style={styles.line}>{entry.line}</Text>}
          {entry.chat === null ? null : <SessionMark agents={agents} chat={entry.chat} />}
        </View>
      </Pressable>
    )
  }

  const section = ({ id, label, icon, tone }: (typeof GROUPS)[number]) => {
    const rows = overview[id]
    const emptyTitle = SESSION_OVERVIEW_EMPTY[id]
    return (
      <Animated.View key={id} layout={TRAVEL} style={styles.group}>
        {rows.length === 0 && emptyTitle !== undefined ? (
          <EmptyFold icon={icon} label={label} title={emptyTitle} />
        ) : (
          <>
            <FoldHeader
              color={(id === 'working' ? rows.some((entry) => entry.status === 'working') : rows.length > 0) ? tone : colors.dim}
              count={rows.length}
              icon={icon}
              label={label}
              onToggle={() => updateSessionOverviewUI(threadId, (current) => ({ ...current, open: { ...current.open, [id]: !current.open[id] } }))}
              open={unfolded[id]}
            />
            {!unfolded[id] ? null : (id === 'settled' ? shownSettled : rows).map((entry) => row(entry, id === 'settled', id === 'working'))}
            {id !== 'settled' || !unfolded[id] || moreSettled <= 0 ? null : (
              <Pressable
                accessibilityRole="button"
                onPress={() => updateSessionOverviewUI(threadId, (current) => ({ ...current, visibleSettled: current.visibleSettled + QUIET_PAGE_SIZE }))}
                style={({ pressed }) => [styles.item, pressed && styles.pressed]}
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
    <ScrollView
      contentContainerStyle={[styles.content, { paddingTop: inset.top, paddingBottom: inset.bottom }]}
      scrollIndicatorInsets={inset}
    >
      {[
        ...live.map(section),
        <View key="room" style={styles.room}>
          {live.length > 0 ? null : <EmptyState icon={CellsIcon} title={none.title} body={none.description} />}
        </View>,
        ...GROUPS.filter((group) => !live.includes(group) && (SESSION_OVERVIEW_EMPTY[group.id] !== undefined || overview[group.id].length > 0)).map(section),
        updates.length === 0 ? null : (
          <Animated.View key="updates" layout={TRAVEL}>
            <UpdatesFold threadId={threadId} updates={updates} changeable={changeable} onChangeAnswer={onChangeAnswer} />
          </Animated.View>
        ),
      ]}
    </ScrollView>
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
        <Pressable accessibilityRole="button" onPress={() => setVisible(visible + QUIET_PAGE_SIZE)} style={({ pressed }) => [styles.item, pressed && styles.pressed]}>
          <Text style={styles.line}>Show {Math.min(QUIET_PAGE_SIZE, more)} more</Text>
        </Pressable>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, gap: spacing.sm, paddingHorizontal: spacing.lg },
  item: { gap: 2, borderRadius: radius.md, ...squircle, backgroundColor: colors.sheetSurface, paddingHorizontal: spacing.md, paddingVertical: spacing.md },
  pressed: { opacity: 0.7 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 15, lineHeight: 20 },
  quietTitle: { color: colors.muted },
  plan: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  planCount: { color: colors.muted, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  lineRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: spacing.sm },
  line: { flex: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18 },
  group: { gap: spacing.sm },
  room: { flexGrow: 1 },
  foldHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  foldFill: { ...StyleSheet.absoluteFill, borderRadius: radius.md, ...squircle, backgroundColor: colors.surface2, opacity: 0.5 },
  foldFillPressed: { opacity: 1 },
  foldLabel: { flexShrink: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500' },
  foldCount: { flex: 1, color: colors.dim, fontFamily: fonts.sans, fontSize: 12, fontVariant: ['tabular-nums'] },
})

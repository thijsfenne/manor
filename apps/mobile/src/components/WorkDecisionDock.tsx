import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CircleCheckIcon from '@hugeicons/core-free-icons/CircleCheckIcon'
import DashedLineCircleIcon from '@hugeicons/core-free-icons/DashedLineCircleIcon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type ScrollView } from 'react-native'
import Animated, { Easing, FadeIn, FadeOut, ReduceMotion, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import type { BotConfig } from '@manor/contracts'
import { acceptWorkProposal } from '@manor/client-runtime/work-proposals'
import { WORK_RESULT_CONNECTION_LOST, openWorkDecisions, workConfirmTitle, workDecisionCounts, workDecisionsShown, workResultActionLabels, type OpenWorkDecision, type Row, type WorkHandoffRow, type WorkResult } from '@manor/client-runtime/state'
import { useWorkProposal } from '@/lib/useWorkProposal'
import { useWorkspaceActions, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { glassRise, glassSink } from '@/lib/glassMotion'
import { colors, fonts, radius, spacing, squircle } from '@/theme'
import { CardButton } from './CardButton'
import { FadingScrollView } from './FadingScrollView'
import { GlassSurface } from './GlassSurface'
import { FOOTER_GAP } from './KeyboardFooter'
import { Text } from './Text'
import { useConfirmWait } from './WorkResultBody'

const ROW_HEIGHT = 48
/** Eight rows stand clear of the pill where the screen has room, so the ninth's title rests right behind it. */
const MAX_HEIGHT = ROW_HEIGHT * 8 + spacing.xs
const LIST_FADE = 4
// Rows come and go as cards arrive and are decided, so the fade stays short and quiet.
// Reanimated skips it under the system's reduced motion setting.
const FADE_IN = FadeIn.duration(200)
const FADE_OUT = FadeOut.duration(160)

const PILL_HEIGHT = 36
/** The open box holds the pill this far off its corner. */
const PILL_INSET = spacing.xs
/** The strip the open pill floats in: the rows run on behind it and fade out over it. */
const PILL_STRIP = PILL_HEIGHT + PILL_INSET * 2
/** The open box's corner less that distance, so the two curves share a centre; the closed pill keeps it. */
const PILL_RADIUS = radius.panel - PILL_INSET
/** How far the closed pill reaches over the thread, above the footer the thread ends at (`styles.dock`). */
export const PILL_OVERHANG = PILL_HEIGHT + FOOTER_GAP - spacing.md
// The Mac's own arrive and leave, so the list opens and closes alike on both.
const GROW = { duration: 220, easing: Easing.bezier(0.16, 1, 0.3, 1), reduceMotion: ReduceMotion.System }
const SHRINK = { duration: 160, easing: Easing.bezier(0.4, 0, 1, 1), reduceMotion: ReduceMotion.System }

interface RowProps {
  bots: BotConfig[]
  onReject: (handoffId: string) => void
  onReveal: (rowKey: string) => void
  /** What to change is written on the card, which comes into the composer's place to take it. */
  onRequestChanges: (row: WorkHandoffRow) => void
}

/**
 * The Session cards in this thread that wait on the user, as a pill above the composer
 * that counts them, the phone copy of the Mac's. A tap grows it into the list, one row per
 * card with that card's two actions under the card's labels; the rest of a row scrolls to
 * the card. The list hangs over the thread, which holds still. The chat screen keeps
 * `expanded`, because a tap in the transcript closes the list too. The pill goes while
 * every waiting card is in view, and until the thread has said which ones are (`inView` null).
 *
 * `direct` is a Session's own thread, which only ever holds its single result: that stays
 * a plain row, so Confirm is one tap.
 */
export function WorkDecisionDock({ rows, inView, direct, expanded, room, onExpand, ...rowProps }: RowProps & {
  rows: readonly Row[]
  inView: ReadonlySet<string> | null
  direct: boolean
  expanded: boolean
  /** The free height between the header and the pill, which the open list stays inside. */
  room: number
  onExpand: (expanded: boolean) => void
}) {
  const open = openWorkDecisions(rows)
  const empty = open.length === 0
  // The next card to arrive finds the pill closed again.
  useEffect(() => {
    if (expanded && empty) onExpand(false)
  }, [expanded, empty, onExpand])
  if (!workDecisionsShown(open, inView, expanded)) return null
  return (
    // Rises rather than fades: an opacity ancestor turns the glass flat for good.
    <Animated.View entering={glassRise} exiting={glassSink} pointerEvents="box-none" style={styles.dock}>
      {/* Glass like the cards it pins (2026-11-17). Confirm is tinted glass (2026-11-18,
          reversing the solid fill of 2026-10-12), so it stays the clear decision on the
          light canvas. */}
      {direct ? (
        <GlassSurface radius={radius.panel} fallbackStyle={styles.fallback}>
          <View accessibilityLabel="Needs you" style={styles.list}>
            <DecisionRows open={open} {...rowProps} />
          </View>
        </GlassSurface>
      ) : (
        <DecisionPill open={open} expanded={expanded} room={room} onExpand={onExpand}>
          <DecisionRows
            listed
            open={open}
            {...rowProps}
            onReveal={(rowKey) => {
              onExpand(false)
              rowProps.onReveal(rowKey)
            }}
            onRequestChanges={(row) => {
              onExpand(false)
              rowProps.onRequestChanges(row)
            }}
          />
        </DecisionPill>
      )}
    </Animated.View>
  )
}

/**
 * One glass box for the pill and the list, so it grows instead of swapping. It stands on
 * the pill's own slot and grows up and out of it, so the footer keeps its height and the
 * thread its place. Only the size moves: the glass itself is never clipped or faded, the
 * content is clipped inside it.
 */
function DecisionPill({ open, expanded, room, onExpand, children }: {
  open: readonly OpenWorkDecision[]
  expanded: boolean
  room: number
  onExpand: (expanded: boolean) => void
  children: ReactNode
}) {
  const counts = workDecisionCounts(open)
  const [fullWidth, setFullWidth] = useState(0)
  const maxHeight = Math.min(MAX_HEIGHT, Math.max(ROW_HEIGHT * 1.5, room))
  const corner = expanded ? radius.panel : PILL_RADIUS
  const listHeight = Math.min(maxHeight, open.length * ROW_HEIGHT + spacing.xs * 2)
  const pillWidth = useSharedValue(0)
  const grown = useSharedValue(expanded ? 1 : 0)
  const listRise = useSharedValue(listHeight)
  const list = useRef<ScrollView>(null)
  useEffect(() => {
    // Each opening starts at the top, where a ready result stands.
    if (expanded) list.current?.scrollTo({ y: 0, animated: false })
    grown.set(withTiming(expanded ? 1 : 0, expanded ? GROW : SHRINK))
  }, [expanded, grown])
  useEffect(() => {
    listRise.set(withTiming(listHeight, GROW))
  }, [listHeight, listRise])
  const box = useAnimatedStyle(() => ({
    width: interpolate(grown.get(), [0, 1], [pillWidth.get(), fullWidth]),
    height: interpolate(grown.get(), [0, 1], [PILL_HEIGHT, PILL_STRIP + listRise.get()]),
  }), [fullWidth])
  const inset = useAnimatedStyle(() => ({ transform: [{ translateX: grown.get() * PILL_INSET }, { translateY: -grown.get() * PILL_INSET }] }))
  // Closed, the rows wait above the box, which cuts them off.
  const behind = useAnimatedStyle(() => ({ transform: [{ translateY: (grown.get() - 1) * PILL_STRIP }] }))
  // The open pill floats over rows, so it needs a ground of its own.
  const ground = useAnimatedStyle(() => ({ opacity: grown.get() }))
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${grown.get() * 180}deg` }] }))
  return (
    <View
      onAccessibilityEscape={() => onExpand(false)}
      onLayout={(event) => setFullWidth(event.nativeEvent.layout.width)}
      pointerEvents="box-none"
      style={styles.slot}
    >
      <Animated.View style={[styles.box, box]}>
        <GlassSurface radius={corner} fallbackStyle={styles.fallback} style={styles.fill}>
          <View style={[styles.clip, { borderRadius: corner }]}>
            {/* Mounted while closed, so an Accept underway or its error is still there on the next look. */}
            <Animated.View
              accessibilityElementsHidden={!expanded}
              importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
              pointerEvents={expanded ? 'auto' : 'none'}
              style={[styles.rows, { width: fullWidth }, behind]}
            >
              <FadingScrollView
                ref={list}
                fade={LIST_FADE}
                foot={PILL_STRIP}
                accessibilityLabel="Needs you"
                keyboardShouldPersistTaps="handled"
                style={{ maxHeight: maxHeight + PILL_STRIP }}
                contentContainerStyle={[styles.list, styles.listUnderPill]}
              >
                {children}
              </FadingScrollView>
            </Animated.View>
            <Animated.View
              onLayout={(event) => pillWidth.set(event.nativeEvent.layout.width)}
              style={[styles.pillPlace, inset]}
            >
              <Animated.View style={[styles.ground, ground]} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={counts.join(', ')}
                accessibilityState={{ expanded }}
                hitSlop={4}
                onPress={() => onExpand(!expanded)}
                style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
              >
                <HugeiconsIcon color={colors.dim} icon={CellsIcon} size={16} strokeWidth={1.8} />
                {counts.map((count, index) => <Text key={index} style={index === 0 ? styles.count : styles.countQuiet}>{count}</Text>)}
                <Animated.View style={chevron}>
                  <HugeiconsIcon color={colors.muted} icon={ArrowUp01Icon} size={15} strokeWidth={1.8} />
                </Animated.View>
              </Pressable>
            </Animated.View>
          </View>
        </GlassSurface>
      </Animated.View>
    </View>
  )
}

function DecisionRows({ open, listed = false, bots, onReject, onReveal, onRequestChanges }: RowProps & {
  open: readonly OpenWorkDecision[]
  listed?: boolean
}) {
  return open.map((decision) => (
    <Animated.View key={decision.row.key} entering={FADE_IN} exiting={FADE_OUT}>
      {decision.kind === 'proposal'
        ? <ProposalRow listed={listed} row={decision.row} bots={bots} onReject={onReject} onReveal={onReveal} />
        : <ResultRow listed={listed} row={decision.row} result={decision.row.report!} onReveal={onReveal} onRequestChanges={onRequestChanges} />}
    </Animated.View>
  ))
}

/**
 * A Session whose question waits in the project thread: one dock row in the same glass,
 * so it reads like the Accept and Confirm rows. Open is its one action.
 */
export function WaitingDock({ onOpen }: { onOpen: () => void }) {
  return (
    <GlassSurface radius={radius.panel} fallbackStyle={styles.fallback}>
      <View style={styles.list}>
        <View style={styles.row}>
          <View accessible style={styles.reveal}>
            <View style={styles.line}>
              <Text style={styles.kind}>Waiting</Text>
              <Text numberOfLines={1} style={styles.title}>A choice in the project thread</Text>
            </View>
          </View>
          <CardButton label="Open" variant="primary" accessibilityLabel="Open project thread" onPress={onOpen} />
        </View>
      </View>
    </GlassSurface>
  )
}

function ProposalRow({ listed, row, bots, onReject, onReveal }: {
  listed: boolean
  row: WorkHandoffRow
  bots: BotConfig[]
  onReject: (handoffId: string) => void
  onReveal: (rowKey: string) => void
}) {
  const { acceptWorkHandoff } = useWorkspaceActions()
  const proposal = useWorkProposal(row, bots)
  const followUp = row.followUp
  const action = followUp === undefined ? 'Accept' : 'Send to Session'
  return (
    <DecisionRow
      listed={listed}
      kind={followUp === undefined ? 'Proposal' : 'Follow-up'}
      row={row}
      error={proposal.error}
      {...(followUp === undefined ? {} : { extra: `to “${followUp.title}”` })}
      onReveal={onReveal}
      secondary={{ label: 'Reject', disabled: proposal.accepting, onPress: () => onReject(row.handoffId) }}
      primary={{
        label: proposal.accepting ? (followUp === undefined ? 'Accepting…' : 'Sending…') : action,
        action,
        busy: proposal.accepting,
        disabled: proposal.accepting,
        onPress: () => void acceptWorkProposal(row, bots, acceptWorkHandoff),
      }}
    />
  )
}

function ResultRow({ listed, row, result, onReveal, onRequestChanges }: {
  listed: boolean
  row: WorkHandoffRow
  result: WorkResult
  onReveal: (rowKey: string) => void
  onRequestChanges: (row: WorkHandoffRow) => void
}) {
  const { acceptWorkResult, askCheckoutStatus } = useWorkspaceActions()
  const connected = useWorkspaceStatus() === 'live'
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const sessionId = result.workChatId

  // The card asks for this too, but it may sit in history that is not rendered yet.
  useEffect(() => {
    if (result.worktree && result.mergeInto === undefined && sessionId !== null) askCheckoutStatus(sessionId)
  }, [result.worktree, result.mergeInto, sessionId, askCheckoutStatus])

  const [wasConnected, setWasConnected] = useState(connected)
  if (wasConnected !== connected) {
    setWasConnected(connected)
    if (connected) setError((current) => current === WORK_RESULT_CONNECTION_LOST ? null : current)
  }

  const confirm = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await acceptWorkResult(result.handoffId, result.mergeInto, result.version)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not go through. Try again.')
    }
    busyRef.current = false
    setBusy(false)
  }

  const confirmWait = useConfirmWait(result.handoffId, result)
  const confirmHint = confirmWait ?? workConfirmTitle(result)
  const labels = workResultActionLabels(result)
  return (
    <DecisionRow
      listed={listed}
      kind="Ready"
      row={row}
      error={error}
      {...(result.hold === undefined ? {} : { extra: result.hold })}
      onReveal={onReveal}
      secondary={{
        label: labels.secondary,
        disabled: busy || !connected,
        onPress: () => onRequestChanges(row),
      }}
      primary={{
        label: busy ? labels.pending : labels.primary,
        action: labels.primary,
        busy,
        disabled: busy || !connected || confirmWait !== undefined,
        ...(confirmHint === undefined ? {} : { hint: confirmHint }),
        onPress: () => void confirm(),
      }}
    />
  )
}

interface RowAction {
  label: string
  disabled: boolean
  onPress: () => void
}

function DecisionRow({ listed, kind, row, error, extra, onReveal, secondary, primary }: {
  /** In the pill's list: a mark in place of the word, and only a ready result keeps the tinted button. */
  listed: boolean
  kind: 'Proposal' | 'Follow-up' | 'Ready'
  row: WorkHandoffRow
  error: string | null
  /** The Session a follow-up goes to, which the title cannot say. */
  extra?: string
  onReveal: (rowKey: string) => void
  secondary: RowAction
  /** `action` names the decision for VoiceOver while the label says it is underway. */
  primary: RowAction & { action: string; busy: boolean; hint?: string }
}) {
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[kind, row.title, extra, error].filter(Boolean).join(', ')}
        accessibilityHint="Shows the card in the chat"
        onPress={() => onReveal(row.key)}
        style={({ pressed }) => [styles.reveal, pressed && styles.pressed]}
      >
        <View style={[styles.line, listed && styles.lineMarked]}>
          {listed
            ? <HugeiconsIcon color={kind === 'Ready' ? colors.ok : colors.dim} icon={kind === 'Ready' ? CircleCheckIcon : DashedLineCircleIcon} size={17} strokeWidth={1.8} />
            : <Text style={styles.kind}>{kind}</Text>}
          <Text numberOfLines={1} style={styles.title}>{row.title}</Text>
          {extra === undefined ? null : <Text numberOfLines={1} style={styles.extra}>{extra}</Text>}
        </View>
        {error === null ? null : <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{error}</Text>}
      </Pressable>
      <CardButton
        // The title needs the room; VoiceOver still hears the whole label.
        label={listed && secondary.label === 'Request changes' ? 'Changes' : secondary.label}
        variant="quiet"
        accessibilityLabel={`${secondary.label} ${row.title}`}
        disabled={secondary.disabled}
        onPress={secondary.onPress}
      />
      <CardButton
        label={primary.label}
        variant={listed && kind !== 'Ready' ? 'secondary' : 'primary'}
        accessibilityLabel={`${primary.action} ${row.title}${extra === undefined ? '' : ` ${extra}`}`}
        {...(primary.hint === undefined ? {} : { accessibilityHint: primary.hint })}
        disabled={primary.disabled}
        busy={primary.busy}
        onPress={primary.onPress}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  // Stands as far above the composer as the composer stands above the tab bar. The footer's
  // top padding is wider, because it also keeps messages off the composer when no dock shows.
  dock: { width: '100%', marginBottom: FOOTER_GAP - spacing.md },
  slot: { height: PILL_HEIGHT },
  box: { position: 'absolute', left: 0, bottom: 0 },
  fill: { flex: 1 },
  clip: { flex: 1, overflow: 'hidden', ...squircle },
  // Stands at the open width over the pill, so the growing box uncovers the rows in place.
  rows: { position: 'absolute', left: 0, bottom: 0 },
  pillPlace: { position: 'absolute', left: 0, bottom: 0 },
  pill: { height: PILL_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: spacing.md, paddingRight: spacing.sm + 2 },
  ground: { ...StyleSheet.absoluteFill, borderRadius: PILL_RADIUS, backgroundColor: colors.fill, ...squircle },
  count: { color: colors.text, fontFamily: fonts.sans, fontSize: 14 },
  countQuiet: { color: colors.muted, fontFamily: fonts.sans, fontSize: 14 },
  // Where glass is missing: the solid raised card with a rim and a floating shadow.
  fallback: {
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 16,
    elevation: 6,
  },
  list: { padding: spacing.xs },
  // Only the open pill's list scrolls behind the pill; a row that stands alone ends at its own padding.
  listUnderPill: { paddingBottom: spacing.xs + PILL_STRIP },
  row: { height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingRight: spacing.xs },
  reveal: { flex: 1, minWidth: 0, height: '100%', justifyContent: 'center', paddingHorizontal: spacing.sm },
  line: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, minWidth: 0 },
  lineMarked: { alignItems: 'center' },
  kind: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12 },
  title: { flex: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 15 },
  // Never takes more than half the line, so the follow-up's own title stays readable.
  extra: { flexShrink: 1, maxWidth: '45%', color: colors.dim, fontFamily: fonts.sans, fontSize: 12 },
  error: { color: colors.danger, fontFamily: fonts.sans, fontSize: 12 },
  pressed: { opacity: 0.7 },
})

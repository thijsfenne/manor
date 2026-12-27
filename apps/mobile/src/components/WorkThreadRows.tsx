import ArrowDown01Icon from '@hugeicons/core-free-icons/ArrowDown01Icon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon'
import { HugeiconsIcon } from '@hugeicons/react-native'
import { projectIcon } from '@manor/client-runtime/project-icons'
import { defaultSingleRuntime, readSingleRuntime, runtimeParts, singleChatOverride, singleRuntimeVoice } from '@manor/client-runtime/runtime-choices'
import { decideGoal, pickGoalRuntime, planAfter, readGoalDraft, shownPlan, subscribeGoalDrafts, threadCount, threadOf, type GoalCardRow, type WorkThreadDoorRow, type WorkThreadStepRow } from '@manor/client-runtime/state'
import { SINGLE_CHAT_VOICE, SingleRuntimeSchema, isOpenWorkThread, type BotConfig, type SingleRuntime } from '@manor/contracts'
import { useRouter } from 'expo-router'
import { useState, useSyncExternalStore } from 'react'
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native'

import { BRANCH_ROOM, Branches } from '@/components/Branches'
import { CardButton } from '@/components/CardButton'
import { GlassSurface } from '@/components/GlassSurface'
import { ProviderMark } from '@/components/ProviderMark'
import { SingleRuntimeSheet } from '@/components/RuntimeSheet'
import { StatusDot } from '@/components/StatusDot'
import { Text } from '@/components/Text'
import { useWorkspaceActions, useWorkspaceSelector } from '@/providers/WorkspaceProvider'
import { colors, fonts, radius, spacing } from '@/theme'
import { useHostAuto } from '@/useHostAuto'

const ROW = 48
const LINE = 18

/**
 * The goal of a work thread, the phone twin of the Mac's card (2026-12-26): its theme and
 * model, the goal, the Sessions it plans and what each runs on. Nothing starts before Accept.
 * Accepted, the same card stays as the record of what was agreed. A picker names model
 * and effort on one line at the card's right edge, and opens the phone's own model sheet.
 */
export function GoalCard({ row, bots, connected }: { row: GoalCardRow; bots: BotConfig[]; connected: boolean }) {
  const { thread, plan } = row
  const router = useRouter()
  const { actOnWorkThread, setChatOverride } = useWorkspaceActions()
  const held = useWorkspaceSelector((workspace) => threadOf(workspace, thread.chatId).overrides[SINGLE_CHAT_VOICE.id])
  const read = () => readGoalDraft(thread.id, plan.revision)
  const draft = useSyncExternalStore(subscribeGoalDrafts, read, read)
  const [open, setOpen] = useState(false)
  // The key of the planned Session whose model is picked, or null for the thread's own. Kept while the sheet leaves.
  const [picking, setPicking] = useState<{ key: string | null; open: boolean }>({ key: null, open: false })
  const { fontScale } = useWindowDimensions()
  const accepted = plan.acceptedAt !== undefined
  const pending = !accepted && isOpenWorkThread(thread)
  const disabled = draft.busy !== null || !connected
  const fallback = defaultSingleRuntime(bots)
  const threadRuntime = readSingleRuntime(singleChatOverride('project', held ?? {}, fallback), fallback)
  const items = shownPlan(plan.items, open)
  const hidden = plan.items.length - items.length
  const runtimeOf = (item: (typeof items)[number]) => draft.runtimes[item.key] ?? item.runtime
  const picked = plan.items.find((item) => item.key === picking.key)
  const standard = picked?.runtime ?? fallback
  const centre = (ROW * Math.max(1, fontScale)) / 2
  const reject = async () => {
    // Without an approved goal the thread goes with its card, so the user goes back to where they came from.
    if (!await decideGoal(row, 'reject', actOnWorkThread) || thread.approved !== undefined) return
    if (router.canGoBack()) router.back()
    else router.replace({ pathname: '/chat/[id]', params: { id: thread.sourceChatId } })
  }

  return (
    <>
      {/* Glass outermost, never inside a Pressable or a fading parent, or it renders flat. */}
      <GlassSurface radius={radius.panel} fallbackColor={colors.surface} style={styles.card}>
        <View accessibilityLabel={`Goal of ${thread.title}`}>
          <View style={styles.head}>
            <HugeiconsIcon color={colors.muted} icon={projectIcon(thread.icon)} size={18} strokeWidth={1.7} />
            <View style={styles.words}>
              <View style={styles.titleLine}>
                <Text numberOfLines={2} style={styles.theme}>{thread.title}</Text>
                {plan.revision === 1 ? null : <Text style={styles.note}>v{plan.revision}</Text>}
              </View>
              {accepted ? (
                <View style={styles.accepted}>
                  <HugeiconsIcon color={colors.dim} icon={CheckmarkCircle02Icon} size={13} strokeWidth={1.7} />
                  <Text style={styles.note}>Accepted</Text>
                </View>
              ) : null}
            </View>
            <Picker
              name={thread.title}
              runtime={pending ? threadRuntime : plan.runtime ?? threadRuntime}
              disabled={disabled}
              {...(pending ? { onPress: () => setPicking({ key: null, open: true }) } : {})}
            />
          </View>
          <Text style={styles.goal}>{plan.goal}</Text>
        </View>
        <View accessibilityLabel="Planned Sessions">
          {items.map((item, index) => {
            const after = item.after.length === 0 ? undefined : planAfter(item, thread, plan)
            return (
              <View key={item.key} style={styles.row}>
                <Branches centre={centre} onward={index < items.length - 1 || hidden > 0} />
                {/* On the branch, also beside a title of two lines. */}
                <View style={[styles.icon, { height: centre * 2 }]}>
                  <HugeiconsIcon color={colors.muted} icon={CellsIcon} size={16} strokeWidth={1.7} />
                </View>
                <View style={[styles.words, styles.planned]}>
                  <Text numberOfLines={2} style={styles.title}>{item.title}</Text>
                  {after === undefined ? null : <Text numberOfLines={2} style={styles.note}>{after}</Text>}
                </View>
                <Picker
                  name={item.title}
                  runtime={pending ? runtimeOf(item) : item.runtime}
                  disabled={disabled}
                  {...(pending ? { onPress: () => setPicking({ key: item.key, open: true }) } : {})}
                />
              </View>
            )
          })}
          {hidden === 0 ? null : (
            <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={({ pressed }) => [styles.more, pressed && styles.pressed]}>
              <Branches centre={22} onward={false} />
              <Text style={styles.moreText}>Show all {plan.items.length}</Text>
            </Pressable>
          )}
        </View>
        {pending ? (
          <View style={styles.actions}>
            <CardButton label={draft.busy === 'reject' ? 'Rejecting…' : 'Reject'} variant="quiet" disabled={disabled} onPress={() => void reject()} />
            <CardButton label={draft.busy === 'accept' ? 'Accepting…' : 'Accept'} variant="primary" disabled={disabled} busy={draft.busy === 'accept'} onPress={() => void decideGoal(row, { accept: threadRuntime }, actOnWorkThread)} />
          </View>
        ) : null}
        {draft.error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{draft.error}</Text>}
      </GlassSurface>
      {pending ? (
        <SingleRuntimeSheet
          open={picking.open}
          override={picked === undefined ? threadRuntime : runtimeOf(picked)}
          fallback={standard}
          standard={standard}
          allowAuto={false}
          disabled={disabled}
          onChange={(next) => {
            if (picked === undefined) {
              setChatOverride(thread.chatId, SINGLE_CHAT_VOICE.id, next)
              return
            }
            const parsed = SingleRuntimeSchema.safeParse(next)
            if (parsed.success) pickGoalRuntime(thread.id, plan.revision, picked.key, parsed.data)
          }}
          onClose={() => setPicking((current) => ({ ...current, open: false }))}
        />
      ) : null}
    </>
  )
}

/** Whose model a line runs on: a button while it can still change, else plain text in the same place. */
function Picker({ name, runtime, disabled, onPress }: { name: string; runtime: SingleRuntime; disabled: boolean; onPress?: () => void }) {
  const hostAuto = useHostAuto()
  const { model, effort } = runtimeParts(singleRuntimeVoice(runtime), runtime, hostAuto)
  const content = (
    <>
      <ProviderMark driver={runtime.driver} size={14} />
      <Text numberOfLines={1} style={[styles.model, onPress === undefined && styles.settled]}>{model}</Text>
      <Text numberOfLines={1} style={styles.effort}>{effort}</Text>
      {onPress === undefined ? null : <HugeiconsIcon color={colors.dim} icon={ArrowDown01Icon} size={14} strokeWidth={1.7} />}
    </>
  )
  const spoken = `Model for ${name}, ${[model, effort].filter(Boolean).join(', ')}`
  return onPress === undefined
    ? <View accessible accessibilityLabel={spoken} style={styles.picker}>{content}</View>
    : <Pressable accessibilityLabel={spoken} accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.picker, pressed && styles.pressed]}>{content}</Pressable>
}

/** A work thread in the project thread that proposed it: its face, title and count. A tap opens it. */
export function WorkThreadDoor({ row, onOpen }: { row: WorkThreadDoorRow; onOpen: (chatId: string) => void }) {
  return (
    <Pressable
      accessibilityLabel={`Open work thread ${row.title}, ${row.done} of ${row.total} Sessions done`}
      accessibilityRole="button"
      hitSlop={{ top: 6, bottom: 6, left: 8, right: 24 }}
      onPress={() => onOpen(row.chatId)}
      style={({ pressed }) => [styles.door, pressed && styles.pressed]}
    >
      <View style={styles.face}>
        <HugeiconsIcon color={colors.muted} icon={projectIcon(row.icon)} size={15} strokeWidth={1.7} />
        <StatusDot edge={colors.background} mark={row.mark} style={styles.dot} />
      </View>
      <View style={styles.doorWords}>
        <Text numberOfLines={1} style={styles.doorTitle}>{row.title}</Text>
        <Text style={[styles.note, styles.count]}>{threadCount(row)} Sessions</Text>
      </View>
    </Pressable>
  )
}

/** What the user can do with the thread itself: carry on after Stop, or put it away once every Session is done. */
export function WorkThreadStep({ row, connected }: { row: WorkThreadStepRow; connected: boolean }) {
  const { actOnWorkThread } = useWorkspaceActions()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const settle = row.step === 'settle'
  const press = async () => {
    setBusy(true)
    setError(null)
    try {
      await actOnWorkThread(settle
        ? { type: 'settle_work_thread', workThreadId: row.thread.id }
        : { type: 'set_work_thread_stopped', workThreadId: row.thread.id, stopped: false })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Manor did not answer. Try again.')
    }
    setBusy(false)
  }
  return (
    <View style={styles.step}>
      <CardButton label={settle ? 'Settle thread' : 'Resume'} variant={settle ? 'primary' : 'secondary'} disabled={busy || !connected} busy={busy} onPress={() => void press()} />
      {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: spacing.md, padding: 14 },
  pressed: { opacity: 0.6 },
  head: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  words: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  theme: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 15, fontWeight: '500', lineHeight: 20 },
  accepted: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  note: { color: colors.dim, fontFamily: fonts.sans, fontSize: 12, lineHeight: 16 },
  goal: { marginTop: spacing.xs, color: colors.muted, fontFamily: fonts.sans, fontSize: 13, lineHeight: LINE },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingLeft: BRANCH_ROOM },
  icon: { justifyContent: 'center' },
  planned: { alignSelf: 'center', paddingVertical: 4 },
  title: { color: colors.text, fontFamily: fonts.sans, fontSize: 13, lineHeight: LINE },
  picker: { maxWidth: '58%', minHeight: ROW, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5 },
  model: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 13, lineHeight: LINE },
  effort: { flexShrink: 0, color: colors.dim, fontFamily: fonts.sans, fontSize: 13, lineHeight: LINE },
  settled: { color: colors.muted },
  more: { minHeight: 44, justifyContent: 'center', paddingLeft: BRANCH_ROOM },
  moreText: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.xs },
  error: { color: colors.danger, fontFamily: fonts.sans, fontSize: 13 },
  door: { maxWidth: '100%', alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 10 },
  face: { width: 26, height: 26, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface2 },
  dot: { right: -4, bottom: -3 },
  doorWords: { flexShrink: 1, minWidth: 0, gap: 1 },
  doorTitle: { color: colors.text, fontFamily: fonts.sans, fontSize: 13, fontWeight: '500', lineHeight: 17 },
  count: { color: colors.muted, fontVariant: ['tabular-nums'] },
  step: { alignItems: 'flex-end', gap: spacing.xs },
})

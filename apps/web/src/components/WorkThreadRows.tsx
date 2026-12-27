import { useContext, useState, useSyncExternalStore, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { CellsIcon, CheckmarkCircle02Icon } from '@hugeicons/core-free-icons'
import { sessionRuntimeLabel, subscribeOffModels } from '@manor/client-runtime/runtime-choices'
import { SingleRuntimeSchema, isOpenWorkThread, type ChatOverride, type SingleRuntime, type WorkThread } from '@manor/contracts'
import { CARD_RESHAPE } from '../motion'
import { projectIcon } from '../projectAppearance'
import { readSingleRuntime } from '../runtimeChoices'
import { decideGoal, landAction, pickGoalRuntime, planAfter, readGoalDraft, shownPlan, subscribeGoalDrafts, threadCount, type GoalCardRow, type ThreadLandingView, type WorkThreadAction, type WorkThreadDoorRow, type WorkThreadStepRow } from '../state'
import { Icon } from './Icon'
import { ProviderMark } from './ProviderMark'
import { SingleRuntimeControl } from './SingleRuntimeControl'
import { StatusDot } from './StatusDot'
import { RowArrivalsContext, arrivalKey } from './rowArrivals'
import { Branches } from './ui/Branches'
import { Button } from './ui/Button'
import { SIDE_SURFACE } from './ui/dockPanel'

/** What the rows of a work thread need from the chat they stand in. */
export interface WorkThreadControls {
  connected: boolean
  /** The model this chat runs on, which the goal card's first picker sets like the composer's own. */
  runtime: { override: ChatOverride; fallback: SingleRuntime; onChange: (override: ChatOverride) => void }
  act: (action: WorkThreadAction) => Promise<unknown>
  onOpenChat: (chatId: string) => void
}

/** Every model on the card ends at the card's right edge, on one line. The margin takes back the button's own padding. */
const PICKER = '-mr-2 flex flex-none items-center justify-end'
/** A planned Session is 36px high, or 48px with the line that says what it builds on. */
const ROW = 36
const ROW_AFTER = 48

/**
 * The goal of a work thread (2026-12-26): its theme and model, the goal, the Sessions it plans
 * and what each runs on. Nothing starts before Accept. Accepted, the same card stays as the
 * record of what was agreed, with the models as plain text.
 */
export function GoalCard({ row, controls }: { row: GoalCardRow; controls: WorkThreadControls }) {
  const { thread, plan } = row
  const read = () => readGoalDraft(thread.id, plan.revision)
  const draft = useSyncExternalStore(subscribeGoalDrafts, read, read)
  const [open, setOpen] = useState(false)
  const arrivals = useContext(RowArrivalsContext)
  const [arrived] = useState(() => arrivals !== null && arrivals.current.ready && !arrivals.current.known.has(arrivalKey(row)))
  const accepted = plan.acceptedAt !== undefined
  const pending = !accepted && isOpenWorkThread(thread)
  const disabled = draft.busy !== null || !controls.connected
  const threadRuntime = readSingleRuntime(controls.runtime.override, controls.runtime.fallback)
  const items = shownPlan(plan.items, open)
  let height = 0
  const branches = items.map((item) => {
    const step = item.after.length > 0 ? ROW_AFTER : ROW
    height += step
    return height - step / 2
  })
  const hidden = plan.items.length - items.length
  const reject = async () => {
    // Without an approved goal the thread goes with its card, so the user goes back to where it was proposed.
    if (await decideGoal(row, 'reject', controls.act) && thread.approved === undefined) controls.onOpenChat(thread.sourceChatId)
  }

  return (
    <motion.section
      aria-label={`Goal of ${thread.title}`}
      data-reveal-target
      tabIndex={-1}
      initial={arrived ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={CARD_RESHAPE}
      className={`mx-auto flex w-full max-w-[620px] scroll-mt-16 scroll-mb-[var(--composer-dock,0px)] flex-col gap-3 rounded-xl ${SIDE_SURFACE} px-4 py-3 shadow-pill outline-none`}
    >
      <div>
        <div className="flex min-h-9 items-center gap-2">
          <Icon icon={projectIcon(thread.icon)} size={16} className="flex-none text-muted" />
          <span className="min-w-0 truncate text-[14px] font-medium text-text">{thread.title}</span>
          {plan.revision === 1 ? null : <span className="flex-none text-[12px] text-dim tabular-nums">v{plan.revision}</span>}
          {accepted ? (
            <span className="flex flex-none items-center gap-1 text-[12px] text-dim">
              <Icon icon={CheckmarkCircle02Icon} size={13} />Accepted
            </span>
          ) : null}
          <span className="flex-1" />
          <span className={PICKER}>
            {pending ? (
              <SingleRuntimeControl
                override={threadRuntime}
                fallback={threadRuntime}
                standard={controls.runtime.fallback}
                drop="auto"
                disabled={disabled}
                onChange={controls.runtime.onChange}
              />
            ) : <RuntimeText runtime={plan.runtime ?? threadRuntime} />}
          </span>
        </div>
        <p className="m-0 mt-1 text-[13px] leading-[1.45] whitespace-pre-line text-muted [overflow-wrap:anywhere]">{plan.goal}</p>
      </div>
      <div className="relative">
        <Branches className="left-px" rows={hidden === 0 ? branches : [...branches, height + 14]} />
        <ul aria-label="Planned Sessions" className="m-0 flex list-none flex-col p-0 pl-6.5">
          {items.map((item) => {
            const after = item.after.length === 0 ? undefined : planAfter(item, thread, plan)
            const runtime = draft.runtimes[item.key] ?? item.runtime
            return (
              <li key={item.key} className="flex min-w-0 items-center gap-2 text-[13px]" style={{ height: item.after.length > 0 ? ROW_AFTER : ROW }}>
                <Icon icon={CellsIcon} size={15} className="flex-none text-muted" />
                <span className="flex min-w-0 flex-1 flex-col" title={item.summary}>
                  <span className="truncate text-text">{item.title}</span>
                  {after === undefined ? null : <span className="truncate text-[12px] text-dim">{after}</span>}
                </span>
                <span className={PICKER}>
                  {pending ? (
                    <SingleRuntimeControl
                      override={runtime}
                      fallback={item.runtime}
                      standard={item.runtime}
                      drop="auto"
                      disabled={disabled}
                      onChange={(next) => {
                        const parsed = SingleRuntimeSchema.safeParse(next)
                        if (parsed.success) pickGoalRuntime(thread.id, plan.revision, item.key, parsed.data)
                      }}
                    />
                  ) : <RuntimeText runtime={item.runtime} />}
                </span>
              </li>
            )
          })}
        </ul>
        {hidden === 0 ? null : (
          <button
            type="button"
            className="ml-6.5 h-7 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left text-[13px] text-muted [font-family:inherit] hover:text-text"
            onClick={() => setOpen(true)}
          >
            Show all {plan.items.length}
          </button>
        )}
      </div>
      {pending ? (
        <div className="flex items-center justify-end gap-2">
          <Button size="compact" variant="ghost" disabled={disabled} onClick={() => void reject()}>
            {draft.busy === 'reject' ? 'Rejecting…' : 'Reject'}
          </Button>
          <Button size="compact" variant="primary" disabled={disabled} onClick={() => void decideGoal(row, { accept: threadRuntime }, controls.act)}>
            {draft.busy === 'accept' ? 'Accepting…' : 'Accept'}
          </Button>
        </div>
      ) : null}
      {draft.error === null ? null : <p role="alert" className="m-0 text-[13px] text-danger">{draft.error}</p>}
    </motion.section>
  )
}

/** A model that is settled: what the picker showed, without the picker. */
function RuntimeText({ runtime }: { runtime: SingleRuntime }) {
  const read = () => sessionRuntimeLabel(runtime)
  const label = useSyncExternalStore(subscribeOffModels, read, read)
  return (
    <span className="flex min-w-0 items-center gap-1.5 px-2 text-meta text-muted">
      <ProviderMark driver={runtime.driver} size={13} />
      <span className="truncate">{label}</span>
    </span>
  )
}

/** A work thread in the project thread that proposed it: its face, title and count. A press opens it. */
export function WorkThreadDoor({ row, onOpen }: { row: WorkThreadDoorRow; onOpen?: (chatId: string) => void }) {
  return (
    <button
      type="button"
      disabled={onOpen === undefined}
      onClick={() => onOpen?.(row.chatId)}
      aria-label={`Open work thread ${row.title}, ${row.done} of ${row.total} Sessions done`}
      className="grid h-9.5 max-w-full min-w-0 cursor-pointer grid-cols-[26px_minmax(0,1fr)] items-center gap-x-2.5 self-start rounded-md border-0 bg-transparent p-0 text-left text-[13px] text-text outline-none [font-family:inherit] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-default"
    >
      <span aria-hidden="true" className="relative inline-flex size-6.5 items-center justify-center rounded-full border border-line bg-surface-2 text-muted">
        <Icon icon={projectIcon(row.icon)} size={15} />
        <StatusDot mark={row.mark} edge="border-bg" />
      </span>
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate leading-[17px] font-medium">{row.title}</span>
        <span className="text-meta text-muted tabular-nums">{threadCount(row)} Sessions</span>
      </span>
    </button>
  )
}

/** One thing at a time asked of a work thread, with the refusal kept beside the button. */
function useThreadAction(act: WorkThreadControls['act']) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: WorkThreadAction) => {
    setBusy(true)
    setError(null)
    try {
      await act(action)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Manor did not answer. Try again.')
    }
    setBusy(false)
  }
  return { busy, error, run }
}

/**
 * What the user can do with the thread itself: carry on after Stop, bring its work to main,
 * or put it away once every Session is done.
 */
export function WorkThreadStep({ row, controls }: { row: WorkThreadStepRow; controls: WorkThreadControls }): ReactNode {
  const { busy, error, run } = useThreadAction(controls.act)
  if (row.landing !== undefined) return <LandingCard thread={row.thread} landing={row.landing} controls={controls} />
  const settle = row.step === 'settle'
  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button size="compact" variant={settle ? 'primary' : 'secondary'} disabled={busy || !controls.connected} onClick={() => void run(settle
        ? { type: 'settle_work_thread', workThreadId: row.thread.id }
        : { type: 'set_work_thread_stopped', workThreadId: row.thread.id, stopped: false })}
      >
        {settle ? 'Settle thread' : 'Resume'}
      </Button>
      {error === null ? null : <p role="alert" className="m-0 text-[13px] text-danger">{error}</p>}
    </div>
  )
}

/**
 * The step to main (2026-12-27): which Sessions go along, and Merge. It stands at the foot while anything waits, so an urgent fix can go early.
 */
function LandingCard({ thread, landing, controls }: { thread: WorkThread; landing: ThreadLandingView; controls: WorkThreadControls }) {
  const { busy, error, run } = useThreadAction(controls.act)
  const [open, setOpen] = useState(false)
  const { sessions, into, finished } = landing
  const shown = shownPlan(sessions, open)
  const disabled = busy || landing.busy || !controls.connected
  const problem = error ?? landing.problem
  return (
    <section
      aria-label={`Merge into ${into}`}
      data-reveal-target
      tabIndex={-1}
      className={`mx-auto flex w-full max-w-[620px] scroll-mt-16 scroll-mb-[var(--composer-dock,0px)] flex-col gap-2 rounded-xl ${SIDE_SURFACE} px-4 py-3 shadow-pill outline-none`}
    >
      <div>
        <div className="flex min-h-7 items-center">
          <span className="min-w-0 truncate text-[14px] font-medium text-text">Merge into {into}</span>
        </div>
        <ul aria-label="Sessions that go along" className="m-0 flex list-none flex-col p-0">
          {shown.map(({ key, title }) => (
            <li key={key} className="flex h-7 min-w-0 items-center gap-2 text-[13px] text-text">
              <Icon icon={CellsIcon} size={15} className="flex-none text-muted" />
              <span className="truncate" title={title}>{title}</span>
            </li>
          ))}
          {shown.length === sessions.length ? null : (
            <li>
              <button
                type="button"
                className="h-7 cursor-pointer rounded-sm border-0 bg-transparent p-0 text-left text-[13px] text-muted [font-family:inherit] hover:text-text"
                onClick={() => setOpen(true)}
              >
                Show all {sessions.length}
              </button>
            </li>
          )}
        </ul>
      </div>
      {problem === undefined ? null : <p role="alert" className="m-0 text-[13px] text-danger [overflow-wrap:anywhere]">{problem}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {finished && !landing.busy ? (
          <Button size="compact" variant="ghost" title="The work stays on the thread's branch." disabled={disabled} onClick={() => void run({ type: 'settle_work_thread', workThreadId: thread.id, unmerged: true })}>
            Settle without merging
          </Button>
        ) : null}
        <Button size="compact" variant={finished ? 'primary' : 'secondary'} title={landing.waits ? 'The final check comes first.' : undefined} disabled={disabled || landing.waits} onClick={() => void run(landAction(thread, landing))}>
          {landing.busy || busy ? 'Merging…' : landing.action}
        </Button>
      </div>
    </section>
  )
}

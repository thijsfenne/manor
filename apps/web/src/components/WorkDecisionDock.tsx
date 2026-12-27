import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp01Icon, CellsIcon, CircleCheckIcon, DashedLineCircleIcon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { BotConfig } from '@manor/contracts'
import type { WorkAcceptanceOptions } from '@manor/client-runtime/commands'
import { acceptWorkProposal, setWorkChangesOpen } from '@manor/client-runtime/work-proposals'
import { WORK_RESULT_CONNECTION_LOST, openWorkDecisions, workConfirmTitle, workDecisionCounts, workDecisionsShown, workResultActionLabels, type OpenWorkDecision, type Row, type WorkHandoffRow, type WorkResult } from '../state'
import { EASE_OUT } from '../motion'
import { LOST_ANSWER } from '../lostConnection'
import { useRequest } from '../useRequest'
import { useWorkProposal } from '../useWorkProposal'
import { Icon } from './Icon'
import { Button } from './ui/Button'
import { ScrollFade } from './ui/ScrollFade'
import { useDismiss } from './ui/useDismiss'
import { WORK_CHANGES_FIELD, useConfirmWait, type WorkResultActions } from './WorkResultBody'

// The pill comes and goes as the cards scroll past, so the fade stays short and quiet.
const FADE = { duration: 0.2, ease: EASE_OUT }
/** The strip the open pill floats in, `--pill-strip` in styles.css: the rows run on behind it and fade out over it. */
const PILL_STRIP = 38

/** How a Session's changed files stand against its Ready result, as its status read last said. */
export interface SessionReadiness {
  /** The Session's changed files Confirm leaves out, the diff's Not included. */
  excluded: (sessionId: string) => number | undefined
  /** Reads that again; asked when a row appears and when the Session moves on. */
  ask: (sessionId: string) => void
  /** Changes when the Session gets a new message, so the count is read again. */
  updatedAt: (sessionId: string) => number | undefined
}

// Same frosted fill and hairline as the composer below it, so it lifts off the canvas.
const FROST = 'border border-composer-line backdrop-blur-[16px] backdrop-saturate-[1.08]'

/**
 * The Session cards in this thread that wait on the user, as a pill above the composer
 * that counts them. A press grows it into the list, one row per card with that card's two
 * actions under the card's labels; the rest of a row scrolls to the card. The list hangs
 * over the thread, which holds still, and closes on the pill, Escape, a press in the chat
 * or a jump to a card. It never opens by itself. The pill goes while every waiting card is
 * in view, and until the thread has said which ones are (`inView` null).
 *
 * `direct` is a Session's own thread, which only ever holds its single result: that stays
 * a plain row, so Confirm is one press, and its title opens the diff. A result whose
 * Session works again drops out until it waits once more.
 */
export function WorkDecisionDock({ rows, inView, direct = false, footerRef, ...rowProps }: {
  rows: readonly Row[]
  inView: ReadonlySet<string> | null
  direct?: boolean
  /** The pill and the composer; a press outside them closes the list. */
  footerRef: RefObject<HTMLElement | null>
} & RowProps) {
  const [expanded, setExpanded] = useState(false)
  // A project thread's own sessions stand in the room's overview, not here (2026-10-11).
  const open = openWorkDecisions(rows)
  // The next card to arrive finds the pill closed again.
  if (expanded && open.length === 0) setExpanded(false)
  return (
    <AnimatePresence initial={false}>
      {!workDecisionsShown(open, inView, expanded) ? null : (
        <motion.div
          key="work-decisions"
          role="region"
          aria-label="Needs you"
          className={`mb-2 w-full min-w-0 max-w-[760px] ${direct ? 'pointer-events-auto' : '@container relative h-8'}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={FADE}
        >
          {direct ? (
            <div className={`rounded-2xl bg-[color-mix(in_srgb,var(--color-composer)_82%,transparent)] p-1 ${FROST}`}>
              <DecisionRows open={open} {...rowProps} />
            </div>
          ) : (
            <DecisionPill open={open} expanded={expanded} onExpand={setExpanded} footerRef={footerRef}>
              <DecisionRows listed open={open} {...rowProps} onReveal={(rowKey, focus) => {
                setExpanded(false)
                rowProps.onReveal(rowKey, focus)
              }} />
            </DecisionPill>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** One box for the pill and the list, so it grows instead of swapping; `.decision-dock` in `styles.css` moves it. */
function DecisionPill({ open, expanded, onExpand, footerRef, children }: {
  open: readonly OpenWorkDecision[]
  expanded: boolean
  onExpand: (expanded: boolean) => void
  footerRef: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLButtonElement>(null)
  const counts = workDecisionCounts(open)
  useDismiss(expanded, () => onExpand(false), {
    within: [footerRef],
    onEscape: () => {
      // The rows are about to hide, and focus must not go with them.
      if (list.current?.contains(document.activeElement) === true) pill.current?.focus()
      onExpand(false)
    },
  })
  // Each opening starts at the top, where a ready result stands.
  useEffect(() => {
    const scroller = list.current?.querySelector('ul')?.parentElement
    if (expanded && scroller != null) scroller.scrollTop = 0
  }, [expanded])
  return (
    <div
      data-open={expanded}
      className={`decision-dock pointer-events-auto absolute bottom-0 left-0 max-w-full overflow-hidden ${FROST} ${expanded
        ? 'bg-[color-mix(in_srgb,var(--color-composer)_97%,transparent)] shadow-popover'
        : 'bg-[color-mix(in_srgb,var(--color-composer)_88%,transparent)] shadow-pill'}`}
    >
      <div className="fold" data-open={expanded}>
        <div ref={list} id={listId}>
          <ScrollFade vertical foot={PILL_STRIP} className="decision-list" scrollerClassName="scrollbar-hidden scroll-pb-(--pill-strip) px-1 pt-1 pb-(--pill-strip)">
            {children}
          </ScrollFade>
        </div>
      </div>
      <div className="decision-pill pointer-events-none relative min-w-0 self-end justify-self-start">
        <button
          ref={pill}
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={counts.join(', ')}
          onClick={() => onExpand(!expanded)}
          // Open, the pill floats over the rows that run on behind it, so it needs a ground of its own.
          className={`pointer-events-auto flex h-[30px] max-w-full cursor-pointer items-center gap-1.5 corner-round rounded-(--pill-radius) border-0 pr-2 pl-2.5 text-[13px] whitespace-nowrap text-muted ${expanded
            ? 'bg-[color-mix(in_srgb,var(--color-text)_8%,var(--color-composer))]'
            : 'bg-transparent hover:bg-surface-2'}`}
        >
          <Icon icon={CellsIcon} size={15} className="flex-none text-dim" />
          {counts.map((count, index) => <span key={index} className={index === 0 ? 'text-text' : ''}>{count}</span>)}
          <Icon icon={ArrowUp01Icon} size={14} className={`flex-none transition-transform duration-200 ease-arrive motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </div>
    </div>
  )
}

interface RowProps {
  bots: BotConfig[]
  onAcceptProposal: (handoffId: string, options: WorkAcceptanceOptions) => Promise<unknown> | void
  onRejectProposal: (handoffId: string) => void
  resultActions: WorkResultActions
  readiness?: SessionReadiness
  onReveal: (rowKey: string, focus?: string) => void
}

function DecisionRows({ open, listed = false, bots, onAcceptProposal, onRejectProposal, resultActions, readiness, onReveal }: RowProps & {
  open: readonly OpenWorkDecision[]
  listed?: boolean
}) {
  const reduce = useReducedMotion() ?? false
  // Reduced motion keeps the fade and drops the height change.
  const hidden = reduce ? { opacity: 0 } : { opacity: 0, height: 0 }
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      <AnimatePresence initial={false}>
        {open.map((decision) => (
          <motion.li
            key={decision.row.key}
            className="min-w-0 shrink-0 overflow-hidden"
            initial={hidden}
            animate={{ opacity: 1, height: 'auto' }}
            exit={hidden}
            transition={FADE}
          >
            {decision.kind === 'proposal'
              ? <ProposalRow listed={listed} row={decision.row} bots={bots} onAccept={onAcceptProposal} onReject={onRejectProposal} onReveal={onReveal} />
              : <ResultRow listed={listed} row={decision.row} result={decision.row.report!} actions={resultActions} {...(readiness === undefined ? {} : { readiness })} onReveal={onReveal} />}
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  )
}

function ProposalRow({ listed, row, bots, onAccept, onReject, onReveal }: {
  listed: boolean
  row: WorkHandoffRow
  bots: BotConfig[]
  onAccept: (handoffId: string, options: WorkAcceptanceOptions) => Promise<unknown> | void
  onReject: (handoffId: string) => void
  onReveal: (rowKey: string) => void
}) {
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
      secondary={{ label: 'Reject', disabled: proposal.accepting, onClick: () => onReject(row.handoffId) }}
      primary={{
        label: proposal.accepting ? (followUp === undefined ? 'Accepting…' : 'Sending…') : action,
        action,
        disabled: proposal.accepting,
        onClick: () => void acceptWorkProposal(row, bots, onAccept),
      }}
    />
  )
}

/** A result's row: its card's two actions, Confirm or Close among them. The project sidebar's full screen reuses it. */
export function ResultRow({ listed = false, row, result, actions, readiness, onReveal }: {
  listed?: boolean
  row: WorkHandoffRow
  result: WorkResult
  actions: WorkResultActions
  readiness?: SessionReadiness
  onReveal: (rowKey: string, focus?: string) => void
}) {
  const request = useRequest(actions.requestEvents)
  const { pending, cancel } = request
  const { connected, askCheckout } = actions
  const [error, setError] = useState<string | null>(null)
  const sessionId = result.workChatId
  const confirmWait = useConfirmWait(result.handoffId, result)
  const confirmTitle = confirmWait ?? workConfirmTitle(result)
  const labels = workResultActionLabels(result)
  const excluded = sessionId === null ? undefined : readiness?.excluded(sessionId)
  const updatedAt = sessionId === null ? undefined : readiness?.updatedAt(sessionId)
  const askReadiness = readiness?.ask

  // Only the Session's own status knows what Confirm would leave out; read it while the row shows.
  useEffect(() => {
    if (sessionId !== null && connected) askReadiness?.(sessionId)
  }, [sessionId, result.version, updatedAt, connected, askReadiness])

  // The card asks for this too, but it may sit in history that is not rendered yet.
  useEffect(() => {
    if (result.worktree && result.mergeInto === undefined && sessionId !== null) askCheckout(sessionId)
  }, [result.worktree, result.mergeInto, sessionId, askCheckout])

  useEffect(() => {
    if (!connected && pending) {
      cancel()
      setError(WORK_RESULT_CONNECTION_LOST)
    }
    if (connected) setError((current) => current === WORK_RESULT_CONNECTION_LOST || current === LOST_ANSWER ? null : current)
  }, [connected, pending, cancel])

  return (
    <DecisionRow
      listed={listed}
      kind="Ready"
      row={row}
      error={error}
      {...(result.hold !== undefined ? { extra: result.hold }
        : excluded === undefined || excluded === 0 ? {} : { extra: `${excluded} ${excluded === 1 ? 'file' : 'files'} not included` })}
      onReveal={onReveal}
      secondary={{
        label: labels.secondary,
        disabled: pending || !connected,
        // What to change is written on the card: open its field, then bring the card in
        // once the field is there so the scroll lands on it and focus goes into it.
        onClick: () => {
          setWorkChangesOpen(result.handoffId, true)
          requestAnimationFrame(() => onReveal(row.key, WORK_CHANGES_FIELD))
        },
      }}
      primary={{
        label: pending ? labels.pending : labels.primary,
        action: labels.primary,
        disabled: pending || !connected || confirmWait !== undefined,
        ...(confirmTitle === undefined ? {} : { title: confirmTitle }),
        onClick: () => {
          setError(null)
          request.start(
            (requestId) => actions.accept(result.handoffId, result.mergeInto, result.version, requestId),
            { onNotice: (notice) => setError(notice.text) },
          )
        },
      }}
    />
  )
}

interface RowAction {
  label: string
  disabled: boolean
  onClick: () => void
}

function DecisionRow({ listed, kind, row, error, extra, onReveal, secondary, primary }: {
  /** In the pill's list: a mark in place of the word, and only a ready result keeps the filled button. */
  listed: boolean
  kind: 'Proposal' | 'Follow-up' | 'Ready'
  row: WorkHandoffRow
  error: string | null
  /** Where the decision lands when the title cannot say it: the Session a follow-up goes to, or the files Confirm leaves out. */
  extra?: string
  onReveal: (rowKey: string) => void
  secondary: RowAction
  /** `action` names the decision for screen readers while the label says it is underway. */
  primary: RowAction & { action: string; title?: string }
}) {
  return (
    <div className={`flex min-w-0 items-center gap-1.5 rounded-xl py-1 pr-1 pl-1 hover:bg-surface-2 ${listed ? 'min-h-[2.375rem]' : ''}`}>
      <button
        type="button"
        onClick={() => onReveal(row.key)}
        className="flex min-w-0 flex-1 cursor-pointer flex-col items-start rounded-lg border-0 bg-transparent px-2.5 py-1 text-left"
      >
        <span className={`flex w-full min-w-0 gap-2 ${listed ? 'items-center' : 'items-baseline'}`}>
          {listed
            ? <Icon icon={kind === 'Ready' ? CircleCheckIcon : DashedLineCircleIcon} size={16} role="img" aria-label={kind} className={`flex-none ${kind === 'Ready' ? 'text-ok' : 'text-dim'}`} />
            : <span className="shrink-0 text-[12px] text-dim">{kind}</span>}
          <span className="min-w-0 truncate text-[14px] text-text">{row.title}</span>
          {/* Gives way before the title does: in a narrow pane it ends in an ellipsis first. */}
          {extra === undefined ? null : <span className="ml-auto min-w-0 shrink-[4] truncate pl-1 text-[12px] text-dim">{extra}</span>}
        </span>
        {error === null ? null : <span role="alert" className="w-full truncate text-[12px] text-danger">{error}</span>}
      </button>
      <Button
        size="compact"
        variant="ghost"
        disabled={secondary.disabled}
        aria-label={`${secondary.label} ${row.title}`}
        onClick={secondary.onClick}
        className="shrink-0"
      >
        {secondary.label}
      </Button>
      <Button
        size="compact"
        variant={listed && kind !== 'Ready' ? 'secondary' : 'primary'}
        disabled={primary.disabled}
        aria-label={`${primary.action} ${row.title}${extra === undefined ? '' : ` ${extra}`}`}
        {...(primary.title === undefined ? {} : { title: primary.title })}
        onClick={primary.onClick}
        className="shrink-0"
      >
        {primary.label}
      </Button>
    </div>
  )
}

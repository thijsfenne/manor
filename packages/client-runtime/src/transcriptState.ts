import { CODE_REVIEWER_ID, DEFAULT_PROJECT_COLOR, DEFAULT_PROJECT_ICON, GOAL_CHOICES_SHOWN, MAX_GOAL_POINTS, SINGLE_CHAT_VOICE, isCommandGoal, isProjectThreadFile, isProseFile, isStallNudgeLine, projectFileWriteDetail, projectFileWriteLabel, splitUserMessage, writtenFileName } from '@manor/contracts'
import type { GoalCardRow, WorkThreadDoorRow, WorkThreadStepRow } from './workThreads'
import type {
  MessageReaction,
  ConnectCardKind,
  DeliveredFile,
  SlackRichText,
  BotConfig,
  AvatarFinish,
  Chat,
  ChatMode,
  FileAttachment,
  FileEdit,
  GoalChoice,
  GoalUnpublished,
  TurnFileChange,
  EventImage,
  ImageAttachment,
  MemoryChange,
  NotesUpdate,
  MemoryTrace,
  MessageReply,
  InlineQuote,
  SessionMention,
  OutboundChannel,
  OutboundMailAccount,
  OutboundDraftThread,
  PageContextAttachment,
  Project,
  ProjectFileWrite,
  ProjectThreadFile,
  ServerMessage,
  SubagentLaunch,
  ThreadEvent,
  TurnRuntime,
  Usage,
  UserInputAnswers,
  UserInputQuestion,
  WorkHandoff,
  WorkMerge,
} from '@manor/contracts'
import type { PendingDocument } from './threadState'
import { streamedMessages, type LiveTurnShape, type ThreadShape } from './quietState'
import { QUIET_SESSION, sessionGroup, sessionMark, sessionStatus, type SessionLive, type SessionStatus } from './sessionStatus'
import { mergeTargetName } from './threadLanding'
import { isCompacting } from './compacting'
import { completionFor, confirmRequestOf, confirmTasks, confirmTitle, confirmWork, planTasks, type ConfirmProgress, type TaskLine } from './confirmTasks'
import { plainDraftText, plainPreview } from './plainPreview'
import { projectLettersField } from './projectLetters'
import { reuseRows } from './rowReuse'
import { isDeliveredPage } from './deliveredPage'
import { sessionRuntime, type SessionRuntime } from './runtimeChoices'

export type { PlanStanding, TaskLine } from './confirmTasks'
export { foldsWhenDone, planRowKeys, planStanding, planTitle } from './confirmTasks'

type UserEvent = Extract<ThreadEvent, { type: 'user_message' }>
type BotEvent = Extract<ThreadEvent, { type: 'bot_message' }>
type SystemEvent = Extract<ThreadEvent, { type: 'system_note' }>
type RelayEvent = Extract<ThreadEvent, { type: 'bot_relay' }>
type StepEvent = Extract<ThreadEvent, { type: 'bot_message' | 'reasoning' | 'tool_use' | 'tool_result' | 'todo_update' }>

export interface ToolStep {
  kind: 'tool'
  key: string
  toolCallId?: string
  tool: string
  detail?: string
  subject?: string
  targets?: string[]
  /** Signed links to the pictures among `targets`, which the trace shows as thumbnails. */
  images?: { target: string; src: string }[]
  /** The turn delivered a page the chat draws, so the trace shows none of these `images`. */
  imagesHidden?: true
  command?: string
  edits?: FileEdit[]
  /** The subagent call this step ran inside. Such steps stay out of the turn's own trace. */
  parentToolCallId?: string
  /** What kind of helper a subagent call started, when the provider names it. */
  agentType?: string
  /** A subagent launch's brief, title, model and effort, each only where reported. */
  subagent?: SubagentLaunch
  /** A subagent's final answer. */
  output?: string
  /** The first line of a failed call's output, redacted by the server. Only on `error`. */
  error?: string
  /**
   * Work the persona did not wait for. It stays running until that work ends, and is
   * never what the turn is doing right now.
   */
  background?: true
  /** This helper's own reported usage, separate from its parent's turn. */
  usage?: Usage
  status: 'running' | 'done' | 'error' | 'stopped'
  /**
   * Set where the status is a guess rather than an answer: the turn was stopped or
   * died with this call still open. `status` reads `done` there because the step is
   * no longer going anywhere, and that word is too strong to hang a claim about the
   * disk on.
   */
  unconfirmed?: true
  startedAt: number
}

/**
 * Whether this call's `edits` describe the disk, or only what it was about to do.
 *
 * Every driver attaches edits at `tool_use` time, from the tool's *input*, because
 * that is the only moment the two sides of the change are known. So a step carrying
 * edits is a claim about intent until the call comes back, and there are exactly two
 * ways for it never to: the result said error, or the turn was stopped or crashed
 * with the call still open and the sweep below settled it by guessing.
 *
 * A missing result on a turn that ended *normally* is deliberately not one of them.
 * That shape is all over the transcripts, and reading it as "did not land" blanks the
 * file changes of ordinary turns — a bigger lie than the one this prevents, told far
 * more often.
 *
 * One predicate rather than a status check at each call site, because the trace and
 * the summary card under it both read it, and a turn whose trace and card disagree
 * about what changed is worse than either being wrong alone.
 */
export const landed = (step: ToolStep): boolean => step.status === 'done' && step.unconfirmed !== true

/** One block of the model's own trace, kept in place between the tool calls. */
export interface ReasoningStep {
  kind: 'reasoning'
  key: string
  text: string
  parentToolCallId?: string
  startedAt: number
}

/**
 * Assistant text the bot wrote while still working: the "let me check X" before a
 * tool call. It belongs in the trace at the position it was written, not under the
 * answer, because it is narration of the work rather than the result of it.
 */
export interface SayStep {
  kind: 'say'
  key: string
  text: string
  images: EventImage[]
  startedAt: number
  /** The provider message this text is (all or a slice of), which a steer anchors to. */
  messageId?: string
  /** Durable messages folded into this visual beat, kept separate for exact quoting. */
  quoteSources: MessageQuoteSource[]
  /** Partial text a stop or failure cut off and Manor saved as it stood. */
  interrupted?: true
  /** Streamed text not yet durable. Only projected for a turn with an inline steer. */
  live?: boolean
  /** The user's emoji on this message, in a DM. */
  reaction?: MessageReaction
}

export type TurnActivity = ToolStep | ReasoningStep | SayStep

export const isToolStep = (step: TurnActivity): step is ToolStep => step.kind === 'tool'
// `isTaskTool` in turnLabels, repeated because that module imports this one.
const isSubagentCall = (step: ToolStep) => /^(task|agent|spawn_subagent)$/i.test(step.tool)
export const isSayStep = (step: TurnActivity): step is SayStep => step.kind === 'say'
export const isReasoningStep = (step: TurnActivity): step is ReasoningStep => step.kind === 'reasoning'

/** One provider-authored beat, kept whole as one assistant bubble. */
export interface TurnReply {
  kind: 'reply'
  key: string
  text: string
  images: EventImage[]
  /** One entry ordinarily; Work may visually join adjacent provider messages. */
  quoteSources: MessageQuoteSource[]
  /** Never finished: a DM, which shows only whole messages, leaves it out. */
  interrupted?: true
  /** Streamed text not yet durable. Only projected for a turn with an inline steer. */
  live?: boolean
  /** The user's emoji on this message, in a DM. */
  reaction?: MessageReaction
  /** When the beat's first message was written, which a DM shows beside its bubble on a swipe. */
  startedAt?: number
}

/** The stored message a DM reply beat stands for, which a reaction is set on. */
export const reactionTargetOf = (reply: TurnReply): string | undefined =>
  reply.live === true || reply.quoteSources.length !== 1 ? undefined : reply.quoteSources[0]?.eventId

/** Rejoins slices of one provider message without adding paragraph breaks at a steer. */
export function answerTextOf(replies: readonly TurnReply[]): string {
  return replies.reduce((text, reply, index) => {
    const source = reply.quoteSources.find((source) => source.text.length > 0)?.eventId
      ?? (reply.text.length === 0 ? reply.quoteSources[0]?.eventId : undefined)
    const continued = source !== undefined && source === replies[index - 1]?.quoteSources.at(-1)?.eventId
    return text + (index === 0 || continued ? '' : '\n\n') + reply.text
  }, '')
}

/**
 * The user's message sent while a non-DM turn was running, kept where the turn read it.
 * Wraps the whole event row so its hints and forwards stay with it; never an outer row.
 */
export interface TurnUser {
  kind: 'user'
  key: string
  row: Extract<Row, { kind: 'event' }>
}

export interface MessageQuoteSource {
  eventId: string
  text: string
}

/**
 * A run of file changes with nothing the bot said in between. Grouped because a
 * burst of edits is one act — "I rewrote the composer" — and listing each file as
 * its own paragraph-level row buries the sentences around it.
 */
export interface TurnEdits {
  kind: 'edits'
  key: string
  edits: FileEdit[]
}

/**
 * One uninterrupted run of work: the steps and thoughts between two things the bot
 * said. A run rather than a flat list, because what the bot said next explains the
 * steps immediately before it, and nothing else.
 */
export interface TurnWork {
  kind: 'work'
  key: string
  steps: TurnActivity[]
  /** Steps that came right after a landed edit, which the edits block took out of the run. */
  breaks?: Set<string>
}

export interface TurnTodo {
  kind: 'todo'
  key: string
  todos: TaskLine[]
}

export interface TurnAsk {
  kind: 'ask'
  key: string
  ask: AskRecord
}

/** One prepared draft where it landed in the turn's timeline. */
interface DraftItem {
  kind: 'draft'
  key: string
  draft: DraftRecord
}

/**
 * Every draft the turn prepared, as one block where the first one landed. A routine
 * that finds five mails is one act with five independent decisions in it, and the
 * reader needs to see how many are left far more than the exact moment each was
 * written. `TurnRow.timeline` keeps the true order for anything that needs it.
 */
export interface TurnDraft {
  kind: 'draft'
  key: string
  drafts: DraftRecord[]
}

/**
 * Files a turn delivered before the user last spoke in it: an answered question or, outside
 * a DM, a steer. They keep their place in the turn as one block where the first landed,
 * because the turn's foot (`TurnRow.files`) belongs to the stretch that is still going on.
 */
export interface TurnFiles {
  kind: 'files'
  key: string
  files: DeliveredFile[]
}

/**
 * The turn as it reads. A message ends the block before it and the next step opens a
 * new one, so the record never runs past the sentence that explains it. The sentences
 * are in the order they were written; inside one block the steps and the changes are
 * each gathered once instead of interleaved, so a single act reads as a single act.
 * `TurnRow.timeline` keeps the true order for anything that needs it.
 */
export type TurnStanding = TurnReply | TurnTodo | TurnAsk | TurnDraft | TurnUser | TurnFiles
export type TurnSegment = TurnWork | TurnReply | TurnEdits | TurnTodo | TurnAsk | TurnDraft | TurnUser | TurnFiles
type TurnTimelineItem = TurnActivity | TurnTodo | TurnAsk | DraftItem | TurnUser | TurnFiles

/** One ask-user card on a turn. Answers land later on the same record. */
export interface AskRecord {
  key: string
  requestId: string
  questions: UserInputQuestion[]
  answers?: UserInputAnswers
  /**
   * The user steered the turn while this was still unanswered, which released the turn
   * from it. A question left unanswered then says the message took its place.
   */
  superseded?: true
}

/**
 * One connect card. `ready` waits for the first click; `waiting` means a sign-in is
 * open in the browser. The link itself never reaches a client.
 */
export interface ConnectRecord {
  key: string
  connectId: string
  kind: ConnectCardKind
  app: string
  alias?: string
  status: 'ready' | 'waiting' | 'connected' | 'failed'
  reason?: string
  /** Connected after the bot stopped waiting, so its tools arrive on the next message. */
  nextMessage?: true
  /** Failed for good: Retry would only fail again. */
  final?: true
}

/** Prepared Gmail/Slack copy and its terminal state. */
export interface DraftRecord {
  key: string
  draftId: string
  channel: OutboundChannel
  to: string
  subject?: string
  cc?: string
  /** The sending address, when the server knew it at prepare time. */
  from?: string
  /** False when the host cannot read the whole thread; the quote stays, Show more goes. */
  fullThread?: false
  body: string
  mailAccount?: OutboundMailAccount
  slackChannelId?: string
  slackThreadTs?: string
  slackRichText?: SlackRichText
  thread?: OutboundDraftThread
  submission?: {
    slackRichText?: SlackRichText
    status: 'started' | 'uncertain'
    body: string
    subject?: string
    cc?: string
    message?: string
  }
  failure?: string
  closed?: {
    slackRichText?: SlackRichText
    outcome: 'submitted' | 'discarded' | 'snoozed' | 'ignored'
    until?: number
    delivery?: 'recorded' | 'delivered'
    body?: string
    subject?: string
    cc?: string
  }
}

/**
 * One word for where a draft stands, read the same by every row and tally. `open`
 * includes a draft whose last send failed safely: it is editable again and the
 * failure line under it says why. `locked` is a send in flight or one whose fate is
 * unknown; nothing may act on it until the server says.
 */
export type DraftStatus = 'open' | 'locked' | 'sent' | 'saved' | 'discarded' | 'snoozed' | 'ignored'

export function draftStatus(draft: DraftRecord): DraftStatus {
  if (draft.closed !== undefined) {
    if (draft.closed.outcome === 'snoozed') return 'snoozed'
    if (draft.closed.outcome === 'ignored') return 'ignored'
    if (draft.closed.outcome === 'discarded') return 'discarded'
    return draft.closed.delivery === 'delivered' ? 'sent' : 'saved'
  }
  return draft.submission === undefined ? 'open' : 'locked'
}

/** The word a card shows beside its app name: "Discarded", "Sent", and so on. */
export function draftStatusLabel(draft: DraftRecord): string {
  const status = draftStatus(draft)
  if (status === 'open') return draft.failure === undefined ? 'Draft' : 'Failed'
  if (status === 'locked') return draft.submission?.status === 'uncertain' ? 'Uncertain' : 'Sending'
  return { sent: 'Sent', saved: 'Saved', discarded: 'Discarded', snoozed: 'Later', ignored: 'Ignored' }[status]
}

/**
 * A card folds to its header once its decision is taken. Open drafts wait for one, and a
 * send in flight or of unknown fate stays unfolded so its warning line stays in view.
 */
export const draftSettled = (draft: DraftRecord): boolean => {
  const status = draftStatus(draft)
  return status !== 'open' && status !== 'locked'
}

/**
 * What a decided card shows when it is reopened. A send keeps exactly what left, so a
 * field the user cleared stays empty; Discard, Later and Ignore keep the prepared draft.
 */
export function draftShown(draft: DraftRecord): { subject: string; cc: string; body: string } {
  const sent = draft.closed?.outcome === 'submitted' ? draft.closed : draft.submission
  if (sent !== undefined) return { subject: sent.subject ?? '', cc: sent.cc ?? '', body: sent.body ?? draft.body }
  return { subject: draft.subject ?? '', cc: draft.cc ?? '', body: draft.body }
}

/** How many of a group stand where, for the line above a stack of drafts. */
export function tallyDrafts(drafts: readonly DraftRecord[]): Record<DraftStatus | 'uncertain', number> {
  const tally: Record<DraftStatus | 'uncertain', number> = {
    open: 0,
    locked: 0,
    uncertain: 0,
    sent: 0,
    saved: 0,
    discarded: 0,
    snoozed: 0,
    ignored: 0,
  }
  for (const draft of drafts) {
    const status = draftStatus(draft)
    tally[status === 'locked' && draft.submission?.status === 'uncertain' ? 'uncertain' : status] += 1
  }
  return tally
}

/**
 * The one snooze the bubble offers: tomorrow at nine, local time. A date picker in a
 * chat card is a small form, and someone who needs one is better off in the mailbox.
 */
export function snoozeUntilTomorrow(now = Date.now()): number {
  const until = new Date(now)
  until.setDate(until.getDate() + 1)
  until.setHours(9, 0, 0, 0)
  return until.getTime()
}

export interface TurnRow {
  kind: 'turn'
  key: string
  turnId: string
  botId: string
  /** Latest plan snapshot. Later todo_update events replace it, they do not stack. */
  todos?: TaskLine[]
  /** Questions this turn asked, in order, with answers once they land. */
  asks: AskRecord[]
  /** Outbound Gmail/Slack drafts prepared on this turn. */
  drafts: DraftRecord[]
  /**
   * Files the persona handed over with `deliver_file` since the user last spoke in this
   * turn, shown under the answer. Earlier ones stand where they landed (`TurnFiles`).
   */
  files?: DeliveredFile[]
  /** Accounts this turn needed connected, as cards under the answer. */
  connects?: ConnectRecord[]
  /**
   * Designs the turn wrote or changed, by id, in first-change order, each once. The web
   * draws a card for each under the answer.
   */
  designs?: string[]
  /** Provider activity in order, kept separately for summaries and tool state. */
  activities: TurnActivity[]
  /** Provider-neutral messages, work, plans and questions in the order they arrived. */
  timeline: TurnTimelineItem[]
  /** Everything the turn did before its answer, in order, behind one "Worked" header. */
  segments: TurnSegment[]
  /**
   * The last thing the bot said, and all that is left standing once the turn is
   * done. Everything written before it narrated work that is now over, and folds
   * away with that work.
   */
  answer: TurnReply[]
  /** Everything after the last work step, kept standing in its original order. */
  tail: TurnStanding[]
  /** First and last durable event of the turn, which is what "Worked for 4m" counts. */
  startedAt?: number
  endedAt?: number
  /**
   * The model the CLI said served this turn, in the provider's own words. Absent on
   * turns written before drivers reported it, and on any driver that does not. Never
   * the persona's configured or pinned value: those are what was asked for, and the
   * only reason this exists is that the two can differ and a persona cannot be asked.
   */
  reportedModel?: string
  /**
   * What the turn ran on: the provider whose CLI started and the model it was asked for.
   * Absent on older turns, and on turns no provider ran. See `providerSwitches`.
   */
  runtime?: TurnRuntime
  /** Background work or a Session started this turn, not the user. See `providerSwitches`. */
  woken?: true
  /** Observed sources plus the separate model's post-turn usage judgment. */
  memoryTrace?: MemoryTrace
  /**
   * What this turn changed in memory, per file. The daily-log writer's lines
   * arrive after the turn finished, on the chain's last turn. These paths never
   * count as changed files.
   */
  memoryChanges?: MemoryChange[]
  /** The persona's own notes changed in this turn: the "Updated its notes" line with View and Undo. */
  notesUpdate?: NotesUpdate
  /** A memory-off persona's lasting rule, offered as a line for its instructions. */
  instructionsOffer?: string
  /**
   * The lines this turn wrote to memory, in order: thread files and cards, a bot's
   * notes or the mail filter. Clients show them as footnotes, not as rows of their own.
   */
  fileWrites?: ProjectFileWrite[]
  /** Measured worktree changes for this finished turn, when snapshots succeeded. */
  fileChanges?: TurnFileChange[]
  /** Absolute roots covered by the measurement. */
  fileChangeRoots?: string[]
  /** Reported edit paths inside those roots that the measurement cannot see. */
  fileChangeUnmeasured?: string[]
  live?: LiveTurnShape
  note?: SystemEvent
  /**
   * Bookkeeping Manor wrote about this turn (a cap, background work stopped, a problem it
   * carried on from). Shown only inside the open trace, never as a line of the thread.
   */
  traceNotes?: { key: string; text: string }[]
  /** A project thread turn's link to each Session it sent the user's message on to, under its reply. */
  sessionLinks?: SessionLink[]
  /** Set only by the durable terminal event; live state disappearing is not enough. */
  completed?: true
  /** Manor accepted this turn's goal_reached: the reached note followed it. */
  goalReached?: true
  /** A durable outgoing consultation explains a turn that yields without a reply. */
  hasSentRelay?: true
  /**
   * The routine fire that started this turn, set only in a DM. There the scheduler's
   * marker leaves the transcript and stands as the first line of the turn's fold, so a
   * DM with a daily routine reads as the conversation rather than a column of alarms.
   */
  routineTrigger?: RoutineTrigger
  /** Lets a continuing DM hide an explicitly quiet historical run, including old reply rows. */
  routineOutcome?: 'quiet' | 'publish'
  /** The turn rightly said nothing: its reaction was the answer, or the user's reaction needed none. */
  quiet?: true
}

/** Whether the turn handed over any file, at its foot or earlier in it. */
const deliveredFiles = (turn: TurnRow): boolean =>
  (turn.files?.length ?? 0) > 0 || (turn.timeline ?? []).some((item) => item.kind === 'files')

/**
 * A turn that is over and never said anything. Worth its own line in the transcript,
 * because the failure it usually means is invisible otherwise: a turn whose process
 * was killed keeps every step it managed to record and simply stops, which renders as
 * a collapsed "Worked for 2m" with nothing underneath and reads as a finished turn.
 *
 * A note beats this, so a turn the server has explained (an error, an abort, the
 * startup sweep's "connection lost") is not silent, it is reported.
 */
export const finishedSilent = (turn: TurnRow): boolean =>
  turn.live === undefined &&
  turn.note === undefined &&
  turn.quiet !== true &&
  turn.hasSentRelay !== true &&
  turn.answer.length === 0 &&
  (turn.asks ?? []).length === 0 &&
  (turn.drafts ?? []).length === 0 &&
  !deliveredFiles(turn) &&
  (turn.connects ?? []).length === 0 &&
  (turn.designs ?? []).length === 0

/**
 * A finished turn that rightly said nothing: its only result is a reaction badge on the
 * user's message, or none at all. Clients drop the row, so no face or fold stands empty.
 */
export const endedQuietly = (turn: TurnRow): boolean =>
  turn.quiet === true &&
  turn.live === undefined &&
  turn.note === undefined &&
  turn.tail.length === 0 &&
  !deliveredFiles(turn) &&
  (turn.connects ?? []).length === 0 &&
  (turn.designs ?? []).length === 0

/** The bot's `react` call: its badge on the user's message is the whole trace it leaves. */
export const isReactTool = (tool: string): boolean => /^(?:mcp__manor__|manor\.)react$/i.test(tool)

/** A card a running DM turn shows before its reply is whole: a draft, a todo list, or a question already answered. */
export const dmLiveCard = (segment: TurnSegment): boolean =>
  segment.kind === 'draft'
  || (segment.kind === 'todo' && segment.todos.length > 0)
  || (segment.kind === 'ask' && segment.ask.answers !== undefined)

/**
 * A finished turn whose only trace is a consultation. In a DM it draws nothing: no face
 * without words to sign, and its fold only opens from that face. Its relay marker says
 * what happened, so clients drop the row instead of leaving an empty gap above it.
 */
export const onlyConsulted = (turn: TurnRow): boolean =>
  turn.live === undefined &&
  turn.note === undefined &&
  turn.hasSentRelay === true &&
  turn.tail.length === 0 &&
  !deliveredFiles(turn) &&
  (turn.connects ?? []).length === 0 &&
  (turn.designs ?? []).length === 0 &&
  (turn.memoryChanges ?? []).length === 0 &&
  turn.segments.every((segment) => segment.kind === 'work' || segment.kind === 'edits')

const dmMemoryMarksCache = new WeakMap<readonly Row[], ReadonlyMap<string, MemoryChange[]>>()

/**
 * Where each DM turn's memory writes are reachable: the notepad in the hover icons of a
 * reply bubble, never a row of their own. A turn that wrote memory without a reply of
 * its own (it messaged someone, the answer came back in a later turn) hands its writes
 * to the same persona's next turn with a reply, or else its previous one. With neither
 * the chat shows no mark; the write stays in the memory folder and in the turn's steps (the user's
 * call, 2026-10-07). Keyed by turn row key.
 */
export function dmMemoryMarks(rows: readonly Row[]): ReadonlyMap<string, MemoryChange[]> {
  const cached = dmMemoryMarksCache.get(rows)
  if (cached !== undefined) return cached
  const turns = rows.filter((row): row is TurnRow => row.kind === 'turn')
  const replies = (turn: TurnRow) => turn.tail.some((segment) => segment.kind === 'reply')
  const carried = new Map<string, MemoryChange[]>()
  turns.forEach((turn, index) => {
    const changes = turn.memoryChanges
    if (changes === undefined || changes.length === 0 || replies(turn)) return
    const same = (other: TurnRow) => other.botId === turn.botId && replies(other)
    const host = turns.slice(index + 1).find(same) ?? turns.slice(0, index).reverse().find(same)
    if (host !== undefined) carried.set(host.key, [...carried.get(host.key) ?? [], ...changes])
  })
  // A turn that only shows its own writes keeps their array, so memoized rows stay put.
  const marks = new Map<string, MemoryChange[]>()
  for (const turn of turns) {
    const own = replies(turn) ? turn.memoryChanges ?? [] : []
    const extra = carried.get(turn.key)
    const shown = extra === undefined ? own : [...own, ...extra]
    if (shown.length > 0) marks.set(turn.key, extra === undefined ? turn.memoryChanges! : shown)
  }
  dmMemoryMarksCache.set(rows, marks)
  return marks
}

/** What a routine marker said, carried into the fold of the turn it started. */
export interface RoutineTrigger {
  /** Frozen into the event, so a rename since does not rewrite what happened. */
  name?: string
  ts: number
  prompt: string
  /** A one-time fire's own moment, so a late one can say so. */
  dueAt?: number
}

/** A Session the project thread sent one of the user's messages on to (`send_to_session`). */
export interface SessionLink {
  sessionChatId: string
  title: string
}

export type Row =
  | {
      kind: 'event'
      key: string
      event: UserEvent | SystemEvent | RelayEvent
      /** On the user's own message: what Manor says about it, shown under the bubble. */
      hints?: string[]
      /** On the user's own message in a project thread: the Sessions it was sent on to. */
      forwards?: SessionLink[]
      /** On the commit request Confirm posted: its steps, drawn as a tasks card instead of the text. */
      confirmTasks?: TaskLine[]
      /** With `confirmTasks`: the card's header, naming what the request commits. */
      confirmTitle?: string
    }
  | WorkHandoffRow
  | GoalCardRow
  | WorkThreadDoorRow
  | WorkThreadStepRow
  | {
      kind: 'pending'
      key: string
      text: string
      images: ImageAttachment[]
      files: FileAttachment[]
      documents?: PendingDocument[]
      pageContexts: PageContextAttachment[]
      replyTo?: MessageReply
      quotes?: InlineQuote[]
      sessions?: SessionMention[]
    }
  | TurnRow
  | SessionListRow
  | CardStackRow

/** Where a Session stands in its thread's list, told by the dot on its icon alone. */
export type SessionMark = 'waiting' | 'working' | 'started' | 'failed' | 'stopped' | 'done' | 'rejected'

/** One Session as a project thread lists it: its title, its dot, and what it runs on. */
export interface SessionListEntry {
  /** Null on a proposal the user rejected, which never got a Session. */
  chatId: string | null
  title: string
  mark: SessionMark
  /** Absent when no model is known; the row is then its title alone. */
  runtime?: SessionRuntime
  /** When its chat last moved, or the user rejected it, which orders the finished ones. */
  at: number
  /** The cards it stands for, so a jump to one lands on this row. */
  cardKeys: readonly string[]
}

/**
 * In a project thread: the Sessions of one stretch, everything since the user's last
 * message, one row each (2026-12-21). Built by `projectThreadFeed`; no other room has one.
 */
export interface SessionListRow {
  kind: 'session_list'
  key: string
  /** In the order they draw (`orderedSessions`). */
  sessions: SessionListEntry[]
}

/**
 * In a project thread: the cards that wait on the user and follow each other, as one stack
 * (2026-12-22). One card alone is a stack of one, so a second card joining it, or its
 * neighbour being decided, keeps the row and what is open in it.
 */
export interface CardStackRow {
  kind: 'card_stack'
  key: string
  cards: readonly WorkHandoffRow[]
}

/** Finds the visual row that owns a quote's durable source event. */
export const rowHasQuoteSource = (row: Row, eventId: string): boolean => row.kind === 'event'
  ? row.event.id === eventId
  : row.kind === 'turn' && row.timeline.some((item) =>
      item.kind === 'user' ? item.row.event.id === eventId
        : item.kind === 'say' && item.quoteSources.some((source) => source.eventId === eventId),
    )

/**
 * The message a Session's result card means by "Open report": the longest thing the
 * lead said in the last turn that called `goal_reached`, since the call itself asks for
 * only a short closing line after the report. Undefined when no loaded turn called it.
 */
export function goalReportEventId(rows: readonly Row[]): string | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!
    // Only a call that landed reported: a refused ("already reached") or stopped one did not.
    if (row.kind !== 'turn' || !row.activities.some((step) => isToolStep(step) && landed(step) && /goal_reached$/.test(step.tool))) continue
    let report: { eventId: string; length: number } | undefined
    for (const item of row.timeline) {
      if (item.kind !== 'say') continue
      const source = item.quoteSources[0]
      if (source !== undefined && (report === undefined || item.text.length > report.length)) report = { eventId: source.eventId, length: item.text.length }
    }
    return report?.eventId
  }
  return undefined
}

/** One durable outgoing consultation, and the standing pair that contains it. */
export interface TurnConsultation {
  botId: string
  pairChatId: string
}

/**
 * The personas a turn messaged, derived from its durable sent markers. Received and
 * failed markers keep their own transcript rows but cannot join an outgoing pile:
 * in the peer's DM they may name a turn that does not exist in that thread.
 */
export function consultationsByTurn(rows: readonly Row[]): ReadonlyMap<string, readonly TurnConsultation[]> {
  const byTurn = new Map<string, TurnConsultation[]>()
  for (const row of rows) {
    if (row.kind !== 'event' || row.event.type !== 'bot_relay' || row.event.phase !== 'sent') continue
    const event = row.event
    const consultations = byTurn.get(event.turnId) ?? []
    if (consultations.some((consultation) => consultation.botId === event.peerBotId)) continue
    consultations.push({ botId: event.peerBotId, pairChatId: event.pairChatId })
    byTurn.set(event.turnId, consultations)
  }
  return byTurn
}

/** One bot's messages both ways within one exchange, drawn as a single "N messages with" line. */
export interface RelayExchange extends TurnConsultation {
  /** Distinct messages: each sent and each received relay counts once. */
  count: number
}

/** The words before a relay marker's face: "Messaged", "Message from", or an exchange's "3 messages with". */
export function relayMarkerAction(phase: RelayEvent['phase'], exchange?: Pick<RelayExchange, 'count'>): string {
  if (exchange !== undefined) return `${exchange.count} ${exchange.count === 1 ? 'message' : 'messages'} with`
  return phase === 'sent' ? 'Messaged' : phase === 'received' ? 'Message from' : 'Message failed from'
}

const relayExchangesCache = new WeakMap<readonly Row[], ReadonlyMap<string, RelayExchange | null>>()

/**
 * Merges each bot's sent and received markers within one exchange into one line. An
 * exchange is a run of relay markers with nothing visible between them; a silent
 * asking turn draws nothing in a DM, so it does not break the run. A bot with only
 * sends, only replies or a failure in the run keeps its own markers. The line sits on
 * the bot's first marker, keyed by event id; its other markers map to null.
 */
export function relayExchanges(rows: readonly Row[]): ReadonlyMap<string, RelayExchange | null> {
  const cached = relayExchangesCache.get(rows)
  if (cached !== undefined) return cached
  const exchanges = new Map<string, RelayExchange | null>()
  let run: RelayEvent[] = []
  const flush = () => {
    if (run.length === 0) return
    const byPeer = new Map<string, RelayEvent[]>()
    for (const event of run) {
      if (event.phase === 'failed') continue
      const key = `${event.botId}\0${event.peerBotId}`
      byPeer.set(key, [...(byPeer.get(key) ?? []), event])
    }
    for (const events of byPeer.values()) {
      const [first] = events
      if (first === undefined || !events.some((event) => event.phase === 'sent') || !events.some((event) => event.phase === 'received')) continue
      const messages = new Set(events.map((event) => `${event.relayId}\0${event.phase}`))
      exchanges.set(first.id, {
        botId: first.peerBotId,
        pairChatId: first.pairChatId,
        count: messages.size,
      })
      for (const event of events.slice(1)) exchanges.set(event.id, null)
    }
    run = []
  }
  for (const row of rows) {
    if (row.kind === 'event' && row.event.type === 'bot_relay') run.push(row.event)
    else if (!(row.kind === 'turn' && onlyConsulted(row))) flush()
  }
  flush()
  relayExchangesCache.set(rows, exchanges)
  return exchanges
}

const stackedMarkersCache = new WeakMap<readonly Row[], {
  exchanges: ReadonlyMap<string, RelayExchange | null>
  result: ReadonlyMap<string, readonly TurnConsultation[]>
}>()

/**
 * Marks the first row of a stacked group with the facepile and every later row
 * with an empty group, so clients can collapse several durable markers into one.
 * Outgoing markers stack by the sending turn; incoming ones stack only while they
 * sit next to each other, so a later reply cannot jump up past a message in between.
 * Single consultations keep their original marker and therefore do not appear here,
 * and neither do markers merged into an exchange line (`relayExchanges`).
 */
export function stackedConsultationMarkers(
  allRows: readonly Row[],
  exchanges: ReadonlyMap<string, RelayExchange | null> = relayExchanges(allRows),
): ReadonlyMap<string, readonly TurnConsultation[]> {
  const cached = stackedMarkersCache.get(allRows)
  if (cached !== undefined && cached.exchanges === exchanges) return cached.result
  // Hidden exchange markers drop out; a visible exchange line stays a row, so replies around it never stack across it.
  const rows = exchanges.size === 0 ? allRows : allRows.filter((row) => row.kind !== 'event' || exchanges.get(row.event.id) !== null)
  const merged = (event: RelayEvent) => exchanges.has(event.id)
  const byTurn = consultationsByTurn(rows.filter((row) => row.kind !== 'event' || !exchanges.has(row.event.id)))
  const seen = new Set<string>()
  const markers = new Map<string, readonly TurnConsultation[]>()
  for (const row of rows) {
    if (row.kind !== 'event' || row.event.type !== 'bot_relay' || row.event.phase !== 'sent' || merged(row.event)) continue
    const event = row.event
    const consultations = byTurn.get(event.turnId)
    if (consultations === undefined || consultations.length < 2) continue
    markers.set(event.id, seen.has(event.turnId) ? [] : consultations)
    seen.add(event.turnId)
  }

  let receivedIds: string[] = []
  let received: TurnConsultation[] = []
  const flushReceived = () => {
    if (received.length >= 2) {
      const [first, ...rest] = receivedIds
      if (first !== undefined) markers.set(first, received)
      for (const id of rest) markers.set(id, [])
    }
    receivedIds = []
    received = []
  }
  for (const row of rows) {
    if (row.kind === 'event' && row.event.type === 'bot_relay' && row.event.phase === 'received' && !merged(row.event)) {
      const event = row.event
      receivedIds.push(event.id)
      if (!received.some((consultation) => consultation.botId === event.peerBotId)) {
        received.push({ botId: event.peerBotId, pairChatId: event.pairChatId })
      }
      continue
    }
    flushReceived()
  }
  flushReceived()
  stackedMarkersCache.set(allRows, { exchanges, result: markers })
  return markers
}

/** A Session's current reported result, carried by the assignment's one card in the DM that briefed it. */
export interface WorkResult {
  handoffId: string
  workChatId: string | null
  /** The handoff version the result belongs to; Accept and feedback send it back. */
  version: number
  result: string
  limitations?: string
  /** The card's result lines as the lead wrote them; older reports have none. */
  points?: readonly string[]
  leadBotName: string
  /** How many files Confirm commits, the "12 files" that opens the diff. */
  files: number
  /** Who passed the diff, when the result changed code and so had to be reviewed. */
  reviewer?: string
  /** What Confirm approves. Merge needs `mergeInto`, which is only known for a worktree Session. */
  operation: 'none' | 'commit'
  mergeInto?: string
  /** The Session runs in a worktree, so the merge branch is worth asking for. */
  worktree: boolean
  decision: 'open' | 'accepted' | 'closed'
  /** After Confirm: whether the commit or merge actually landed. */
  completion?: {
    status: 'ready' | 'pending' | 'complete' | 'blocked'
    operation: 'none' | 'commit' | 'merge'
    mergeInto?: string
    message?: string
    /** On a blocked one: why Retry is not offered. Absent means it is. */
    retryRefused?: string
    /** Manor's own merge after the commit: its place in the folder's queue, or the conflict fix it holds for the user. */
    merge?: WorkMergeView
  }
  /** Screenshots the lead named, shown as thumbnails under the result. Empty when there are none. */
  evidence: readonly { name: string; src: string; width?: number; height?: number }[]
  /** Why it did not merge into its work thread by itself, while it waits for the user. */
  hold?: string
  /** Decisions the report leaves to the user. Absent when it names none. */
  choices?: readonly GoalChoice[]
}

export interface WorkHandoffRow {
  kind: 'work_handoff'
  key: string
  handoffId: string
  projectId: string
  workChatId: string | null
  title: string
  /** The mode-neutral task as proposed. Legacy proposals that stored a kickoff have none. */
  task?: string
  /** The author's one-sentence goal; proposals without one show the start of `task`. */
  summary?: string
  projectName: string
  projectIcon: Project['icon']
  projectIconSrc?: string
  projectLetters?: string
  projectColor: string
  leadBotId: string
  leadBotName: string
  firstExecutorName?: string
  supportingBotIds: string[]
  supportingBotNames: string[]
  /** A project thread wrote this card, so it opens in Single (2026-10-11). */
  threadAuthored?: true
  /**
   * A persona's brief whose project has a live thread: Accept hands it to that thread,
   * so like the thread's own card it starts Single (2026-11-21).
   */
  threadBound?: true
  /** The Single runtime the thread proposed and its one-line reason; the card opens on it. */
  proposedRuntime?: WorkHandoff['proposedRuntime']
  /** Names of the images and files that go along with the kickoff. */
  attachments?: string[]
  /** Set when every attachment is a picture, which the card counts instead of naming. */
  attachmentsAllImages?: true
  /** The handoff's lifecycle, which decides what the card can still offer. Not a running claim. */
  status: 'Working' | 'Settled' | 'Archived' | 'Deleted'
  /** Where the Session stands, the same reading its overview row and project row use. */
  session: SessionStatus
  result: string | null
  /** The proposal's number from v2 on, which its card names beside the title. */
  revision?: number
  /** A newer revision replaced this proposal: its card is one line pointing at that one. */
  replacedBy?: { key: string; revision: number }
  /** The Session's current result, from goal reached until it is accepted or replaced by feedback. */
  report?: WorkResult
  /** Working again because files changed after it was ready, which the card says in one line. */
  changedAfterReady?: true
  /** Nothing runs and the changed files have no result yet, and why (`workUnpublishedLine`). */
  unpublished?: GoalUnpublished
  acceptedAt: number | null
  mode?: ChatMode
  singleDriver?: Chat['singleDriver']
  /** The model an accepted Single session runs on, its assignee on the card. */
  singleModel?: string
  worktreeAvailable?: boolean
  worktreeBranch?: string | null
  /** Branch name when an accepted Git Session runs directly in the shared checkout instead of a worktree. */
  sharedCheckoutBranch?: string | null
  /**
   * A DM brief handed to its project thread at Accept (2026-10-10). The card follows
   * the session the thread started and opens the thread, where Confirm lives.
   */
  forwarded?: { threadChatId: string | null; phase: 'starting' | 'working' | 'ready' | 'confirmed'; nothingToCommit?: true }
  /**
   * A follow-up for a Session the project thread already runs (2026-12-02): Accept sends it
   * into that Session and starts none. Once sent, the card is one line that opens it.
   */
  followUp?: { sessionChatId: string; title: string; sent: boolean }
  /** The running Session that proposed this card (2026-12-21); its line opens that Session. */
  fromSession?: { chatId: string; title: string }
  /** What its project thread lists for this card: its Session, the one a sent follow-up went to, or the proposal the user rejected. Absent when there is nothing to list. */
  listed?: Omit<SessionListEntry, 'cardKeys'>
}

interface ProjectThreadView {
  feed: Row[]
  /** What the feed leaves out, in the order it arrived (`threadUpdates`). */
  quiet: Row[]
  advice: ReadonlyMap<string, string>
}

const threadViews = new WeakMap<readonly Row[], ProjectThreadView>()

/**
 * What a project thread shows (2026-12-21): the user's own messages, the thread's replies to
 * the user, what waits on the user, and at the end of each stretch one row per Session in it
 * and per proposal the user rejected there.
 * Cards that follow each other stand as one stack.
 * A new message from the user starts the next stretch, so earlier lists stay where they were.
 *
 * Standing alone: the user's messages and a brief handed over from a DM, the thread's turns
 * the user started, a proposal to accept, a result to confirm or a commit that did not land,
 * an error note, the notice a persona's turn writes about itself (the wake limit, a stop),
 * and Manor's answer to something the user did, such as `/clear`.
 *
 * Listed in the project sidebar instead (`threadUpdates`): file writes, learnings, reports,
 * answers and the thread's own turns for a Session's report, result or question, once they
 * asked the user nothing and handed over nothing. Such a turn does not draw while it runs
 * either, or its words would show and then vanish.
 *
 * Never drawn: the wake labels and a background helper's wake line, and a relayed Session
 * question until it is answered: the question card above the composer is where it waits.
 * The thread's advice on that question stands on the card, and later with its answer
 * (`threadQuestionAdvice`). The transcript itself keeps all of it for the thread's context
 * and the memory writer.
 */
export const projectThreadFeed = (rows: readonly Row[]): Row[] => projectThreadView(rows).feed

function projectThreadView(rows: readonly Row[]): ProjectThreadView {
  const cached = threadViews.get(rows)
  if (cached !== undefined) return cached
  const answered = new Set(rows.flatMap((row) =>
    row.kind === 'event' && row.event.type === 'system_note' && row.event.sessionAnswer !== undefined ? [row.event.sessionAnswer.requestId] : []))
  const feed: Row[] = []
  const quiet: Row[] = []
  let start = 'start'
  let cards: WorkHandoffRow[] = []
  let foot: Row | undefined
  // Who the next turn answers: a wake for a Session, unless the user wrote since the last turn.
  let woken = false
  let mine = false
  const adviceKeys = adviceTurns(rows)
  const advice = threadQuestionAdvice(rows, adviceKeys)
  const close = () => {
    if (cards.length > 0) feed.push(reusedSessionList(`sessions:${start}`, cards))
    cards = []
  }
  for (const row of rows) {
    const boundary = stretchKeyOf(row)
    if (boundary !== undefined) {
      close()
      start = boundary
      // A turn the user steered answers them; a message of theirs makes the next turn theirs.
      mine = row.kind !== 'turn'
      woken = false
      feed.push(row)
      continue
    }
    if (row.kind === 'turn') {
      const housekeeping = woken && !mine && quietWakeTurn(row)
      woken = false
      mine = false
      // Its advice stands with the question it answers, on the card and with that answer.
      if (adviceKeys.has(row.key)) continue
      ;(housekeeping ? quiet : feed).push(row)
      continue
    }
    if (row.kind === 'work_handoff') {
      if (threadCardWaits(row)) feed.push(row)
      if (row.listed !== undefined) cards.push(row)
      continue
    }
    // It stands at the very foot, under the list of the stretch it ends.
    if (row.kind === 'work_thread_step') {
      foot = row
      continue
    }
    if (row.kind !== 'event') {
      feed.push(row)
      continue
    }
    const event = row.event
    if (event.type === 'user_message') {
      if (event.source === 'project_thread' && isWake(event)) woken = true
      else if (event.source !== 'project_thread' && event.source !== 'background_wake') feed.push(row)
      continue
    }
    if (!threadUpdateNote(event)) {
      feed.push(row)
      continue
    }
    if (event.sessionQuestion !== undefined && !answered.has(event.sessionQuestion.requestId)) continue
    quiet.push(row)
  }
  close()
  if (foot !== undefined) feed.push(foot)
  const view = { feed: stackCards(feed), quiet, advice }
  threadViews.set(rows, view)
  return view
}

/** The stack a run of cards had last time, so a streamed delta redraws no card. By its first card, like `sessionLists`. */
const cardStacks = new WeakMap<WorkHandoffRow, CardStackRow>()

/** Gathers cards that follow each other into one stack, named after the row above it so it outlives any one card. */
function stackCards(feed: readonly Row[]): Row[] {
  const stacked: Row[] = []
  for (let index = 0; index < feed.length; index += 1) {
    const row = feed[index]!
    if (row.kind !== 'work_handoff') {
      stacked.push(row)
      continue
    }
    const cards = [row]
    for (let next = feed[index + 1]; next?.kind === 'work_handoff'; next = feed[index + 1]) {
      cards.push(next)
      index += 1
    }
    const key = `cards:${stacked.at(-1)?.key ?? 'start'}`
    const held = cardStacks.get(row)
    const same = held !== undefined && held.key === key && held.cards.length === cards.length && held.cards.every((card, at) => card === cards[at])
    const stack: CardStackRow = same ? held : { kind: 'card_stack', key, cards }
    cardStacks.set(row, stack)
    stacked.push(stack)
  }
  return stacked
}

/** The card the user last put in front of a stack, and the place it had there. */
export interface StackFront {
  key: string
  place: number
}

/**
 * Which card of a closed stack stands in front: the one the user put there, or once that
 * one is decided the card that took its place. The first until they browse.
 */
export function stackFront(cards: readonly WorkHandoffRow[], front: StackFront | undefined): number {
  if (front === undefined) return 0
  const at = cards.findIndex(({ key }) => key === front.key)
  return at === -1 ? Math.min(front.place, cards.length - 1) : at
}

/** The two updates the thread's own module writes as words alone, without a field that says what they are. */
const PLAIN_THREAD_UPDATE = /^The previous \d+ questions from “|'s follow-up “.*”, approved by the user in a DM, went to “/s

/** A note that only keeps the user posted. One Manor wrote about the user's own act, or about a failure, is not. */
const threadUpdateNote = (event: ThreadEvent): event is Extract<ThreadEvent, { type: 'system_note' }> =>
  event.type === 'system_note' && event.kind === 'info' && event.botId === undefined && (
    event.projectFileWrite !== undefined || event.sessionAnswer !== undefined || event.sessionQuestion !== undefined ||
    event.projectReport !== undefined || event.threadPending !== undefined || PLAIN_THREAD_UPDATE.test(event.text))

/** Needs you first, then what runs, then what ended without finishing, then finished ones; rejected proposals stand last. */
const MARK_ORDER: Record<SessionMark, number> = { waiting: 0, working: 1, started: 2, failed: 3, stopped: 3, done: 4, rejected: 5 }

/** Nothing is left to happen on these, so they are the rows a long list folds away. */
const isFinished = (mark: SessionMark): boolean => mark === 'done' || mark === 'rejected'

/** The words a screen reader hears for the dot. */
export const SESSION_MARK_TEXT: Record<SessionMark, string> = {
  waiting: 'Needs you', working: 'Working', started: 'Started', failed: 'Failed', stopped: 'Stopped', done: 'Done', rejected: 'Rejected',
}

/** What the dot draws in its 8 by 8 box, the same on the Mac and the phone. Working pulses and started is an open ring, so they draw none. */
export const SESSION_MARK_GLYPH: Partial<Record<SessionMark, string>> = {
  waiting: 'M4 1.9v2.4M4 6v.05', failed: 'M2.6 2.6l2.8 2.8M5.4 2.6L2.6 5.4', stopped: 'M2.6 4h2.8', done: 'M2 4.2l1.4 1.3L6 2.7',
  rejected: 'M2.9 2.9l2.2 2.2M5.1 2.9L2.9 5.1',
}

/** The list's order: by what asks most of the user, finished ones newest first, else as they arrived. */
export const orderedSessions = (sessions: readonly SessionListEntry[]): SessionListEntry[] =>
  [...sessions].sort((a, b) => MARK_ORDER[a.mark] - MARK_ORDER[b.mark] || (isFinished(a.mark) ? b.at - a.at : 0))

/** What tells one row of a list from another: its Session, or the card of a proposal that has none. */
export const sessionEntryKey = ({ chatId, cardKeys }: SessionListEntry): string => chatId ?? cardKeys[0]!

/** Rows a list shows before its oldest finished ones fold away. */
const LISTED_SESSIONS = 3

/**
 * The rows a closed list draws, and the line that stands for the rest: "2 more done",
 * "1 more rejected" or "2 more done, 1 rejected". Null when nothing folds away.
 * Everything unfinished always shows, also beyond the limit.
 */
export function foldedSessions(sessions: readonly SessionListEntry[]): { shown: readonly SessionListEntry[]; more: string | null } {
  const unfinished = sessions.filter(({ mark }) => !isFinished(mark)).length
  const shown = sessions.slice(0, Math.max(LISTED_SESSIONS, unfinished))
  const hidden = sessions.slice(shown.length)
  const rejected = hidden.filter(({ mark }) => mark === 'rejected').length
  const done = hidden.length - rejected
  if (hidden.length === 0) return { shown, more: null }
  return { shown, more: done === 0 ? `${rejected} more rejected` : `${done} more done${rejected === 0 ? '' : `, ${rejected} rejected`}` }
}

/** Where the line that ties a list of several Sessions together runs, and how far its branches reach. */
export const SESSION_BRANCH = { x: 7, reach: 11, radius: 7 } as const

/**
 * That line as an SVG path: down from the title, with a rounded branch to each row at the
 * given heights. One path, so the see-through stroke never doubles where a branch leaves it.
 */
export function sessionBranches(rows: readonly number[]): string {
  const { x, reach, radius } = SESSION_BRANCH
  const end = rows.at(-1)
  if (end === undefined) return ''
  return [`M${x} 0V${end - radius}`, ...rows.map((y) => `M${x} ${y - radius}q0 ${radius} ${radius} ${radius}H${x + reach}`)].join('')
}

/** One entry per Session or rejected proposal: a follow-up sent to a Session that already has a card here adds no second row. */
function sessionEntries(cards: readonly WorkHandoffRow[]): SessionListEntry[] {
  const entries = new Map<string, SessionListEntry>()
  for (const { key, listed } of cards) {
    if (listed === undefined) continue
    const id = listed.chatId ?? key
    const held = entries.get(id)
    entries.set(id, { ...listed, cardKeys: [...held?.cardKeys ?? [], key] })
  }
  return orderedSessions([...entries.values()])
}

/**
 * A stretch whose cards are the same objects as last time keeps its list row, so a
 * streamed delta redraws no earlier list. Keyed by the first card, which a rebuilt row
 * list carries over unchanged (`reuseRows`).
 */
const sessionLists = new WeakMap<WorkHandoffRow, { cards: readonly WorkHandoffRow[]; row: SessionListRow }>()
function reusedSessionList(key: string, cards: readonly WorkHandoffRow[]): SessionListRow {
  const held = sessionLists.get(cards[0]!)
  if (held !== undefined && held.row.key === key && held.cards.length === cards.length && held.cards.every((card, index) => card === cards[index])) return held.row
  const row: SessionListRow = { kind: 'session_list', key, sessions: sessionEntries(cards) }
  sessionLists.set(cards[0]!, { cards, row })
  return row
}

/**
 * One small update in the project sidebar: a line written to a file, an answer from
 * preferences, a report, a learning, or a reply of the thread that asked nothing.
 */
export interface ThreadUpdate {
  key: string
  text: string
  at: number
  /** On an answer: the question it answered, and what the thread had advised. */
  question?: string
  advice?: string
  /** What it is, in a word; on a file write the file by name. */
  tag: string
  /** The file write itself, which carries its Undo. */
  write?: ProjectFileWrite
  /** The note it came from, by which an answer offers "Other answer" (`changeableAnswers`). */
  noteId?: string
}

/** Every small update the thread's feed leaves out, newest first. */
export function threadUpdates(rows: readonly Row[]): ThreadUpdate[] {
  const { quiet, advice } = projectThreadView(rows)
  const questions = new Map(quiet.flatMap((row) =>
    row.kind === 'event' && row.event.type === 'system_note' && row.event.sessionQuestion !== undefined ? [[row.event.sessionQuestion.requestId, row.event.text] as const] : []))
  return quiet.flatMap((row): ThreadUpdate[] => {
    if (row.kind === 'turn') {
      const at = row.endedAt ?? row.startedAt ?? 0
      const text = replyText(row)
      return [
        ...(text === '' ? [] : [{ key: row.key, tag: 'Update', text, at }]),
        ...(row.fileWrites ?? []).map((write, index) => fileUpdate(`${row.key}#${index}`, write, at)),
      ]
    }
    if (row.kind !== 'event' || row.event.type !== 'system_note') return []
    const event = row.event
    const note = (tag: string, text = event.text): ThreadUpdate => ({ key: row.key, tag, text: text.trim(), at: event.ts, noteId: event.id })
    if (event.projectFileWrite !== undefined) return [fileUpdate(row.key, event.projectFileWrite, event.ts)]
    if (event.sessionAnswer !== undefined) {
      const { requestId } = event.sessionAnswer
      const question = questions.get(requestId)
      const said = advice.get(requestId)
      return [{ ...note('Answer'), ...(question === undefined ? {} : { question }), ...(said === undefined ? {} : { advice: said }) }]
    }
    // Told by its answer.
    if (event.sessionQuestion !== undefined) return []
    if (event.projectReport !== undefined) return [note('Report', event.projectReport.text)]
    return [note(event.threadPending !== undefined ? 'Learning' : 'Update')]
  }).reverse()
}

/** A line written to a thread file: an added or updated line reads as itself, a removal or restore says so beside its file. */
function fileUpdate(key: string, write: ProjectFileWrite, at: number): ThreadUpdate {
  const current = write.action === 'add' || write.action === 'replace' || write.action === 'create'
  const text = (current ? write.line : projectFileWriteDetail(write)) ?? projectFileWriteLabel(write)
  return {
    key, at, write,
    // A notes.md line's task-list checkbox is how the file tracks it, not what it says.
    text: text.trim().replace(/^\[[ xX]\]\s+/, ''),
    tag: current ? write.file : `${write.action === 'remove' ? 'Removed' : 'Restored'}, ${write.file}`,
  }
}

/**
 * The thread's turns that advise on Session questions, by turn key, each with the
 * requestIds it advises on: the quiet turn right after a wake that carried only
 * questions, which wrote nothing. Its prompt asks for a pick and its reason, so the reply
 * is that advice and stands with the question instead of on its own.
 */
function adviceTurns(rows: readonly Row[]): ReadonlyMap<string, readonly string[]> {
  const questions = new Map(rows.flatMap((row) =>
    row.kind === 'event' && row.event.type === 'system_note' && row.event.sessionQuestion !== undefined ? [[row.event.id, row.event.sessionQuestion.requestId] as const] : []))
  // A question the thread answered itself from preferences.md: its reply reports that answer.
  const selfAnswered = new Set(rows.flatMap((row) =>
    row.kind === 'event' && row.event.type === 'system_note' && row.event.sessionAnswer?.by === 'thread' ? [row.event.sessionAnswer.requestId] : []))
  const turns = new Map<string, readonly string[]>()
  let asked: string[] = []
  for (const row of rows) {
    if (stretchKeyOf(row) !== undefined) {
      asked = []
      continue
    }
    if (row.kind === 'turn') {
      if (asked.length > 0 && !asked.some((id) => selfAnswered.has(id)) && quietWakeTurn(row) && (row.fileWrites ?? []).length === 0 && replyText(row) !== '') turns.set(row.key, asked)
      asked = []
      continue
    }
    if (row.kind !== 'event' || row.event.type !== 'user_message') continue
    // Only a wake that carried nothing but questions makes the next reply advice; any other wake before it (a report riding the same chain) ends that.
    const delivered = row.event.source === 'project_thread' && row.event.threadReason === 'question' ? row.event.threadDelivered ?? [] : []
    asked = delivered.length > 0 && delivered.every((id) => questions.has(id)) ? delivered.map((id) => questions.get(id)!) : []
  }
  return turns
}

/**
 * What the thread advised on each Session question it was woken for, by requestId: its
 * reply, as plain text. The question card above the composer shows it, and later its
 * answer in the project sidebar; the turn itself does not draw.
 */
export function threadQuestionAdvice(rows: readonly Row[], turns = adviceTurns(rows)): ReadonlyMap<string, string> {
  const advice = new Map<string, string>()
  for (const row of rows) {
    const requestIds = row.kind === 'turn' ? turns.get(row.key) : undefined
    if (row.kind !== 'turn' || requestIds === undefined) continue
    for (const requestId of requestIds) if (!advice.has(requestId)) advice.set(requestId, replyText(row))
  }
  return advice
}

/** A finished turn's reply as plain words, its messages one paragraph each. */
const replyText = perRow((turn: TurnRow): string => plainDraftText(turn.answer.map((reply) => reply.text).join('\n\n')))

/**
 * A fact read off one row on every delta. Rows are not changed once built, and a rebuilt
 * row that says the same is handed back as the same object (`reuseRows`), so the answer
 * holds for as long as the row lives and a delta only works out the rows it changed.
 */
export function perRow<R extends object, V>(read: (row: R) => V): (row: R) => V {
  const known = new WeakMap<R, V>()
  return (row) => {
    if (known.has(row)) return known.get(row) as V
    const value = read(row)
    known.set(row, value)
    return value
  }
}

/** The wakes that bring a Session's report, result or question; a brief or the seed is the user's business. */
const SESSION_WAKES: ReadonlySet<string> = new Set(['question', 'report', 'result'])

/** A message Manor wrote to start a turn by itself. */
const isWake = ({ source, threadReason }: Extract<ThreadEvent, { type: 'user_message' }>): boolean =>
  source === 'background_wake' || (source === 'project_thread' && threadReason !== undefined && SESSION_WAKES.has(threadReason))

/** A question mark at the end, past any closing emphasis, quote or bracket. */
const ENDS_ON_QUESTION = /\?[\s*_`"'”’)\]]*$/

/**
 * A wake turn that asked nothing and handed nothing over, so the thread does not draw it.
 * A finished reply that ends on a question asks the user in words, so it stands on its own.
 */
const quietWakeTurn = perRow((turn: TurnRow): boolean =>
  turn.asks.length === 0 &&
  (turn.live !== undefined || !ENDS_ON_QUESTION.test(turn.answer.at(-1)?.text ?? '')) &&
  turn.drafts.length === 0 &&
  !deliveredFiles(turn) &&
  (turn.connects ?? []).length === 0 &&
  (turn.designs ?? []).length === 0 &&
  (turn.note === undefined || turn.note.kind === 'info'))

/** A Session card the user acts on: a proposal to accept, a result to confirm, changes without one, a commit that did not land. */
export const threadCardWaits = perRow((row: WorkHandoffRow): boolean =>
  row.replacedBy === undefined && closedWorkHandoff(row) === null &&
  (workProposalOpen(row) || (workCardLine(row) === null &&
    (row.report?.decision === 'open' || row.unpublished !== undefined || workCardStatus(row)?.tone === 'warn'))))

/** The user's own bubble in a project thread, or the brief they handed it, as opposed to anything the house wrote. */
const isOwnBeat = (row: Row): boolean =>
  row.kind === 'pending' ||
  (row.kind === 'event' && row.event.type === 'user_message' &&
    (row.event.source === undefined || (row.event.source === 'project_thread' && row.event.threadReason === 'brief')))

/**
 * The message a new stretch starts at: one of the user's, or in a turn the user steered, their last
 * steer, so every message the user sends starts the next stretch.
 */
const stretchKeyOf = perRow((row: Row): string | undefined => {
  if (isOwnBeat(row)) return row.key
  if (row.kind !== 'turn') return undefined
  let key: string | undefined
  for (const item of row.timeline) if (item.kind === 'user' && isOwnBeat(item.row)) key = item.key
  return key
})

/**
 * Where a project thread draws the row a jump is after: itself, the list row of its
 * Session, or for a small update the feed leaves out, the nearest row drawn before it, so
 * the jump lands on the moment it belongs to. -1 when `rows` do not hold it.
 */
export function feedPlaceOf(feed: readonly Row[], rows: readonly Row[], holds: (row: Row) => boolean): number {
  const own = feed.findIndex(holds)
  const at = own === -1 ? rows.findIndex(holds) : -1
  if (at === -1) return own
  // A card that waits stands in its stack also when the Session it started is listed below.
  const stacked = feed.findIndex((row) => row.kind === 'card_stack' && row.cards.some(holds))
  if (stacked !== -1) return stacked
  const places = new Map(feed.flatMap((row, index) => [
    [row.key, index] as const,
    ...(row.kind === 'session_list' ? row.sessions.flatMap(({ cardKeys }) => cardKeys.map((key) => [key, index] as const)) : []),
  ]))
  const drawn = [...rows.slice(0, at + 1).reverse(), ...rows.slice(at + 1)].find((row) => places.has(row.key))
  return drawn === undefined ? -1 : places.get(drawn.key)!
}

/** Whether a jump to this card lands on a Session the closed list folds away, so the list has to open. */
export const foldsCard = (row: SessionListRow, cardKey: string): boolean => {
  const at = row.sessions.findIndex(({ cardKeys }) => cardKeys.includes(cardKey))
  return at >= foldedSessions(row.sessions).shown.length
}

/**
 * How a project thread row sits against the row above it, beyond the feed's own gap.
 * `beat` opens 16px more room above the user's own message, so it reads as a new beat, and
 * under a reply, where its copy and reply actions hang on hover and need clear room before
 * the next card or message.
 */
export function threadSpacing(row: Row, previous: Row | undefined): 'beat' | undefined {
  if (previous === undefined) return undefined
  if (isOwnBeat(row)) return isOwnBeat(previous) ? undefined : 'beat'
  // A reply after a reply already has its own header slot to hold the actions.
  return previous.kind === 'turn' && row.kind !== 'turn' ? 'beat' : undefined
}

/**
 * The Session a waiting card came from. It stands above the card as "From" and the Session's
 * chip, the way a forwarded message reads "Sent to" (2026-12-21); a decided card drops it.
 */
export function proposedFromSession(row: WorkHandoffRow): SessionLink | undefined {
  if (row.fromSession === undefined || row.acceptedAt !== null || row.status !== 'Working' || row.replacedBy !== undefined) return undefined
  return { sessionChatId: row.fromSession.chatId, title: row.fromSession.title }
}

/** What a follow-up card says about its Session, before and after it went there. */
export function followUpLine(followUp: NonNullable<WorkHandoffRow['followUp']>): string {
  return followUp.sent ? `Sent to Session “${followUp.title}”` : `Follow-up for Session “${followUp.title}”`
}

/** The one line a forwarded brief's card reads in its DM. */
export function forwardedLine(row: Pick<WorkHandoffRow, 'projectName' | 'forwarded' | 'status' | 'session'>): string {
  const phase = row.forwarded?.phase
  const report = row.forwarded?.nothingToCommit === true
  if (phase === 'confirmed') return `${report ? 'Closed' : 'Confirmed'} in project thread ${row.projectName}`
  if (row.status === 'Settled' || row.status === 'Archived') return `Settled in project thread ${row.projectName}`
  if (phase === 'ready') return report ? `Ready in project thread ${row.projectName}` : `Ready, confirm in project thread ${row.projectName}`
  // The overview's own fold decides: a question or a result to confirm is the user's move,
  // a Session gone quiet without a result reads Done (2026-11-24).
  if (phase === 'working') {
    const group = sessionGroup(row.session)
    return `${group === 'waiting' ? 'Needs you in' : group === 'background' ? 'Waiting in' : group === 'settled' ? 'Done in' : 'Running via'} project thread ${row.projectName}`
  }
  return `To project thread ${row.projectName}`
}

/**
 * The line under a Work card's title, one wording for the proposal card on web and phone.
 * In Single no persona runs, so it names only the model; the author's name belongs to
 * Multiple, where the lead is named and the starter only when someone else starts.
 */
export const workByline = (
  input: { single: true; model: string } | { single: false; lead: string; starter?: string | undefined },
): string => {
  if (input.single) return input.model
  return input.starter === undefined || input.starter === input.lead
    ? `led by ${input.lead}`
    : `led by ${input.lead}, ${input.starter} starts`
}

/**
 * What a Session's kickoff card, or the brief a project thread was handed, says: the task
 * alone. Manor's own wording for the model is stored apart from it (`instruction`), and
 * rows from before that are split by the same rule, so no card strips anything itself.
 */
export const messageBrief = (event: UserEvent): string => splitUserMessage(event).visible

/**
 * The branch a worktree Session's linked folders are on, which is where its Confirm
 * merges. The server names it only when every linked folder agrees; otherwise the
 * button offers no merge rather than guess.
 */
function goalMergeTarget(status: Extract<ServerMessage, { type: 'checkout_status' }> | undefined): string | undefined {
  return status?.mode === 'worktree' ? status.homeBranch : undefined
}

/**
 * Coalesces an assignment's notes in the DM into one live card, the only element an
 * assignment leaves there. The card sits at the newest of its proposal, result and
 * reopened notes, so a delivery lands where the user is reading; the earlier notes and the
 * settled ones only update it. In the Session itself, the note where the lead marked it
 * ready is left out too: Confirm lives in the bar above the composer and in the diff.
 */
export function projectWorkHandoffs(
  rows: readonly Row[],
  handoffs: readonly WorkHandoff[],
  chats: readonly Chat[],
  projects: readonly Project[],
  bots: readonly BotConfig[],
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>> = {},
  live: (chatId: string) => SessionLive = () => QUIET_SESSION,
  /** The chat these rows belong to; without it Confirm's request keeps its text. */
  chatId?: string,
): Row[] {
  const byId = byIdOf(handoffs)
  const anchor = new Map<string, SystemEvent>()
  for (const row of rows) {
    if (row.kind === 'event' && row.event.type === 'system_note' && row.event.workHandoffId !== undefined && isCardNote(row.event)) {
      anchor.set(row.event.workHandoffId, row.event)
    }
  }
  let changed = false
  const projected: Row[] = []
  for (const row of rows) {
    if (row.kind !== 'event' || row.event.type !== 'system_note' || (row.event.workHandoffId === undefined && row.event.workGoalHandoffId === undefined)) {
      projected.push(row)
      continue
    }
    changed = true
    const handoff = row.event.workHandoffId === undefined ? undefined : byId.get(row.event.workHandoffId)
    if (handoff === undefined) continue
    // `/goal` sets a Session's goal in that Session: no brief to accept, so the line stands as it is.
    if (isCommandGoal(handoff) && row.event.workHandoffPhase === 'created') {
      projected.push(row)
      continue
    }
    if (anchor.get(handoff.id) !== row.event) continue
    projected.push(cachedWorkHandoffRow(handoff, row.event, chats, projects, bots, handoffs, checkoutStatus, live))
  }
  const shown = changed ? projected : rows as Row[]
  return chatId === undefined ? shown : withConfirmCards(shown, handoffs.filter((handoff) => handoff.workChatId === chatId))
}

/** Lists from the workspace keep their identity until they change, so their id index is built once per list. */
const idIndexes = new WeakMap<readonly { id: string }[], ReadonlyMap<string, unknown>>()
function byIdOf<T extends { id: string }>(list: readonly T[]): ReadonlyMap<string, T> {
  const held = idIndexes.get(list) as ReadonlyMap<string, T> | undefined
  if (held !== undefined) return held
  const index = new Map(list.map((item) => [item.id, item]))
  idIndexes.set(list, index)
  return index
}

/**
 * A card row is rebuilt only when something it reads changed. The transcript asks for
 * every card of the thread on each streamed delta and each durable event, and a long
 * project thread holds hundreds of cards that read the same lists every time.
 */
const cardRows = new WeakMap<WorkHandoff, {
  note: SystemEvent
  chats: readonly Chat[]
  projects: readonly Project[]
  bots: readonly BotConfig[]
  handoffs: readonly WorkHandoff[]
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>>
  live: SessionLive
  row: WorkHandoffRow
}>()

function cachedWorkHandoffRow(
  handoff: WorkHandoff,
  note: SystemEvent,
  chats: readonly Chat[],
  projects: readonly Project[],
  bots: readonly BotConfig[],
  handoffs: readonly WorkHandoff[],
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>>,
  live: (chatId: string) => SessionLive,
): WorkHandoffRow {
  const byId = byIdOf(handoffs)
  // The one Session whose live state the row reads: its own, or for a forwarded brief the one its thread started.
  const sessionChatId = handoff.forwardedAt === undefined || handoff.threadHandoffId === undefined
    ? listedChatId(handoff)
    : byId.get(handoff.threadHandoffId)?.workChatId ?? null
  const now = sessionChatId === null ? QUIET_SESSION : live(sessionChatId)
  const held = cardRows.get(handoff)
  if (held !== undefined && held.note === note && held.chats === chats && held.projects === projects && held.bots === bots &&
    held.handoffs === handoffs && held.checkoutStatus === checkoutStatus &&
    held.live.running === now.running && held.live.background === now.background && held.live.asking === now.asking) return held.row
  const row = workHandoffRow(handoff, note, chats, projects, bots, byId, checkoutStatus, live)
  cardRows.set(handoff, { note, chats, projects, bots, handoffs, checkoutStatus, live: { ...now }, row })
  return row
}

/** Confirm's commit request reads as its steps, following the turn that answers it. */
function withConfirmCards(rows: Row[], handoffs: readonly WorkHandoff[]): Row[] {
  let newest = -1
  let requests: (ReturnType<typeof confirmRequestOf> | undefined)[] | undefined
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    if (row.kind !== 'event' || row.event.type !== 'user_message') continue
    const request = confirmRequestOf(row.event)
    if (request === undefined) continue
    requests ??= new Array(rows.length)
    requests[index] = request
    newest = index
  }
  if (requests === undefined) return rows
  return rows.map((row, index) => {
    if (row.kind !== 'event' || row.event.type !== 'user_message') return row
    const request = requests[index]
    if (request === undefined) return row
    // The turn that answers it comes before anything else the user sends.
    let next: Row | undefined
    for (let cursor = index + 1; cursor < rows.length; cursor += 1) {
      const candidate = rows[cursor]!
      if (candidate.kind === 'turn' || candidate.kind === 'pending'
        || (candidate.kind === 'event' && candidate.event.type === 'user_message')) {
        next = candidate
        break
      }
    }
    const turn = next?.kind === 'turn' ? next : undefined
    const completion = completionFor(handoffs, row.event.id)
    // Manor commits its own request: no turn answers it, and Git's record says how far it got.
    const progress: ConfirmProgress = request.manor === true ? completion === undefined ? 'ended' : 'running'
      : turn === undefined ? 'pending'
        : turn.live?.state === 'running' ? isCompacting(turn) ? 'compacting' : 'running'
          : turn.note?.kind === 'error' || turn.note?.kind === 'aborted' ? 'failed' : 'ended'
    return {
      ...row,
      confirmTasks: confirmTasks(request, progress, completion),
      confirmTitle: confirmTitle(request, confirmWork(handoffs, row.event.id, index === newest)),
    }
  })
}

/**
 * The card a Session's result reads as in that Session's own bar above the composer:
 * the same row its briefing chat carries, while the result waits on the user. Gone while the
 * Session works again, since a bar saying Ready then is a lie (2026-10-14).
 */
export function sessionReadyRow(
  chat: Chat,
  handoffs: readonly WorkHandoff[],
  chats: readonly Chat[],
  projects: readonly Project[],
  bots: readonly BotConfig[],
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>> = {},
  live: (chatId: string) => SessionLive = () => QUIET_SESSION,
): WorkHandoffRow | undefined {
  const handoff = handoffs.find((candidate) => candidate.workChatId === chat.id)
  if (handoff?.goalReport === undefined) return undefined
  const row = workHandoffRow(handoff, undefined, chats, projects, bots, byIdOf(handoffs), checkoutStatus, live)
  return workResultWaits(row) ? row : undefined
}

function workHandoffRow(
  handoff: WorkHandoff,
  note: SystemEvent | undefined,
  chats: readonly Chat[],
  projects: readonly Project[],
  bots: readonly BotConfig[],
  byId: ReadonlyMap<string, WorkHandoff>,
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>>,
  live: (chatId: string) => SessionLive,
): WorkHandoffRow {
  const project = byIdOf(projects).get(handoff.projectId)
  const chatById = byIdOf(chats)
  // A hidden project's archived thread is not somewhere to open or to hand a brief to.
  const threadChat = project?.threadChatId == null ? undefined : chatById.get(project.threadChatId)
  const liveThreadId = threadChat !== undefined && threadChat.archivedAt === null ? project?.threadChatId : undefined
  // A forwarded brief has no session of its own: it reads the one its thread started.
  const linked = handoff.forwardedAt === undefined || handoff.threadHandoffId === undefined ? undefined : byId.get(handoff.threadHandoffId)
  if (handoff.forwardedAt !== undefined) {
    const own = workHandoffRow(
      { ...handoff, forwardedAt: undefined, workChatId: linked?.workChatId ?? null, acceptedAt: linked?.acceptedAt ?? null, ...(linked?.state === undefined ? {} : { state: linked.state }) },
      note, chats, projects, bots, byId, checkoutStatus, live,
    )
    const { report: _report, ...rest } = own
    return {
      ...rest,
      // Accepted in the DM already, so the card never offers Accept again.
      acceptedAt: handoff.acceptedAt,
      forwarded: {
        threadChatId: liveThreadId ?? null,
        // Ready only while the linked Session waits, as on its own card.
        phase: linked?.goalConfirmedAt !== undefined ? 'confirmed'
          : linked?.goalReport !== undefined && own.session !== 'working' && own.session !== 'waiting' && own.session !== 'background' ? 'ready'
            : linked?.acceptedAt != null ? 'working' : 'starting',
        ...(linked?.goalCompletion?.operation === 'none' ? { nothingToCommit: true } : {}),
      },
    }
  }
  const target = handoff.workChatId === null ? undefined : chatById.get(handoff.workChatId)
  const lead = bots.find((bot) => bot.id === handoff.leadBotId)
  const supporting = handoff.supportingBotIds.map((botId, index) => {
    const bot = bots.find((candidate) => candidate.id === botId)
    return { id: botId, name: bot?.name ?? handoff.supportingBotNames[index] ?? botId }
  })
  const status =
    // A sent follow-up was accepted into another Session and has no target of its own.
    handoff.state === 'deleted' || (target === undefined && handoff.followUp?.sentAt === undefined && (handoff.workChatId !== null || handoff.acceptedAt !== null))
      ? 'Deleted'
      : target !== undefined && target.archivedAt !== null
        ? 'Archived'
        : handoff.state === 'settled' || (target !== undefined && target.settledAt !== null)
          ? 'Settled'
          : 'Working'
  const report = workReport(handoff, target, checkoutStatus, lead?.name ?? handoff.leadBotName, bots)
  const replacement = status === 'Deleted' ? undefined : currentRevision(handoff, byId)
  const changedAfterReady = note?.workHandoffPhase === 'reopened' && note.workChangedAfterReady === true &&
    status === 'Working' && report === undefined
  const session = sessionStatus(handoff, target, target === undefined ? QUIET_SESSION : live(target.id))
  // A question has its own card; the sentence stands only while nothing else does.
  const unpublished = session === 'waiting' && target !== undefined && !live(target.id).asking ? handoff.goalUnpublished : undefined
  return {
    kind: 'work_handoff',
    key: `work:${handoff.id}`,
    handoffId: handoff.id,
    projectId: handoff.projectId,
    workChatId: handoff.workChatId,
    title: target?.title ?? handoff.title,
    ...(handoff.task === undefined ? {} : { task: handoff.task }),
    ...(handoff.summary === undefined ? {} : { summary: handoff.summary }),
    projectName: project?.name ?? handoff.projectName,
    projectIcon: project?.icon ?? DEFAULT_PROJECT_ICON,
    ...(project?.repoIconSrc === undefined ? {} : { projectIconSrc: project.repoIconSrc }),
    ...projectLettersField(project),
    projectColor: project?.color ?? DEFAULT_PROJECT_COLOR,
    leadBotId: handoff.leadBotId,
    leadBotName: lead?.name ?? handoff.leadBotName,
    firstExecutorName: handoff.firstExecutor === undefined
      ? lead?.name ?? handoff.leadBotName
      : bots.find((bot) => bot.id === handoff.firstExecutor?.botId)?.name ?? handoff.firstExecutor.botName,
    supportingBotIds: supporting.map((bot) => bot.id),
    supportingBotNames: supporting.map((bot) => bot.name),
    ...(handoff.authorBotId === SINGLE_CHAT_VOICE.id ? { threadAuthored: true as const }
      : liveThreadId !== undefined ? { threadBound: true as const } : {}),
    ...(handoff.proposedRuntime === undefined ? {} : { proposedRuntime: handoff.proposedRuntime }),
    ...(handoff.attachments === undefined || handoff.attachments.length === 0 ? {} : {
      attachments: handoff.attachments.map((attachment) => attachment.name),
      ...(handoff.attachments.every((attachment) => attachment.kind === 'image') ? { attachmentsAllImages: true as const } : {}),
    }),
    status,
    session,
    result: handoff.result,
    ...((handoff.revision ?? 1) > 1 ? { revision: handoff.revision } : {}),
    ...(replacement === undefined ? {} : { replacedBy: { key: `work:${replacement.id}`, revision: replacement.revision ?? 1 } }),
    acceptedAt: handoff.acceptedAt,
    ...(report === undefined ? {} : { report }),
    ...(unpublished !== undefined ? { unpublished } : changedAfterReady ? { changedAfterReady: true as const } : {}),
    ...(target === undefined ? {} : { mode: target.mode ?? 'house' }),
    ...(target?.singleDriver === undefined ? {} : { singleDriver: target.singleDriver }),
    ...(target?.singleOverride?.model === undefined ? {} : { singleModel: target.singleOverride.model }),
    worktreeAvailable: ((checkoutStatus[target?.id ?? handoff.projectId] ?? checkoutStatus[handoff.projectId])?.gitRoots.some((root) => project?.repoPaths.includes(root)) ?? false),
    worktreeBranch: target?.checkout.mode === 'worktree' ? target.checkout.branch : null,
    sharedCheckoutBranch: handoff.acceptedAt !== null && target?.checkout.mode !== 'worktree'
      ? (handoff.startBranches?.[0]?.branch ?? null)
      : null,
    ...(handoff.followUp === undefined ? {} : { followUp: {
      sessionChatId: handoff.followUp.sessionChatId,
      title: chatById.get(handoff.followUp.sessionChatId)?.title ?? handoff.followUp.title,
      sent: handoff.followUp.sentAt !== undefined,
    } }),
    ...(handoff.fromSession === undefined ? {} : { fromSession: {
      chatId: handoff.fromSession.chatId,
      title: chatById.get(handoff.fromSession.chatId)?.title ?? handoff.fromSession.title,
    } }),
    ...listedSession(handoff, chatById, byId, live),
  }
}

/** What a project thread lists for a card, with its dot; nothing for one that waits, was replaced or was deleted. */
function listedSession(
  handoff: WorkHandoff,
  chatById: ReadonlyMap<string, Chat>,
  byId: ReadonlyMap<string, WorkHandoff>,
  live: (chatId: string) => SessionLive,
): Pick<WorkHandoffRow, 'listed'> {
  if (isRejectedProposal(handoff)) {
    return { listed: { chatId: null, title: handoff.title, mark: 'rejected', at: handoff.resultAt ?? handoff.createdAt } }
  }
  const chatId = listedChatId(handoff)
  const chat = chatId === null ? undefined : chatById.get(chatId)
  const own = handoff.workChatId === chatId ? handoff : [...byId.values()].find((candidate) => candidate.workChatId === chatId)
  if (chat === undefined || own === undefined || own.state === 'deleted' || own.acceptedAt === null) return {}
  const runtime = sessionRuntime(chat.singleOverride)
  return { listed: {
    chatId: chat.id, title: chat.title, mark: sessionMark(own, chat, live(chat.id)), at: chat.lastMessageAt,
    ...(runtime === undefined ? {} : { runtime }),
  } }
}

/**
 * A proposal the user rejected, told from one a newer version replaced: both are settled
 * without a Session. Read off the handoff itself, because the newer version leaves the
 * directory while it starts, and its card then has no `replacedBy` either.
 */
const isRejectedProposal = (handoff: WorkHandoff): boolean =>
  handoff.state === 'settled' && handoff.acceptedAt === null && handoff.workChatId === null && handoff.supersededById === undefined

/** The Session a card is about in its thread: its own, or the one its follow-up was sent to. */
const listedChatId = (handoff: WorkHandoff): string | null =>
  handoff.followUp?.sentAt === undefined ? handoff.workChatId : handoff.followUp.sessionChatId

/**
 * The newest revision that replaced this proposal, following v1 to v2 to v3, so an old
 * card always points at the one that still counts. Undefined when nothing replaced it
 * or the replacement is not in the directory.
 */
function currentRevision(handoff: WorkHandoff, byId: ReadonlyMap<string, WorkHandoff>): WorkHandoff | undefined {
  let current: WorkHandoff | undefined
  const seen = new Set([handoff.id])
  for (let next = handoff.supersededById; next !== undefined && !seen.has(next); next = current?.supersededById) {
    const found = byId.get(next)
    if (found === undefined) break
    seen.add(next)
    current = found
  }
  return current
}

/** The notes that place an assignment's card: its proposal, each result, each reopening. Settled notes only update it. */
function isCardNote(event: SystemEvent): boolean {
  if (event.type !== 'system_note' || event.workHandoffId === undefined) return false
  const phase = event.workHandoffPhase
  return phase === 'created' || phase === 'reopened' || (phase === undefined && event.workHandoffVersion !== undefined)
}

/** The result the user decides on, while the Session holds one. Feedback clears it until the next report. */
function workReport(
  handoff: WorkHandoff,
  target: Chat | undefined,
  checkoutStatus: Readonly<Record<string, Extract<ServerMessage, { type: 'checkout_status' }>>>,
  leadBotName: string,
  bots: readonly BotConfig[],
): WorkResult | undefined {
  const report = handoff.goalReport
  if (report === undefined) return undefined
  const open = handoff.state === 'active' && target !== undefined && target.settledAt === null && target.archivedAt === null
  const decision: WorkResult['decision'] = handoff.goalConfirmedAt !== undefined ? 'accepted' : open ? 'open' : 'closed'
  const worktree = target?.checkout.mode === 'worktree'
  const mergeInto = worktree ? goalMergeTarget(checkoutStatus[target.id]) : undefined
  const completion = decision === 'accepted' ? handoff.goalCompletion : undefined
  const files = handoff.goalCompletion?.repos.reduce((count, repo) => count + repo.files.length, 0) ?? handoff.goalChangedFiles?.length ?? 0
  // A Multiple result that changed code could only be marked ready after Argus passed it.
  // Single has no reviewer persona to name; its review ran as a subagent.
  const reviewed = target?.mode !== 'single' && handoff.goalChangedFiles?.some((file) => !isProseFile(file)) === true
  return {
    handoffId: handoff.id,
    workChatId: handoff.workChatId,
    version: handoff.version,
    result: report.result,
    ...(report.limitations === undefined ? {} : { limitations: report.limitations }),
    ...(report.points === undefined || report.points.length === 0 ? {} : { points: report.points }),
    ...(report.choices === undefined || report.choices.length === 0 ? {} : { choices: report.choices }),
    ...(decision !== 'open' || handoff.intoThread?.hold === undefined ? {} : { hold: handoff.intoThread.hold }),
    leadBotName,
    files,
    ...(reviewed ? { reviewer: bots.find((bot) => bot.id === CODE_REVIEWER_ID)?.name ?? 'Argus' } : {}),
    operation: handoff.goalCompletion?.operation === 'none' ? 'none' : 'commit',
    ...(mergeInto === undefined ? {} : { mergeInto }),
    worktree,
    decision,
    // Only linked ones: the server signs each stored screenshot on its way to a client.
    evidence: (report.evidence ?? []).flatMap((item) => item.src === undefined ? [] : [{
      name: item.name, src: item.src,
      ...(item.width === undefined ? {} : { width: item.width }),
      ...(item.height === undefined ? {} : { height: item.height }),
    }]),
    ...(completion === undefined ? {} : {
      completion: {
        status: completion.status,
        operation: completion.operation,
        ...(completion.repos[0]?.mergeInto === undefined ? {} : { mergeInto: completion.repos[0].mergeInto }),
        ...(completion.message === undefined ? {} : { message: completion.message }),
        ...(completion.retryRefused === undefined ? {} : { retryRefused: completion.retryRefused }),
        ...(completion.merge === undefined ? {} : { merge: mergeView(completion.merge) }),
      },
    }),
  }
}

/** What a card shows of Manor's merge; the approvals and verified tips stay server-side. */
export type WorkMergeView = Pick<WorkMerge, 'stage' | 'after' | 'ahead' | 'fix'> & { trouble?: NonNullable<WorkMerge['trouble']>['kind'] }

const FIXING: Record<NonNullable<WorkMergeView['trouble']>, string> = {
  conflict: 'Resolving a conflict…',
  hook: 'Fixing a failing hook…',
  rebase: 'Fixing the rebase…',
}

const mergeView = ({ stage, after, ahead, fix, trouble }: WorkMerge): WorkMergeView => ({
  stage,
  ...(after === undefined ? {} : { after }),
  ...(ahead === undefined ? {} : { ahead }),
  ...(fix === undefined ? {} : { fix }),
  ...(trouble === undefined ? {} : { trouble: trouble.kind }),
})

/**
 * Said when the connection drops before Manor answers Accept or Request changes. The
 * outcome is unknown, not failed: the card shows it once Manor is back, and a repeat
 * against the same version is refused if the first one landed.
 */
export const WORK_RESULT_CONNECTION_LOST = 'The connection dropped before Manor answered. This card shows the outcome once Manor is back.'

/** One state word on a card or a bar row, with the tone it is drawn in. */
export interface WorkStatus {
  /** `waiting` is a question on the user; `warn` is a commit that did not land, said in the card's body. */
  tone: 'busy' | 'ready' | 'ok' | 'warn' | 'waiting' | 'dim'
  text: string
}

/**
 * What Confirm does, said in its tooltip before the click. Undefined when the Session
 * changed no files, since then Confirm only records the decision.
 */
export function workConfirmTitle(result: WorkResult): string | undefined {
  if (result.operation === 'none') return undefined
  const reviewed = result.reviewer === undefined ? '' : 'reviewed '
  const files = result.files === 1 ? `the ${reviewed}file` : `the ${result.files} ${reviewed}files`
  return result.mergeInto === undefined
    ? `Commits ${files}.`
    : `Commits ${files} and merges ${result.files === 1 ? 'it' : 'them'} into ${mergeTargetName(result.mergeInto)}.`
}

/**
 * The two actions on a result, on its card and in every bar (2026-10-14). They follow
 * from what will land: a result with nothing to commit is closed or followed up, one
 * with files is confirmed (which commits them) or sent back with Request changes. Close
 * and Follow up are Confirm and Request changes underneath.
 */
export function workResultActionLabels(result: Pick<WorkResult, 'operation'>) {
  return result.operation === 'none'
    ? { secondary: 'Follow up', primary: 'Close', pending: 'Closing…' } as const
    : { secondary: 'Request changes', primary: 'Confirm', pending: 'Confirming…' } as const
}

/**
 * The result card's lines (2026-11-07): the lead's points, or for a report written
 * before them, the sentences of its result, so an older card reads in the same style.
 * Never more than `MAX_GOAL_POINTS`; the whole report stays in the Session.
 */
export function workResultLines(result: Pick<WorkResult, 'result' | 'points'>): string[] {
  if (result.points !== undefined && result.points.length > 0) return result.points.slice(0, MAX_GOAL_POINTS)
  const lines: string[] = []
  let rest = result.result.replace(/\s+/g, ' ').trim()
  while (rest !== '' && lines.length < MAX_GOAL_POINTS) {
    const sentence = firstSentence(rest)
    lines.push(sentence.trim())
    rest = rest.slice(sentence.length).trim()
  }
  return lines
}

/** "2 files" on the footer of a result that lands files, until it closes; the Mac's opens the diff. */
export function workResultFiles(result: Pick<WorkResult, 'operation' | 'files' | 'decision'>): string | undefined {
  if (result.operation === 'none' || result.files === 0 || result.decision === 'closed') return undefined
  return `${result.files} ${result.files === 1 ? 'file' : 'files'}`
}

/** The open choices the card shows as buttons, and how many more the report holds. */
export function workResultChoiceList(result: Pick<WorkResult, 'choices'>): { choices: readonly GoalChoice[]; more: number } {
  const choices = result.choices ?? []
  return { choices: choices.slice(0, GOAL_CHOICES_SHOWN), more: Math.max(0, choices.length - GOAL_CHOICES_SHOWN) }
}

/**
 * A choice's option, picked on the card, written into the Follow up text as one line,
 * "Title: option". A second pick for the same choice replaces only the line an earlier
 * pick wrote; everything else the user wrote stays.
 */
export function pickWorkChoice(text: string, choice: Pick<GoalChoice, 'title' | 'options'>, option: string): string {
  const picks = new Set(choice.options.map((each) => workChoiceLine(choice.title, each)))
  const lines = text.split('\n').filter((line) => !picks.has(line))
  while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop()
  return [...lines, workChoiceLine(choice.title, option)].join('\n')
}

const workChoiceLine = (title: string, option: string): string => `${title}: ${option}`

/** Whether the Follow up text already carries this option for its choice. */
export const workChoicePicked = (text: string, title: string, option: string): boolean =>
  text.split('\n').includes(workChoiceLine(title, option))

/**
 * Whether the Follow up text asks the Session for a change: any line beyond a pick of a
 * choice's `noChange` option. After a pick the card opens Follow up only when it does,
 * so a no-change pick leaves Confirm in place. A line another choice also writes as a
 * change counts as a change.
 */
export function workChangesAsked(text: string, choices: readonly Pick<GoalChoice, 'title' | 'options' | 'noChange'>[] = []): boolean {
  const changes = new Set(choices.flatMap((choice) => choice.options.filter((option) => option !== choice.noChange).map((option) => workChoiceLine(choice.title, option))))
  const kept = new Set(choices.flatMap((choice) => choice.noChange === undefined ? [] : [workChoiceLine(choice.title, choice.noChange)]).filter((line) => !changes.has(line)))
  return text.split('\n').some((line) => line.trim() !== '' && !kept.has(line))
}

/**
 * Why Confirm (or Close) waits on the card's choices, said in its tooltip, or undefined
 * when it may go (2026-11-20). It waits until every choice the card shows has a pick, and
 * after that while the Follow up text asks a change, which goes with Request changes
 * instead. A result without choices never waits here. Every Confirm surface reads this,
 * with the same Follow up text, so the card, the bar and the phone agree.
 */
export function workConfirmWait(text: string, result: Pick<WorkResult, 'choices'>): string | undefined {
  const { choices } = workResultChoiceList(result)
  if (choices.length === 0) return undefined
  if (!choices.every((choice) => choice.options.some((option) => workChoicePicked(text, choice.title, option)))) return 'Pick an answer first'
  return workChangesAsked(text, result.choices) ? 'Your answer asks for a change, so send it instead' : undefined
}

/**
 * A result that waits on the user right now: open, and its Session finished. A Session the user
 * sent a new instruction keeps its result open, but reads Working, or Waiting while it
 * asks the user something, until it ends.
 */
export const workResultWaits = (row: Pick<WorkHandoffRow, 'report' | 'session'>): boolean =>
  row.report?.decision === 'open' && row.session === 'ready'

/** What happened after Confirm, in one short status. Success shows only once Git shows it. */
export function workResultStatus(result: WorkResult): WorkStatus | null {
  if (result.decision !== 'accepted') return null
  // Close on a result with nothing to commit ends there (2026-10-14).
  if (result.operation === 'none') return { tone: 'ok', text: 'Closed' }
  const completion = result.completion
  if (completion === undefined || completion.operation === 'none') return { tone: 'ok', text: 'Confirmed' }
  const merge = completion.operation === 'merge'
  if (completion.status === 'complete') {
    return { tone: 'ok', text: merge && completion.mergeInto !== undefined ? `Merged into ${mergeTargetName(completion.mergeInto)}` : 'Committed' }
  }
  // Git does not show it landing and the commit turn is over; the reason is `workBlockedReason`.
  if (completion.status === 'blocked') return { tone: 'warn', text: merge ? 'Merge blocked' : 'Commit blocked' }
  switch (completion.merge?.stage) {
    // Busy, not dim: a dim status reads as a finished card and folds to one line.
    case 'queued': {
      const after = completion.merge.after
      if (after === undefined) return { tone: 'busy', text: 'Merging next' }
      return { tone: 'busy', text: `${(completion.merge.ahead ?? 1) > 1 ? 'Waiting to merge' : 'Merging next'}, after ${after}` }
    }
    case 'fixing':
      return { tone: 'busy', text: FIXING[completion.merge.trouble ?? 'rebase'] }
    case 'approve':
      return { tone: 'warn', text: 'Conflict fix awaits you' }
  }
  return { tone: 'busy', text: merge ? 'Merging…' : 'Committing…' }
}

/** The conflict fix a confirmed card holds for the user's approval, or undefined when it holds none. */
export function workMergeFix(result: WorkResult) {
  const merge = result.completion?.merge
  return result.decision === 'accepted' && merge?.stage === 'approve' ? merge.fix : undefined
}

/** A fix's diff as lines the card colours: what the fix added, removed, or the headers around them. */
export function mergeFixLines(diff: string): { text: string; kind: 'add' | 'remove' | 'meta' | 'context' }[] {
  return diff.split('\n').map((text) => ({
    text,
    kind: /^(?:diff |index |--- |\+\+\+ |@@)/.test(text) ? 'meta' : text.startsWith('+') ? 'add' : text.startsWith('-') ? 'remove' : 'context',
  }))
}

/**
 * A result screenshot's thumbnail width for its height: its own shape, held between
 * portrait and wide so a phone shot is no sliver and a wide one no ribbon.
 */
export const evidenceThumbnailRatio = (item: WorkResult['evidence'][number]): number =>
  item.width === undefined || item.height === undefined ? 16 / 10 : Math.min(16 / 9, Math.max(3 / 4, item.width / item.height))

/**
 * How many result screenshots a row `available` px wide shows in full, given each
 * thumbnail's width, the gap between them and the width of the "+N" tile that stands
 * for the rest. All of them when they fit, otherwise as many as fit beside the tile,
 * never fewer than one.
 */
export function evidenceVisibleCount(widths: readonly number[], available: number, gap: number, tile: number): number {
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1)
  if (total <= available) return widths.length
  let used = tile
  let count = 0
  for (const width of widths) {
    if (used + gap + width > available) break
    used += gap + width
    count += 1
  }
  return Math.max(1, count)
}

/**
 * The one line under Merge blocked or Commit blocked: why, as Git read it, or the
 * plain fact when an older server sent no reason. Undefined for anything else.
 */
export function workBlockedReason(result: WorkResult): string | undefined {
  const completion = result.completion
  if (result.decision !== 'accepted' || completion?.status !== 'blocked') return undefined
  // Servers before 2026-10-11 wrote the instruction itself here; the card has its own Open Session.
  const message = completion.message?.replace(/\s*Open the Session to continue\.$/, '')
  if (message !== undefined && message.length > 0) return message
  return completion.operation === 'merge' ? "The merge didn't land." : "The commit didn't land."
}

/**
 * The status an assignment's card names in its header, one at a time. Working, Waiting
 * or Done come from the Session's shared status, then Ready, then the commit after
 * Confirm, then how the Session ended. A commit that did not land is `warn`: Merge blocked
 * or Commit blocked in the header, its reason in the body, Working again once a turn runs
 * on it. Null while a proposal waits for the user, since its actions already say that.
 */
export function workCardStatus(row: WorkHandoffRow): WorkStatus | null {
  if (row.status === 'Archived' || row.status === 'Deleted') return { tone: 'dim', text: row.status }
  const result = row.report
  if (result?.decision === 'accepted') {
    const status = workResultStatus(result)
    // A closed Session runs no commit any more, so a pending one claims nothing.
    if (status?.tone === 'busy' && row.status === 'Settled') return { tone: 'dim', text: 'Settled' }
    // The user asked the Session to retry a blocked merge: it is working on it now.
    return status?.tone === 'warn' && row.session === 'working' ? SESSION_CARD_STATUS.working ?? status : status
  }
  if (result?.decision === 'open') return row.session === 'ready' ? READY : SESSION_CARD_STATUS[row.session] ?? READY
  if (row.status === 'Settled') return { tone: 'ok', text: 'Settled' }
  if (row.acceptedAt === null || result !== undefined) return null
  return SESSION_CARD_STATUS[row.session] ?? null
}

const READY: WorkStatus = { tone: 'ready', text: 'Ready' }

/** The live part of a card's header, the words its overview row and project row also claim. */
const SESSION_CARD_STATUS: Partial<Record<SessionStatus, WorkStatus>> = {
  working: { tone: 'busy', text: 'Working' },
  waiting: { tone: 'waiting', text: 'Waiting' },
  // Work it started runs on and will wake it: no spinner, not the user's move, and not
  // finished either, which `dim` would claim.
  background: { tone: 'ready', text: 'Waiting' },
  done: { tone: 'ready', text: 'Done' },
}

/**
 * A finished card is one line: its title, the first sentence of what came of it, and
 * the outcome. A commit or merge Git shows landed reads by what landed instead,
 * "Export, 3 files" beside Merged into main. Null while the card still has something to
 * show or decide, including a commit Git says did not land, which keeps the card and its
 * warning.
 */
export function workCardLine(row: WorkHandoffRow): { summary: string; status: WorkStatus } | null {
  if (row.replacedBy !== undefined || closedWorkHandoff(row) !== null) return null
  const status = workCardStatus(row)
  if (status === null || (status.tone !== 'ok' && status.tone !== 'dim')) return null
  const files = landedFiles(row.report)
  if (files !== undefined) return { summary: files, status }
  return { summary: firstSentence(workOutcomeLead(row.report?.result ?? row.result ?? '')), status }
}

/** "3 files" for a confirmed result whose commit or merge Git shows landed; undefined otherwise. */
function landedFiles(result: WorkResult | undefined): string | undefined {
  const completion = result?.completion
  if (result?.decision !== 'accepted' || completion?.status !== 'complete' || completion.operation === 'none' || result.files === 0) return undefined
  return `${result.files} ${result.files === 1 ? 'file' : 'files'}`
}

/** Words a full stop follows inside a sentence, English and Dutch. */
const ABBREVIATIONS = new Set(['dr', 'mr', 'mrs', 'ms', 'st', 'vs', 'cf', 'nr', 'ca', 'bv', 'bijv', 'dhr', 'mevr', 'zgn', 'incl', 'excl'])

/**
 * Up to the first stop that ends a sentence. A full stop after a known abbreviation, an
 * initial or inside a dotted abbreviation does not count, so "Dr. Smith", "J. Smith"
 * and "e.g. this" stay whole while "Fixed it." ends.
 */
export function firstSentence(text: string): string {
  const pattern = /(\S+)([.!?])(?=\s|$)/g
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const word = match[1]!
    const letters = word.replace(/[^\p{L}]/gu, '')
    if (match[2] === '.' && (word.includes('.') || /^\p{Lu}$/u.test(letters) || ABBREVIATIONS.has(letters.toLowerCase()))) continue
    return text.slice(0, match.index + match[0].length)
  }
  return text
}

/**
 * How a proposal that never ran reads on its card: one struck line with this word.
 * Null for every card that still carries something to read or decide. Only a
 * proposal without a Work chat counts as rejected: legacy handoffs owned their chat
 * from the start and settled with a null `acceptedAt`, so their thread stays reachable.
 */
export function closedWorkHandoff(row: WorkHandoffRow): 'Rejected' | 'Deleted' | null {
  if (row.status === 'Deleted') return 'Deleted'
  return row.status === 'Settled' && row.acceptedAt === null && row.workChatId === null ? 'Rejected' : null
}

/** One kind of write to one file, as a footnote under a reply names it. */
export interface FileWriteGroup {
  label: string
  lines: string[]
  /** The write behind each line, in the same order, for the Undo each line offers. */
  writes: ProjectFileWrite[]
}

const WRITE_VERB: Record<ProjectFileWrite['action'], (lines: string, file: string) => string> = {
  add: (lines, file) => `Saved ${lines} to ${file}`,
  replace: (lines, file) => `Updated ${lines} in ${file}`,
  remove: (lines, file) => `Removed ${lines} from ${file}`,
  restore: (_lines, file) => `Restored ${file}`,
  create: (_lines, file) => `Created ${file}`,
}

/**
 * A turn's memory writes, one group per action and file in the order they first
 * happened: "Saved 2 lines to preferences.md", "Updated 1 line in notes.md", "Saved 1
 * line to its notes". Each group keeps the lines it touched, which the footnote shows
 * when it is opened, and the write behind each line for its Undo.
 */
export function fileWriteGroups(writes: readonly ProjectFileWrite[]): FileWriteGroup[] {
  const groups = new Map<string, ProjectFileWrite[]>()
  for (const write of writes) {
    const key = `${write.action}\0${write.file}`
    groups.set(key, [...groups.get(key) ?? [], write])
  }
  return [...groups.values()].map((group) => {
    const kept = group.filter((write) => (projectFileWriteDetail(write) ?? '') !== '')
    return {
      label: WRITE_VERB[group[0]!.action](`${group.length} ${group.length === 1 ? 'line' : 'lines'}`, writtenFileName(group[0]!)),
      lines: kept.map((write) => projectFileWriteDetail(write)!),
      writes: kept,
    }
  })
}

/** A card in a thread that waits on the user: a proposal to accept, or a Session result to accept. */
export interface OpenWorkDecision {
  kind: 'proposal' | 'result'
  row: WorkHandoffRow
}

/** A proposal that can still be accepted. Rejected, deleted and settled ones cannot. */
export const workProposalOpen = (row: WorkHandoffRow): boolean => row.acceptedAt === null && row.status === 'Working'

/** Whether a card waits on the user: a proposal to accept, or a result to confirm. */
export const workDecisionOpen = (row: WorkHandoffRow): boolean => row.report?.decision === 'open' || workProposalOpen(row)

/**
 * The cards this thread waits on the user for, as the list above the composer shows
 * them: results ready to confirm first, then proposals, newest first within each group.
 * An accepted, rejected, replaced or settled card drops out on its own, because the
 * directory update that closes it also re-projects the rows.
 */
export function openWorkDecisions(rows: readonly Row[]): OpenWorkDecision[] {
  const results: OpenWorkDecision[] = []
  const proposals: OpenWorkDecision[] = []
  for (const row of rows) {
    if (row.kind !== 'work_handoff') continue
    if (workResultWaits(row)) results.unshift({ kind: 'result', row })
    else if (workProposalOpen(row)) proposals.unshift({ kind: 'proposal', row })
  }
  return [...results, ...proposals]
}

/** What waits, in words: "1 ready", "3 proposals". A count of zero is left out, and the first one leads. */
export function workDecisionCounts(open: readonly OpenWorkDecision[]): string[] {
  const ready = open.filter((decision) => decision.kind === 'result').length
  const proposals = open.length - ready
  return [
    ...(ready === 0 ? [] : [`${ready} ready`]),
    ...(proposals === 0 ? [] : [`${proposals} ${proposals === 1 ? 'proposal' : 'proposals'}`]),
  ]
}

/**
 * Whether the pill above the composer shows. It goes once every waiting card is in view,
 * and waits until the thread has said which ones are (`inView` null). An open list stays,
 * so scrolling never takes it away from under the pointer.
 */
export function workDecisionsShown(open: readonly OpenWorkDecision[], inView: ReadonlySet<string> | null, expanded: boolean): boolean {
  if (open.length === 0) return false
  return expanded || (inView !== null && open.some((decision) => !inView.has(decision.row.key)))
}

/** A vertical stretch on screen, in one coordinate space. */
export interface ScreenSpan { top: number; bottom: number }

/**
 * Whether a card counts as shown in the visible part of the thread: at least half of
 * it, or for a card taller than that part, at least half of the part. The pill above
 * the composer goes while this holds for every waiting card.
 */
export function workCardInView(card: ScreenSpan, view: ScreenSpan): boolean {
  const shown = Math.min(card.bottom, view.bottom) - Math.max(card.top, view.top)
  return shown > 0 && shown >= Math.min(card.bottom - card.top, view.bottom - view.top) / 2
}

/**
 * The outcome writer puts its conclusion alone on the first line, which a finished
 * card reads. Splitting on the line break, not the first period, keeps
 * "Dr." or "e.g." inside the conclusion.
 */
function workOutcomeLead(result: string): string {
  return result.trim().split('\n', 1)[0]!.trim()
}

/** The question a chat is blocked on, with the persona whose turn is waiting on it. */
export interface OpenAsk {
  requestId: string
  botId: string
  questions: UserInputQuestion[]
  /** How many further questions are open behind this one, usually none. */
  more: number
}

/**
 * The question this transcript is waiting on, oldest first, or null.
 *
 * Oldest and not newest: a second request arriving while the first is half answered
 * used to take the card over, which threw away everything already picked and read as
 * the card resetting itself. They queue instead, and the next one appears when this
 * one is answered.
 *
 * Only a running turn's: answerability is a fact about the process, not about the
 * transcript. A question whose turn is over can no longer be answered by anyone, so
 * it stays where it stands and says so, rather than being pinned over the composer
 * looking live.
 */
export function openAsk(rows: Row[]): OpenAsk | null {
  let first: Omit<OpenAsk, 'more'> | null = null
  let more = 0
  for (const row of rows) {
    if (row.kind !== 'turn' || row.live?.state !== 'running') continue
    for (const ask of row.asks ?? []) {
      if (ask.answers !== undefined) continue
      if (first === null) {
        first = { requestId: ask.requestId, botId: row.botId, questions: ask.questions }
      } else {
        more += 1
      }
    }
  }
  return first === null ? null : { ...first, more }
}

/**
 * The one empty image list every message without pictures shares, which is nearly all
 * of them. Durable rows stay cached across stream deltas, and sharing this list keeps
 * those cached props stable too. Never mutated: images only arrive by replacement.
 */
const NO_IMAGES: EventImage[] = []

/** Adds one durable assistant message to the turn's lossless timeline. */
function appendSay(turn: TurnRow, event: BotEvent): void {
  const images = event.images ?? NO_IMAGES
  const step: SayStep = {
    kind: 'say',
    key: event.id,
    text: event.text,
    images,
    startedAt: event.ts,
    ...(event.messageId === undefined ? {} : { messageId: event.messageId }),
    quoteSources: [{ eventId: event.id, text: event.text }],
    ...(event.interrupted === true ? { interrupted: true as const } : {}),
    ...(event.reaction === undefined ? {} : { reaction: event.reaction }),
  }
  turn.activities.push(step)
  turn.timeline.push(step)
}

/**
 * For a turn that delivered a page the chat draws. The page is the result; the pictures
 * the bot checked it with only repeat it. They reach a turn on its calls and, collected
 * from its work folder at the end, on its replies. A reply that was only those pictures
 * goes. What the bot delivered on purpose is in `files` and stays.
 */
function hideOwnPictures(turn: TurnRow): void {
  for (const step of turn.activities) {
    if (step.kind === 'tool' && step.images !== undefined) step.imagesHidden = true
    if (step.kind === 'say') step.images = NO_IMAGES
  }
  const says = (item: TurnTimelineItem) => item.kind !== 'say' || item.text.length > 0
  turn.activities = turn.activities.filter(says)
  turn.timeline = turn.timeline.filter(says)
}

/**
 * An edits segment that only touched the user's memory folder daily log. Matched on the path
 * because it holds for both branches of the memory rule: a local append lands under
 * `.../memory/daily/`, a cloud relay file under `memory/daily/cloud/`.
 */
const isMemoryLog = (segment: TurnEdits): boolean =>
  segment.edits.every((edit) => edit.path.includes('memory/daily/'))

function joinReplyText(before: string, after: string): string {
  if (before.length === 0) return after
  if (after.length === 0) return before
  return `${before}\n\n${after}`
}

/**
 * Work keeps the old readable answer blocks: adjacent provider messages are one
 * output until a tool or standing card starts a new act. DMs keep the lossless
 * provider boundary because each message becomes an actionable bubble there.
 */
function presentationTimeline(turn: TurnRow, dmBeats: boolean): TurnTimelineItem[] {
  if (dmBeats) return turn.timeline
  const timeline: TurnTimelineItem[] = []
  let reply: SayStep | undefined
  for (const step of withSteers(turn)) {
    if (step.kind === 'say') {
      if (reply === undefined) {
        reply = { ...step }
        timeline.push(reply)
      } else {
        reply.text = joinReplyText(reply.text, step.text)
        reply.quoteSources = [...reply.quoteSources, ...step.quoteSources]
        if (step.images.length > 0) reply.images = [...reply.images, ...step.images]
        if (step.live === true) reply.live = true
      }
      continue
    }
    timeline.push(step)
    if (step.kind === 'tool' || step.kind === 'todo' || step.kind === 'ask' || step.kind === 'draft' || step.kind === 'user' || step.kind === 'files') reply = undefined
  }
  return timeline
}

/**
 * Puts each inline steer where the user sent it. The saved event lands in the transcript
 * wherever the server wrote it, but the user sent it into a message that was still being
 * written, `steerAfter` characters in. Such a message, durable or still streaming, is
 * cut there and the steer stands between the halves, so the text is never repeated or
 * lost. A steer with no anchor, or whose message is not known (yet), stays where it
 * was saved. Streamed text only joins the timeline for a turn with a steer; every
 * other turn keeps reading exactly as before.
 */
function withSteers(turn: TurnRow): TurnTimelineItem[] {
  if (!turn.timeline.some((item) => item.kind === 'user')) return turn.timeline
  const items = [...turn.timeline]
  const known = new Set(items.flatMap((item) => item.kind === 'say' && item.messageId !== undefined ? [item.messageId] : []))
  for (const message of streamedMessages(turn.live)) {
    if (message.text.length === 0 || known.has(message.messageId)) continue
    known.add(message.messageId)
    items.push({
      kind: 'say', key: `live:${message.messageId}`, messageId: message.messageId, text: message.text,
      images: NO_IMAGES, startedAt: turn.live!.startedAt, quoteSources: [], live: true,
    })
  }
  type AnchoredMessage = { message: SayStep; offset: number; pieces: SayStep[]; users: TurnUser[] }
  const messages = new Map<string, AnchoredMessage>()
  for (const item of items) {
    if (item.kind === 'say' && item.messageId !== undefined) {
      messages.set(item.messageId, { message: item, offset: 0, pieces: [], users: [] })
    }
  }
  const anchored = new Map<TurnUser, AnchoredMessage>()
  for (const item of items) {
    const anchor = item.kind === 'user' && item.row.event.type === 'user_message'
      ? item.row.event.steerAfter
      : undefined
    const message = anchor === undefined ? undefined : messages.get(anchor.messageId)
    if (item.kind === 'user' && message !== undefined) {
      message.users.push(item)
      anchored.set(item, message)
    }
  }
  if (anchored.size === 0) return items
  const placed = new Set<TurnUser>()
  const out: TurnTimelineItem[] = []
  const piece = (state: AnchoredMessage, offset: number, final: boolean) => {
    const item = state.message
    const end = Math.max(state.offset, Math.min(offset, item.text.length))
    const text = item.text.slice(state.offset, end)
    state.offset = end
    if (text.length === 0 && !(final && item.images.length > 0)) return
    const next: SayStep = {
      ...item,
      key: state.pieces.length === 0 ? item.key : `${item.key}:${state.pieces.length}`,
      text,
      images: final ? item.images : NO_IMAGES,
      quoteSources: item.quoteSources.length === 1 ? [{ eventId: item.quoteSources[0]!.eventId, text }] : [],
    }
    delete next.interrupted
    state.pieces.push(next)
    out.push(next)
  }
  const placeUser = (user: TurnUser, state: AnchoredMessage) => {
    if (placed.has(user)) return
    piece(state, user.row.event.type === 'user_message' ? user.row.event.steerAfter!.textOffset : 0, false)
    out.push(user)
    placed.add(user)
  }
  for (const item of items) {
    if (item.kind === 'user' && anchored.has(item)) {
      placeUser(item, anchored.get(item)!)
    } else if (item.kind === 'say' && item.messageId !== undefined && messages.get(item.messageId)!.users.length > 0) {
      const state = messages.get(item.messageId)!
      // A completed message may reach storage before its steer. Its saved text
      // boundary still wins; later work stays after a steer already placed above.
      for (const user of state.users) placeUser(user, state)
      piece(state, item.text.length, true)
      if (item.interrupted === true && state.pieces.length > 0) state.pieces.at(-1)!.interrupted = true
    } else {
      out.push(item)
    }
  }
  return out
}

/**
 * Cuts the timeline into folded work and the assistant text that stays in the chat.
 *
 * The sentence is the boundary, and the only one. A message closes the block before
 * it and the next step opens a new one, so within one block the steps gather into a
 * single run and the file changes into a single group however the two interleaved.
 * That costs strict chronology inside a block and buys back what the block is: one
 * act, already named by the sentence above it. "I'll move that" splitting into three
 * edit groups because a read fell between them showed three acts where there was one.
 * A DM keeps every provider-authored message standing as its own beat. Work preserves
 * the older reading: intermediate narration folds with the work and adjacent closing
 * messages become one output. Tool calls, reasoning and edits remain in the existing
 * fold. A trailing card still stands where the answer boundary puts it, so asks,
 * todos and drafts keep their settled behaviour.
 *
 * Nothing is moved out of `activities`: this is a second reading of the same list, so
 * the record stays whole no matter how it is presented.
 */
function segmentsOf(
  turn: TurnRow,
  running: boolean,
  dmBeats: boolean,
): { segments: TurnSegment[]; answer: TurnReply[]; tail: TurnStanding[] } {
  const segments: TurnSegment[] = []
  // Both stay open until the next thing the bot says, which is what makes the
  // sentence the only boundary. A step arriving after a write joins the run that is
  // already there rather than starting a second one below the files.
  let work: TurnWork | undefined
  let edits: TurnEdits | undefined

  // The turn's one draft block, wherever the first draft landed. Later drafts join it
  // rather than opening a second one below the narration that introduced them.
  let drafts: TurnDraft | undefined
  let afterEdit = false
  // Files of a stretch the user has since spoken after; the foot keeps the rest.
  const atFoot = new Set(turn.files)
  let files: TurnFiles | undefined

  for (const step of presentationTimeline(turn, dmBeats)) {
    if (step.kind === 'files') {
      const earlier = step.files.filter((file) => !atFoot.has(file))
      if (earlier.length === 0) continue
      work = undefined
      edits = undefined
      if (files === undefined) {
        files = { kind: 'files', key: step.key, files: earlier }
        segments.push(files)
      } else files.files.push(...earlier)
      continue
    }
    if (step.kind === 'user' || (step.kind === 'ask' && step.ask.answers !== undefined)) files = undefined
    if (step.kind === 'draft') {
      work = undefined
      edits = undefined
      if (drafts === undefined) {
        drafts = { kind: 'draft', key: step.key, drafts: [step.draft] }
        segments.push(drafts)
      } else drafts.drafts.push(step.draft)
      continue
    }
    if (step.kind === 'user') {
      // The user speaking mid-turn ends the run before it and starts a new one after.
      work = undefined
      edits = undefined
      segments.push(step)
      continue
    }
    if (step.kind === 'todo' || step.kind === 'ask') {
      work = undefined
      edits = undefined
      segments.push(step)
      continue
    }
    if (isSayStep(step)) {
      if (step.text.length === 0 && step.images.length === 0) continue
      work = undefined
      edits = undefined
      segments.push({
        kind: 'reply', key: step.key, text: step.text, images: step.images, quoteSources: step.quoteSources, startedAt: step.startedAt,
        ...(step.interrupted === true ? { interrupted: true as const } : {}),
        ...(step.live === true ? { live: true } : {}),
        ...(step.reaction === undefined ? {} : { reaction: step.reaction }),
      })
      continue
    }
    // A call that did not land is a step, never a change: it stays in the run, where
    // its own row and the failure line above it can find it, instead of becoming an
    // "Edited index.ts +12" for a write nobody confirmed.
    if (isToolStep(step) && landed(step) && step.edits !== undefined && step.edits.length > 0) {
      afterEdit = work !== undefined && work.steps.length > 0
      if (edits === undefined) {
        edits = { kind: 'edits', key: step.key, edits: [...step.edits] }
        segments.push(edits)
      } else edits.edits.push(...step.edits)
      continue
    }
    if (work === undefined) {
      work = { kind: 'work', key: `work:${step.key}`, steps: [] }
      segments.push(work)
    }
    if (afterEdit) (work.breaks ??= new Set()).add(step.key)
    afterEdit = false
    work.steps.push(step)
  }

  if (!dmBeats) {
    const answer: TurnReply[] = []
    const tail: TurnStanding[] = []
    if (!running) {
      const skipped: Array<TurnEdits | TurnWork> = []
      let movedCard = false
      for (;;) {
        const last = segments.at(-1)
        if (last?.kind === 'reply' || last?.kind === 'user' || ((last?.kind === 'todo' || last?.kind === 'ask' || last?.kind === 'draft' || last?.kind === 'files') && skipped.length === 0)) {
          const standing = segments.pop() as TurnStanding
          tail.unshift(standing)
          if (standing.kind === 'reply') answer.unshift(standing)
          else if (standing.kind !== 'user') movedCard = true
        } else if (last?.kind === 'edits' && isMemoryLog(last)) {
          if (movedCard) break
          skipped.unshift(segments.pop() as TurnEdits)
        } else if (
          last?.kind === 'work' &&
          last.steps.length > 0 &&
          last.steps.every(isReasoningStep)
        ) {
          if (movedCard) break
          skipped.unshift(segments.pop() as TurnWork)
        } else break
      }
      segments.push(...skipped)
    }
    return { segments, answer, tail }
  }

  // In a DM every provider message is an actionable beat. It stays visible even
  // while later tool work runs; the trace remains independently foldable above it.
  const allSegments = [...segments]
  const answer = allSegments.filter((segment): segment is TurnReply => segment.kind === 'reply')
  // Files stand with the bubbles of their stretch, never in the trace.
  const standingKeys = new Set(allSegments.flatMap((segment) => segment.kind === 'reply' || segment.kind === 'files' ? [segment.key] : []))
  if (!running) {
    // A trailing daily-log write does not end the answer. Memory lives in the walls,
    // and a persona that logs between (or after) its closing sentences is doing
    // housekeeping, not work; without this, the log edit demotes the real answer
    // into the fold and only the sign-off survives. The skipped rows stay in the
    // fold, where the write remains reviewable.
    const skipped: Array<TurnEdits | TurnWork> = []
    let movedCard = false
    for (;;) {
      const last = segments.at(-1)
      if (last?.kind === 'reply' || ((last?.kind === 'todo' || last?.kind === 'ask' || last?.kind === 'draft') && skipped.length === 0)) {
        const standing = last as TurnStanding
        standingKeys.add(standing.key)
        segments.pop()
        if (standing.kind !== 'reply') movedCard = true
      } else if (last?.kind === 'edits' && isMemoryLog(last)) {
        if (movedCard) break
        skipped.unshift(segments.pop() as TurnEdits)
      } else if (
        last?.kind === 'work' &&
        last.steps.length > 0 &&
        last.steps.every(isReasoningStep)
      ) {
        if (movedCard) break
        skipped.unshift(segments.pop() as TurnWork)
      } else break
    }
    segments.push(...skipped)
  }
  const tail = allSegments.filter((segment): segment is TurnStanding => standingKeys.has(segment.key))
  return {
    segments: segments.filter((segment) => !standingKeys.has(segment.key)),
    answer,
    tail,
  }
}

interface DurableRows {
  /** Stable rows for the durable event array, already projected as finished. */
  rows: Row[]
  /** Unfinished durable groups before the finished-state sweep, for live projection. */
  open: Map<string, TurnRow>
  occurrences: Map<string, number>
  /** Messages still waiting for their own turn; they belong under everything running. */
  waiting: Row[]
  /** Non-DM steers whose turn has no durable event yet, by turn id; a live turn claims them. */
  unattached: Map<string, Extract<Row, { kind: 'event' }>[]>
  /** A wake was the last to speak, so a turn with no durable event yet is its turn. */
  woken: boolean
  /** Messages that take their place once the event they are keyed by lands. */
  queuedBehind: ReadonlyMap<string, readonly Row[]>
  /** Turns whose own row does not hold all a next step needs: they delivered a page or were cut at a steer. */
  replayed: ReadonlySet<string>
}

const turnIdentity = (turnId: string, botId: string): string => `${turnId}\0${botId}`
const turnKey = (turnId: string, botId: string, occurrence: number): string =>
  `turn:${turnId}:${botId}${occurrence > 1 ? `:${occurrence}` : ''}`

/**
 * Event arrays are immutable. Keep their expensive durable transcript projection for
 * as long as that exact array lives, so a stream delta only projects its live turn.
 */
const durableRowsCache = new WeakMap<ThreadEvent[], Map<boolean, DurableRows>>()

/**
 * The rows last built for a thread, found by its first event, which every later array
 * of that thread still starts with. A rebuild hands back the row objects of this list
 * wherever a row did not change (`reuseRows`), so one new event redraws the rows it
 * changed and not every mounted row.
 */
const lastDurableRows = new WeakMap<ThreadEvent, Map<boolean, LastDurableRows>>()
interface LastDurableRows {
  rows: Row[]
  waiting: Row[]
  /**
   * The array they were built from, held weakly: only its thread keeps a transcript alive.
   * Hermes has no WeakRef in a runtime without a microtask queue; there every event replays.
   */
  events: WeakRef<ThreadEvent[]> | undefined
}

/** Remembers a projection for its event array, and as the thread's last one. */
function keepDurableRows(events: ThreadEvent[], dmBeats: boolean, durable: DurableRows): DurableRows {
  const byMode = durableRowsCache.get(events) ?? new Map<boolean, DurableRows>()
  byMode.set(dmBeats, durable)
  durableRowsCache.set(events, byMode)
  const first = events[0]
  if (first !== undefined) {
    const lastByMode = lastDurableRows.get(first) ?? new Map<boolean, LastDurableRows>()
    lastByMode.set(dmBeats, { rows: durable.rows, waiting: durable.waiting, events: globalThis.WeakRef === undefined ? undefined : new WeakRef(events) })
    lastDurableRows.set(first, lastByMode)
  }
  return durable
}

/**
 * A turn is mutable while it is assembled. Clone the linked timeline graph before a
 * live projection changes tool status or segment placement, without cloning payloads
 * such as images, edits and question definitions that are immutable contract data.
 */
function cloneTurn(turn: TurnRow): TurnRow {
  const activities = new Map<TurnActivity, TurnActivity>()
  for (const activity of turn.activities) activities.set(activity, { ...activity })
  const asks = new Map<AskRecord, AskRecord>()
  for (const ask of turn.asks) asks.set(ask, { ...ask })
  const drafts = new Map<DraftRecord, DraftRecord>()
  for (const draft of turn.drafts) drafts.set(draft, { ...draft })
  return {
    ...turn,
    asks: turn.asks.map((ask) => asks.get(ask)!),
    drafts: turn.drafts.map((draft) => drafts.get(draft)!),
    activities: turn.activities.map((activity) => activities.get(activity)!),
    timeline: turn.timeline.map((item) => {
      if (item.kind === 'ask') return { ...item, ask: asks.get(item.ask)! }
      if (item.kind === 'draft') return { ...item, draft: drafts.get(item.draft)! }
      if (item.kind === 'todo' || item.kind === 'user' || item.kind === 'files') return { ...item }
      return activities.get(item)!
    }),
    segments: [],
    answer: [],
    tail: [],
  }
}

/** A message a DM already drew as a bubble: the line a steer splits a turn at. */
const shownInDm = (item: TurnTimelineItem): boolean =>
  item.kind === 'say' && item.interrupted !== true && (item.text.length > 0 || item.images.length > 0)

/**
 * Cuts a DM turn at a steer (2026-11-26). What it already showed (its messages, the work
 * that finished and the files it delivered) becomes a row of its own that keeps the turn's
 * place above the steer. The turn keeps its identity, its live state, its plan, its calls
 * still running with their helpers' steps, and everything turn-wide, and goes on below.
 * Steps keep their objects, so a result arriving later still finds its step.
 */
function splitShown(turn: TurnRow, steerKey: string, ts: number): TurnRow {
  const running = new Set(turn.activities.flatMap((step) => step.kind === 'tool' && step.status === 'running' ? [step.toolCallId] : []))
  const goesOn = (item: TurnTimelineItem) => item.kind === 'todo' || (item.kind === 'tool' && item.status === 'running') ||
    ((item.kind === 'tool' || item.kind === 'reasoning') && item.parentToolCallId !== undefined && running.has(item.parentToolCallId))
  const shown: TurnRow = {
    kind: 'turn',
    key: `${turn.key}:before:${steerKey}`,
    turnId: turn.turnId,
    botId: turn.botId,
    asks: [],
    drafts: [],
    ...(turn.files === undefined ? {} : { files: turn.files }),
    activities: turn.activities.filter((step) => !goesOn(step)),
    timeline: turn.timeline.filter((item) => !goesOn(item)),
    segments: [],
    answer: [],
    tail: [],
    ...(turn.startedAt === undefined ? {} : { startedAt: turn.startedAt }),
    ...(turn.endedAt === undefined ? {} : { endedAt: turn.endedAt }),
  }
  delete turn.files
  turn.activities = turn.activities.filter(goesOn)
  turn.timeline = turn.timeline.filter(goesOn)
  turn.startedAt = ts
  turn.endedAt = ts
  return shown
}

/** Applies the status sweep and readable segment projection to one isolated turn. */
function finishTurn(turn: TurnRow, dmBeats: boolean): void {
  const running = turn.live?.state === 'running'
  const tools = turn.activities.filter(isToolStep)
  // "Last" is judged per scope: a subagent's steps run beside the turn's own, so the
  // newest child must not make its still-working parent look finished.
  const lastInScope = new Map<string | undefined, ToolStep>()
  for (const tool of tools) lastInScope.set(tool.parentToolCallId, tool)
  const liveParents = new Set(tools.flatMap((tool) => tool.status === 'running' && tool.toolCallId !== undefined ? [tool.toolCallId] : []))
  for (const activity of tools) {
    if (activity.status !== 'running') continue
    // A Manor-run child, and background work in a live session, outlive the turn that
    // started them. Manor always writes their result when they end, Stop and a restart
    // included, so such a row runs until that result. A stopped or failed turn keeps
    // no live session: its process went down with whatever it still ran.
    const outlives = activity.subagent?.childChatId !== undefined ||
      (activity.background === true && turn.note?.kind !== 'aborted' && turn.note?.kind !== 'error')
    if (outlives && activity.toolCallId !== undefined) continue
    // Legacy tool_use rows have no provider id and therefore no matching result.
    // Only the last one can plausibly still be current while the turn runs. A
    // subagent always answers with a result, and several can run side by side; so does
    // background work, which answers when it ends.
    const parentLive = activity.parentToolCallId === undefined || liveParents.has(activity.parentToolCallId)
    if (running && parentLive && (activity === lastInScope.get(activity.parentToolCallId) || isSubagentCall(activity) || activity.background === true)) continue
    // Background work still open when its turn ended went down with the process.
    activity.status = activity.background === true ? 'stopped' : turn.note?.kind === 'error' ? 'error' : 'done'
    // `done` here is the sweep giving up, not the provider answering. That only
    // means the call did not finish when the turn itself did not finish: a Stop or
    // a crash cuts the process mid-call, and the write it was making is a claim
    // nobody can back. A turn that ended normally is the opposite case: it did its
    // work and the missing echo is a gap in the transcript, not a failed write, and
    // treating those as unconfirmed would blank the edits of ordinary turns.
    if (turn.note !== undefined) activity.unconfirmed = true
  }
  // The plan's card reads as a sequence: one spinner while the turn works, none while
  // it compacts or after it ends.
  const end = running ? isCompacting(turn) ? 'compacting' : 'running' : turn.goalReached === true ? 'reached' : 'ended'
  if (turn.todos !== undefined) turn.todos = planTasks(turn.todos, end)
  for (const item of turn.timeline) if (item.kind === 'todo') item.todos = planTasks(item.todos, end)
  const read = segmentsOf(turn, running, dmBeats)
  turn.segments = read.segments
  turn.answer = read.answer
  turn.tail = read.tail
}

const isStepEvent = (event: ThreadEvent): event is StepEvent =>
  event.type === 'bot_message' || event.type === 'reasoning' || event.type === 'tool_use' || event.type === 'tool_result' || event.type === 'todo_update'

/**
 * Each of a turn's tool steps by call id, so a `tool_result` finds its step without
 * filtering the whole activity list, which was quadratic within one turn. The first step
 * for a call id wins, including the shared `undefined` key a driver that sends no call id
 * gives all of its steps.
 */
type StepsByCall = Map<string | undefined, ToolStep>

/** One step of a turn, applied to a turn nobody was handed yet. A replay and an append both go through here. */
function applyStep(turn: TurnRow, calls: StepsByCall, event: StepEvent): void {
  switch (event.type) {
    case 'bot_message':
      appendSay(turn, event)
      break
    case 'reasoning': {
      const step: ReasoningStep = {
        kind: 'reasoning',
        key: event.id,
        text: event.text,
        ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
        startedAt: event.ts,
      }
      turn.activities.push(step)
      // A subagent's own steps belong to its row, not to the turn's trace.
      if (event.parentToolCallId === undefined) turn.timeline.push(step)
      break
    }
    case 'tool_use': {
      if (isReactTool(event.tool)) break
      // A resumed background agent reports under its launch's call again: that row
      // runs again with its steps kept, and its next answer replaces the last one.
      const launched = event.background === true && event.toolCallId !== undefined
        ? calls.get(event.toolCallId)
        : undefined
      if (launched?.background === true) {
        launched.status = 'running'
        delete launched.output
        delete launched.unconfirmed
        break
      }
      // Codex says a row is background work only when its turn answers with it still
      // running. One that ended before that announcement reached the store stays ended.
      if (launched !== undefined) {
        if (launched.status === 'running') launched.background = true
        break
      }
      const step: ToolStep = {
        kind: 'tool',
        key: event.toolCallId ?? event.id,
        ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
        tool: event.tool,
        ...(event.detail === undefined ? {} : { detail: event.detail }),
        ...(event.subject === undefined ? {} : { subject: event.subject }),
        ...(event.targets === undefined ? {} : { targets: event.targets }),
        ...(event.images === undefined ? {} : { images: event.images }),
        ...(event.command === undefined ? {} : { command: event.command }),
        ...(event.edits === undefined ? {} : { edits: event.edits }),
        ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
        ...(event.agentType === undefined ? {} : { agentType: event.agentType }),
        ...(event.subagent === undefined ? {} : { subagent: event.subagent }),
        ...(event.background === true ? { background: true as const } : {}),
        status: 'running',
        startedAt: event.ts,
      }
      // Kept in `activities` so a subagent's edits still reach the changed files.
      turn.activities.push(step)
      if (event.parentToolCallId === undefined) turn.timeline.push(step)
      if (!calls.has(step.toolCallId)) calls.set(step.toolCallId, step)
      break
    }
    case 'tool_result': {
      const activity = calls.get(event.toolCallId)
      if (activity === undefined) break
      activity.status = event.outcome === 'error' ? 'error' : event.outcome === 'stopped' ? 'stopped' : 'done'
      if (event.tool !== undefined) activity.tool = event.tool
      if (event.subject !== undefined) activity.subject = event.subject
      if (event.output !== undefined) activity.output = event.output
      if (event.outcome === 'error' && event.error !== undefined) activity.error = event.error
      if (event.usage !== undefined) activity.usage = event.usage
      if (isSubagentCall(activity) && (event.reportedModel !== undefined || event.reportedEffort !== undefined)) {
        activity.subagent = {
          ...activity.subagent,
          ...(event.reportedModel === undefined ? {} : { model: event.reportedModel }),
          ...(event.reportedEffort === undefined ? {} : { effort: event.reportedEffort }),
        }
      }
      if (event.outcome === 'success' && event.edits !== undefined) activity.edits = event.edits
      break
    }
    case 'todo_update': {
      turn.todos = event.todos
      const previous = turn.timeline.findIndex((item) => item.kind === 'todo')
      if (previous >= 0) turn.timeline.splice(previous, 1)
      // Keyed by the turn's own key (ids can repeat in old history), not the event: each update replaces the card, which keeps its fold.
      turn.timeline.push({ kind: 'todo', key: `todo:${turn.key}`, todos: event.todos })
      break
    }
  }
}

/**
 * The projection of a thread that only gained steps of turns still open. Such a step
 * changes its own turn and nothing else, so that turn goes on from its raw state in
 * `open` and every other row stands. Undefined where any other event landed, or an
 * earlier one changed: then the whole thread is replayed.
 */
function appendedRowsOf(events: ThreadEvent[], dmBeats: boolean): DurableRows | undefined {
  const first = events[0]
  const before = first === undefined ? undefined : lastDurableRows.get(first)?.get(dmBeats)?.events?.deref()
  const durable = before === undefined ? undefined : durableRowsCache.get(before)?.get(dmBeats)
  if (before === undefined || durable === undefined || before.length >= events.length) return undefined
  for (let index = before.length - 1; index >= 0; index -= 1) if (events[index] !== before[index]) return undefined

  const grown = new Map<string, { turn: TurnRow; calls: StepsByCall }>()
  for (let index = before.length; index < events.length; index += 1) {
    const event = events[index]!
    if (!isStepEvent(event) || durable.queuedBehind.has(event.id)) return undefined
    const identity = turnIdentity(event.turnId, event.botId)
    let entry = grown.get(identity)
    if (entry === undefined) {
      const raw = durable.open.get(identity)
      if (raw === undefined || durable.replayed.has(identity)) return undefined
      entry = { turn: cloneTurn(raw), calls: new Map() }
      for (const step of entry.turn.activities) if (isToolStep(step) && !entry.calls.has(step.toolCallId)) entry.calls.set(step.toolCallId, step)
      grown.set(identity, entry)
    }
    entry.turn.endedAt = event.ts
    applyStep(entry.turn, entry.calls, event)
  }

  const open = new Map(durable.open)
  const finished = new Map<string, TurnRow>()
  for (const [identity, { turn }] of grown) {
    open.set(identity, turn)
    const row = cloneTurn(turn)
    finishTurn(row, dmBeats)
    finished.set(row.key, row)
  }
  return { ...durable, open, rows: durable.rows.map((row) => finished.get(row.key) ?? row) }
}

/**
 * One durable bot turn is one grouped visual unit. Its lossless provider messages
 * can project as DM beats or Work answer blocks; tool events stay in the same fold.
 */
function durableRowsOf(events: ThreadEvent[], dmBeats: boolean): DurableRows {
  const cached = durableRowsCache.get(events)?.get(dmBeats)
  if (cached !== undefined) return cached
  const appended = appendedRowsOf(events, dmBeats)
  if (appended !== undefined) return keepDurableRows(events, dmBeats, appended)
  const rows: Row[] = []
  const groups: TurnRow[] = []
  const sentRelays = new Set<string>()
  /**
   * Only the groups still taking events. A turn id is unique per turn now, but every
   * transcript written before that reuses ids across server restarts, so a group is
   * closed by its own terminal event and an event from another persona opens a new
   * one. Without both, an old block swallows a later turn's replies and signs them
   * with the wrong name, halfway up the thread.
   */
  const open = new Map<string, TurnRow>()
  /**
   * Draft actions happen after the preparing turn has finished, so their closing
   * event cannot rely on that turn still being present in `open`.
   */
  const draftsById = new Map<string, DraftRecord>()
  // Where each connect card lives: a status swaps in a fresh record so memoised rows redraw.
  const connectTurns = new Map<string, TurnRow>()
  const toolsByCall = new Map<TurnRow, StepsByCall>()
  /**
   * The turn each launch row lives in, by turn identity and call id. A Manor-run child
   * outlives its turn, so its result arrives after the turn closed and must land on
   * the launch row rather than open an empty turn of its own.
   */
  const launchedIn = new Map<string, TurnRow>()
  const occurrences = new Map<string, number>()
  /** The newest group of each turn identity, open or closed, for notes written after it ended. */
  const latest = new Map<string, TurnRow>()
  /** The user's message rows by event id, for the notes that stand under one of them. */
  const userRows = new Map<string, Extract<Row, { kind: 'event' }>>()
  /** The newest group of each turn id, whoever spoke, for a project file write naming it. */
  const byTurnId = new Map<string, TurnRow>()
  /** Writes stored before any event of the turn they name. */
  const earlyWrites: { row: Row; write: ProjectFileWrite; turnId: string }[] = []

  const unattached = new Map<string, Extract<Row, { kind: 'event' }>[]>()
  /** In a DM, each steered turn's part shown before its last steer, which stands above that steer. */
  const shownBefore = new Map<TurnRow, TurnRow>()
  /** Turns that delivered an HTML page the chat draws. */
  const pageTurns = new Set<string>()

  /** Who spoke since the newest turn began. The user outranks a wake folded into their turn. */
  let asker: 'user' | 'wake' | undefined

  const turnFor = (turnId: string, botId: string, ts?: number): TurnRow => {
    const identity = turnIdentity(turnId, botId)
    const known = open.get(identity)
    if (known !== undefined) {
      // Every event of the turn moves the end, so a finished turn knows how long it
      // worked without the live shell that is gone by then.
      if (ts !== undefined) known.endedAt = ts
      return known
    }
    const occurrence = (occurrences.get(identity) ?? 0) + 1
    occurrences.set(identity, occurrence)
    const created: TurnRow = {
      kind: 'turn',
      key: turnKey(turnId, botId, occurrence),
      turnId,
      botId,
      asks: [],
      drafts: [],
      activities: [],
      timeline: [],
      segments: [],
      answer: [],
      tail: [],
      ...(ts === undefined ? {} : { startedAt: ts, endedAt: ts }),
      ...(asker === 'wake' ? { woken: true as const } : {}),
    }
    asker = undefined
    // A steer sent before the turn wrote anything opens this turn's timeline.
    const early = unattached.get(turnId)
    if (early !== undefined) {
      unattached.delete(turnId)
      for (const row of early) {
        rows.splice(rows.indexOf(row), 1)
        created.timeline.push({ kind: 'user', key: row.key, row })
      }
      created.startedAt = Math.min(created.startedAt ?? Infinity, early[0]!.event.ts)
      created.endedAt ??= created.startedAt
    }
    open.set(identity, created)
    latest.set(identity, created)
    byTurnId.set(turnId, created)
    groups.push(created)
    rows.push(created)
    return created
  }

  const waiting: Row[] = []
  const queuedBehind = new Map<string, Row[]>()
  for (const event of events) {
    switch (event.type) {
      case 'user_message': {
        const row: Extract<Row, { kind: 'event' }> = { kind: 'event', key: event.id, event }
        userRows.set(event.id, row)
        if (event.dispatchState === 'pending') {
          waiting.push(row)
          break
        }
        // A steer joins a turn that already began.
        if (isWake(event)) asker ??= 'wake'
        else if (event.steersTurnId === undefined) asker = 'user'
        if (event.queuedAfter !== undefined) {
          queuedBehind.set(event.queuedAfter, [...queuedBehind.get(event.queuedAfter) ?? [], row])
          break
        }
        const steered = event.steersTurnId === undefined
          ? undefined
          : [...open.values()].reverse().find((turn) => turn.turnId === event.steersTurnId)
        for (const ask of steered?.asks ?? []) if (ask.answers === undefined) ask.superseded = true
        if (!dmBeats && steered !== undefined) {
          // Outside a DM the steer is part of the turn it redirected, not a row above it.
          steered.timeline.push({ kind: 'user', key: row.key, row })
          steered.endedAt = Math.max(steered.endedAt ?? event.ts, event.ts)
          delete steered.files
          break
        }
        rows.push(row)
        if (event.steersTurnId !== undefined) {
          if (steered !== undefined) {
            const previous = rows.indexOf(steered)
            if (previous >= 0 && dmBeats && (steered.timeline.some(shownInDm) || deliveredFiles(steered))) {
              // What the turn already said keeps its place above the steer; it goes on below.
              const shown = splitShown(steered, row.key, event.ts)
              rows[previous] = shown
              groups.push(shown)
              shownBefore.set(steered, shown)
            } else if (previous >= 0) rows.splice(previous, 1)
            rows.push(steered)
          } else if (!dmBeats && !byTurnId.has(event.steersTurnId)) {
            unattached.set(event.steersTurnId, [...unattached.get(event.steersTurnId) ?? [], row])
          }
        }
        break
      }
      case 'bot_relay':
        if (event.phase === 'sent') sentRelays.add(`${event.turnId}\0${event.botId}`)
        rows.push({ kind: 'event', key: event.id, event })
        break
      case 'bot_message':
      case 'reasoning':
      case 'tool_use':
      case 'tool_result':
      case 'todo_update': {
        const identity = turnIdentity(event.turnId, event.botId)
        // The turn's own clock stops at its end: a late child result does not stretch it.
        const closed = event.type !== 'tool_result' || open.has(identity) ? undefined : launchedIn.get(`${identity}\n${event.toolCallId}`)
        const turn = closed ?? turnFor(event.turnId, event.botId, event.ts)
        let calls = toolsByCall.get(turn)
        if (calls === undefined) {
          calls = new Map()
          toolsByCall.set(turn, calls)
        }
        applyStep(turn, calls, event)
        if (event.type === 'tool_use' && event.toolCallId !== undefined && calls.has(event.toolCallId)) launchedIn.set(`${identity}\n${event.toolCallId}`, turn)
        break
      }
      case 'user_input_request': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        if (turn.asks.some((ask) => ask.requestId === event.requestId)) break
        const ask: AskRecord = {
          key: event.id,
          requestId: event.requestId,
          questions: event.questions,
        }
        turn.asks.push(ask)
        turn.timeline.push({ kind: 'ask', key: event.id, ask })
        break
      }
      case 'user_input_response': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        const ask = turn.asks.find((entry) => entry.requestId === event.requestId)
        if (ask !== undefined) ask.answers = event.answers
        // The user answered: what the turn delivered before stays with that stretch.
        if (ask !== undefined) delete turn.files
        break
      }
      case 'file_delivery': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        turn.files = [...turn.files ?? [], event.file]
        turn.timeline.push({ kind: 'files', key: event.id, files: [event.file] })
        if (isDeliveredPage(event.file)) pageTurns.add(turnIdentity(event.turnId, event.botId))
        break
      }
      case 'canvas_design_change': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        // A new array, never a push: a live projection shares it with the cached durable turn.
        if (!turn.designs?.includes(event.designId)) turn.designs = [...turn.designs ?? [], event.designId]
        break
      }
      case 'connect_request': {
        if (connectTurns.has(event.connectId)) break
        const turn = turnFor(event.turnId, event.botId, event.ts)
        const card: ConnectRecord = {
          key: event.id, connectId: event.connectId, kind: event.kind, app: event.app, status: 'ready',
          ...(event.alias === undefined ? {} : { alias: event.alias }),
        }
        turn.connects = [...turn.connects ?? [], card]
        connectTurns.set(event.connectId, turn)
        break
      }
      case 'connect_status': {
        const turn = connectTurns.get(event.connectId)
        if (turn?.connects === undefined) break
        turn.connects = turn.connects.map((card) => card.connectId !== event.connectId ? card : {
          key: card.key, connectId: card.connectId, kind: card.kind, app: card.app,
          ...(card.alias === undefined ? {} : { alias: card.alias }),
          status: event.status,
          ...(event.reason === undefined ? {} : { reason: event.reason }),
          ...(event.nextMessage === undefined ? {} : { nextMessage: event.nextMessage }),
          ...(event.final === undefined ? {} : { final: event.final }),
        })
        break
      }
      case 'outbound_draft': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        if (turn.drafts.some((draft) => draft.draftId === event.draftId)) break
        const draft: DraftRecord = {
          key: event.id,
          draftId: event.draftId,
          channel: event.channel,
          to: event.to,
          ...(event.subject === undefined ? {} : { subject: event.subject }),
          ...(event.cc === undefined ? {} : { cc: event.cc }),
          ...(event.from === undefined ? {} : { from: event.from }),
          ...(event.fullThread === undefined ? {} : { fullThread: event.fullThread }),
          ...(event.slackRichText === undefined ? {} : { slackRichText: event.slackRichText }),
          ...(event.mailAccount === undefined ? {} : { mailAccount: event.mailAccount }),
          ...(event.slackChannelId === undefined ? {} : { slackChannelId: event.slackChannelId }),
          ...(event.slackThreadTs === undefined ? {} : { slackThreadTs: event.slackThreadTs }),
          ...(event.thread === undefined ? {} : { thread: event.thread }),
          body: event.body,
        }
        turn.drafts.push(draft)
        turn.timeline.push({ kind: 'draft', key: event.id, draft })
        draftsById.set(event.draftId, draft)
        break
      }
      case 'outbound_draft_closed': {
        const draft = draftsById.get(event.draftId)
        if (draft !== undefined) {
          draft.closed = {
            outcome: event.outcome,
            ...(event.delivery === undefined ? {} : { delivery: event.delivery }),
            ...(event.body === undefined ? {} : { body: event.body }),
            ...(event.subject === undefined ? {} : { subject: event.subject }),
            ...(event.cc === undefined ? {} : { cc: event.cc }),
            ...(event.slackRichText === undefined ? {} : { slackRichText: event.slackRichText }),
            ...(event.until === undefined ? {} : { until: event.until }),
          }
        }
        break
      }
      case 'outbound_draft_reopened': {
        const draft = draftsById.get(event.draftId)
        if (draft !== undefined) {
          delete draft.closed
          delete draft.failure
          delete draft.submission
        }
        break
      }
      case 'outbound_draft_submission': {
        const draft = draftsById.get(event.draftId)
        if (draft === undefined) break
        if (event.status === 'failed') {
          delete draft.submission
          draft.body = event.body
          if (event.slackRichText === undefined) delete draft.slackRichText
          else draft.slackRichText = event.slackRichText
          if (event.subject === undefined) delete draft.subject
          else draft.subject = event.subject
          if (event.cc === undefined) delete draft.cc
          else draft.cc = event.cc
          draft.failure = event.message ?? 'This draft could not be sent.'
          break
        }
        delete draft.failure
        if (event.status === 'started' || event.status === 'uncertain') {
          draft.submission = {
            status: event.status,
            body: event.body,
            ...(event.subject === undefined ? {} : { subject: event.subject }),
            ...(event.cc === undefined ? {} : { cc: event.cc }),
            ...(event.slackRichText === undefined ? {} : { slackRichText: event.slackRichText }),
            ...(event.message === undefined ? {} : { message: event.message }),
          }
          break
        }
        delete draft.submission
        draft.closed = {
          outcome: 'submitted',
          ...(event.delivery === undefined ? {} : { delivery: event.delivery }),
          body: event.body,
          ...(event.subject === undefined ? {} : { subject: event.subject }),
          ...(event.cc === undefined ? {} : { cc: event.cc }),
          ...(event.slackRichText === undefined ? {} : { slackRichText: event.slackRichText }),
        }
        break
      }
      case 'turn_result': {
        const turn = turnFor(event.turnId, event.botId, event.ts)
        if (event.reportedModel !== undefined) turn.reportedModel = event.reportedModel
        if (event.driver !== undefined) {
          const model = event.promptFingerprint?.model ?? event.reportedModel
          turn.runtime = { driver: event.driver, ...(model === undefined ? {} : { model }) }
        }
        if (event.memoryTrace !== undefined) turn.memoryTrace = event.memoryTrace
        if (event.memoryChanges !== undefined) turn.memoryChanges = event.memoryChanges
        if (event.notesUpdate !== undefined) turn.notesUpdate = event.notesUpdate
        if (event.instructionsOffer !== undefined) turn.instructionsOffer = event.instructionsOffer.line
        if (event.fileChanges !== undefined) turn.fileChanges = event.fileChanges
        if (event.fileChangeRoots !== undefined) turn.fileChangeRoots = event.fileChangeRoots
        if (event.fileChangeUnmeasured !== undefined) turn.fileChangeUnmeasured = event.fileChangeUnmeasured
        if (event.routineOutcome !== undefined) turn.routineOutcome = event.routineOutcome
        if (event.quiet === true) turn.quiet = true
        turn.completed = true
        open.delete(turnIdentity(event.turnId, event.botId))
        break
      }
      case 'system_note': {
        // Keep the continuation in history, but leave it out of DM transcripts.
        if (dmBeats && event.kind === 'info' && event.botId !== undefined && isStallNudgeLine(event.text)) break
        // A thread's own write joins the turn that made it. One without a turn is a
        // Session's status line (or predates turn ids) and a restore is Manor undoing
        // someone else: those keep their own row, which the thread's updates hold.
        const write = event.projectFileWrite
        const writer = write === undefined || write.action === 'restore' || write.turnId === undefined ? undefined
          : byTurnId.get(write.turnId)
        if (write !== undefined && writer !== undefined) {
          writer.fileWrites = [...writer.fileWrites ?? [], write]
          break
        }
        // The write can be stored before its turn's first event (the tool call and the
        // stream are concurrent); it stands for now and joins the turn once it exists.
        if (write?.turnId !== undefined && write.action !== 'restore') {
          const row: Row = { kind: 'event', key: event.id, event }
          earlyWrites.push({ row, write, turnId: write.turnId })
          rows.push(row)
          break
        }
        // Manor's reached note comes after the turn whose goal_reached it accepted; a call
        // the server then refused (review gate, late edit) never gets one.
        for (let index = groups.length - 1; event.workGoalHandoffId !== undefined && index >= 0; index -= 1) {
          const turn = groups[index]!
          if (turn.botId !== event.botId || !turn.activities.some((step) => isToolStep(step) &&
            /goal_reached$/.test(step.tool) && step.status !== 'error' && step.status !== 'stopped')) continue
          turn.goalReached = true
          break
        }
        const forward = event.sessionForward
        if (forward !== undefined) {
          // One note, two places: under the user's message, and under the reply of the turn that sent it.
          const link = { sessionChatId: forward.sessionChatId, title: forward.title }
          const message = event.hintFor === undefined ? undefined : userRows.get(event.hintFor)
          if (message !== undefined) message.forwards = [...message.forwards ?? [], link]
          const identity = turnIdentity(forward.turnId, forward.botId)
          const turn = open.get(identity) ?? latest.get(identity) ?? turnFor(forward.turnId, forward.botId, event.ts)
          turn.sessionLinks = [...turn.sessionLinks ?? [], link]
          break
        }
        const about = event.hintFor === undefined ? undefined : userRows.get(event.hintFor)
        if (about !== undefined) {
          about.hints = [...about.hints ?? [], event.text]
          break
        }
        if (event.trace === true && event.turnId !== undefined && event.botId !== undefined) {
          // Written after the turn may have ended: it joins that turn without reopening it.
          const identity = turnIdentity(event.turnId, event.botId)
          const turn = open.get(identity) ?? latest.get(identity)
          if (turn !== undefined) turn.traceNotes = [...turn.traceNotes ?? [], { key: event.id, text: event.text }]
          break
        }
        if (event.turnId !== undefined && event.botId !== undefined) {
          const turn = turnFor(event.turnId, event.botId, event.ts)
          turn.note = event
          if (event.runtime !== undefined) turn.runtime = event.runtime
          // An error or an abort ends the turn; the info note is the mid-turn
          // "hit a problem and carried on", which the same turn keeps writing past.
          if (event.kind !== 'info') open.delete(turnIdentity(event.turnId, event.botId))
        } else {
          rows.push({ kind: 'event', key: event.id, event })
        }
        break
      }
    }
    const released = queuedBehind.get(event.id)
    if (released !== undefined) {
      rows.push(...released)
      queuedBehind.delete(event.id)
    }
  }
  for (const held of queuedBehind.values()) rows.push(...held)
  // Newest first, so prepending keeps the writes in the order they happened.
  for (const { row, write, turnId } of [...earlyWrites].reverse()) {
    const writer = byTurnId.get(turnId)
    if (writer === undefined) continue
    writer.fileWrites = [write, ...writer.fileWrites ?? []]
    rows.splice(rows.indexOf(row), 1)
  }

  // By identity, so a DM turn cut at a steer hides them in both of its rows.
  for (const turn of groups) if (pageTurns.has(turnIdentity(turn.turnId, turn.botId))) hideOwnPictures(turn)

  // A turn that ended without showing anything after its last steer had said it all
  // before: it folds back into the part above, rather than leaving an empty turn below.
  for (const [turn, shown] of shownBefore) {
    if (open.get(turnIdentity(turn.turnId, turn.botId)) === turn || deliveredFiles(turn) || turn.connects !== undefined || turn.designs !== undefined ||
      turn.timeline.some((item) => shownInDm(item) || item.kind === 'draft' || item.kind === 'ask')) continue
    const { key, startedAt, timeline, activities } = shown
    Object.assign(shown, turn, { key, startedAt, timeline: [...timeline, ...turn.timeline], activities: [...activities, ...turn.activities] })
    rows.splice(rows.indexOf(turn), 1)
    groups.splice(groups.indexOf(turn), 1)
  }
  for (const turn of groups) {
    if (sentRelays.has(`${turn.turnId}\0${turn.botId}`)) turn.hasSentRelay = true
  }
  const unfinished = new Map<string, TurnRow>()
  for (const [identity, turn] of open) {
    unfinished.set(identity, cloneTurn(turn))
  }
  for (const turn of groups) finishTurn(turn, dmBeats)

  // An appended event makes a new array, and every row above was built anew from it.
  // Rows that say what they said before give way to the objects they were.
  const first = events[0]
  const before = first === undefined ? undefined : lastDurableRows.get(first)?.get(dmBeats)
  return keepDurableRows(events, dmBeats, {
    rows: reuseRows(before?.rows, rows),
    open: unfinished,
    occurrences,
    waiting: reuseRows(before?.waiting, waiting),
    unattached,
    woken: asker === 'wake',
    queuedBehind,
    replayed: new Set([...pageTurns, ...[...shownBefore.keys()].map((turn) => turnIdentity(turn.turnId, turn.botId))]),
  })
}

const idleRowsCache = new WeakMap<readonly ThreadEvent[], { dm?: Row[]; other?: Row[] }>()

/**
 * Adds the small volatile shell to cached durable rows. A stream frame now clones and
 * recalculates only its active turn; all historical row identities stay stable.
 */
export function rowsOf(state: ThreadShape, chatKind?: Chat['kind']): Row[] {
  const dmBeats = chatKind === 'dm'
  const idle = state.liveTurns.length === 0 && state.pending.length === 0
  if (idle) {
    const cached = idleRowsCache.get(state.events)
    const hit = dmBeats ? cached?.dm : cached?.other
    if (hit !== undefined) return hit
  }
  const durable = durableRowsOf(state.events, dmBeats)
  let rows = durable.rows
  const projected = new Map<string, TurnRow>()
  const claimed = new Set<string>()

  for (const live of [...state.liveTurns].sort((a, b) => a.startedAt - b.startedAt)) {
    const identity = turnIdentity(live.turnId, live.botId)
    let turn = projected.get(identity)
    if (turn === undefined) {
      const existing = durable.open.get(identity)
      if (existing !== undefined) {
        turn = cloneTurn(existing)
        if (rows === durable.rows) rows = [...rows]
        const rowIndex = rows.findIndex((row) => row.kind === 'turn' && row.key === existing.key)
        if (rowIndex !== -1) rows[rowIndex] = turn
      } else {
        // Steers sent before this turn wrote anything move into it from their own rows.
        const early = claimed.has(live.turnId) ? undefined : durable.unattached.get(live.turnId)
        claimed.add(live.turnId)
        turn = {
          kind: 'turn',
          key: turnKey(live.turnId, live.botId, (durable.occurrences.get(identity) ?? 0) + 1),
          turnId: live.turnId,
          botId: live.botId,
          startedAt: Math.min(live.startedAt, ...early?.map((row) => row.event.ts) ?? []),
          asks: [],
          drafts: [],
          activities: [],
          timeline: early?.map((row): TurnUser => ({ kind: 'user', key: row.key, row })) ?? [],
          segments: [],
          answer: [],
          tail: [],
          ...(durable.woken ? { woken: true as const } : {}),
        }
        // By key: a row that did not change keeps an earlier object than the one `unattached` holds.
        if (early !== undefined) rows = rows.filter((row) => !early.some((steer) => steer.key === row.key))
        else if (rows === durable.rows) rows = [...rows]
        const later = rows.findIndex((row) => row.kind === 'turn' && (row.startedAt ?? Infinity) > live.startedAt)
        rows.splice(later === -1 ? rows.length : later, 0, turn)
      }
      projected.set(identity, turn)
    }
    turn.live = live
    if (live.runtime !== undefined) turn.runtime = live.runtime
  }
  for (const turn of projected.values()) finishTurn(turn, dmBeats)

  if (durable.waiting.length > 0) rows = [...rows, ...durable.waiting]
  if (state.pending.length > 0) {
    if (rows === durable.rows) rows = [...rows]
    // The server decides whether a send steers; a steered one moves above the turn when it lands.
    rows.push(...state.pending.map((pending): Row => ({
      kind: 'pending',
      key: pending.key,
      text: pending.text,
      images: pending.images,
      files: pending.files,
      ...(pending.documents === undefined ? {} : { documents: pending.documents }),
      pageContexts: pending.pageContexts,
      ...(pending.replyTo === undefined ? {} : { replyTo: pending.replyTo }),
      ...(pending.quotes === undefined ? {} : { quotes: pending.quotes }),
      ...(pending.sessions === undefined ? {} : { sessions: pending.sessions }),
    })))
  }

  if (chatKind === 'dm') rows = projectDmRoutineFailures(rows)

  // A continuing routine shares its DM with useful conversation. When a successful
  // fire produced no standing reply or file, its execution already lives in routine history;
  // keeping the injected marker and an empty work block here only adds feed noise.
  // Disposable run threads deliberately keep the same shape visible because that
  // thread is their sole record. Failures stay as one bubble; raw dumps do not.
  const hidden = new Set<number>()
  for (let index = 0; index < rows.length - 1; index += 1) {
    const marker = rows[index]
    const turn = rows[index + 1]
    if (
      marker?.kind === 'event' &&
      marker.event.type === 'user_message' &&
      marker.event.source === 'routine' &&
      chatKind === 'dm' &&
      turn?.kind === 'turn' &&
      turn.completed === true &&
      turn.live === undefined &&
      (
        turn.routineOutcome === 'quiet' ||
        (turn.tail.length === 0 && !deliveredFiles(turn) && (turn.note === undefined || turn.note.kind === 'info'))
      )
    ) {
      hidden.add(index)
      hidden.add(index + 1)
    }
  }
  const shown = hidden.size === 0 ? rows : rows.filter((_, index) => !hidden.has(index))
  const result = chatKind === 'dm' ? foldDmRoutineMarkers(shown) : shown
  if (idle) {
    let entry = idleRowsCache.get(state.events)
    if (entry === undefined) {
      entry = {}
      idleRowsCache.set(state.events, entry)
    }
    if (dmBeats) entry.dm = result
    else entry.other = result
  }
  return result
}

/** One folded copy per cached turn, so a stream delta elsewhere keeps its props stable. */
const triggeredTurns = new WeakMap<TurnRow, { event: UserEvent; turn: TurnRow }>()

/**
 * In a DM the routine marker stops being a row of its own (2026-09-28): it
 * moves into the fold of the turn right after it. A marker with no turn behind it yet
 * is dropped too, so a queued fire does not flash a line that then jumps into a fold.
 * A literal reminder has no fold, so its message simply stands alone.
 */
function foldDmRoutineMarkers(rows: Row[]): Row[] {
  if (!rows.some(isRoutineMarker)) return rows
  const out: Row[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    if (!isRoutineMarker(row)) {
      out.push(row)
      continue
    }
    const next = rows[index + 1]
    if (next?.kind !== 'turn') continue
    const cached = triggeredTurns.get(next)
    const turn = cached?.event === row.event ? cached.turn : {
      ...next,
      routineTrigger: {
        ...(row.event.routineName === undefined ? {} : { name: row.event.routineName }),
        ts: row.event.ts,
        prompt: row.event.text,
        ...(row.event.routineDueAt === undefined ? {} : { dueAt: row.event.routineDueAt }),
      },
    }
    triggeredTurns.set(next, { event: row.event, turn })
    out.push(turn)
    index += 1
  }
  return out
}

const isRoutineMarker = (row: Row): row is Extract<Row, { kind: 'event' }> & { event: UserEvent } =>
  row.kind === 'event' && row.event.type === 'user_message' && row.event.source === 'routine'

export interface Persona {
  name: string
  color: string
  /** A `data:image/…` portrait, or absent for the personas that have none. */
  avatar?: string
  /** The silhouette her generated face wears, or absent to let her name pick one. */
  avatarShape?: string
  avatarTone?: number
  avatarFinish?: AvatarFinish
}

/** A persona no longer on the roster, who still owns the turns she ran. */
export const UNKNOWN_ACCENT = '#8a8f98'

/** Visible DM copy when a routine dies before it can publish an outcome. */
export function routineDidNotFinish(name?: string): string {
  const label = name?.trim()
  return `${label === undefined || label.length === 0 ? 'The routine' : label} didn't finish.`
}

function isStaleRoutineLeaseNote(text: string): boolean {
  return text.includes('ended without a recorded completion')
}

function withRoutineFailureNotice(turn: TurnRow, name: string | undefined): TurnRow {
  const text = routineDidNotFinish(name)
  if (turn.answer.some((reply) => reply.text === text) && turn.note?.kind !== 'error') return turn
  const reply: TurnReply = {
    kind: 'reply',
    key: `routine-fail:${turn.turnId}`,
    text,
    images: [],
    quoteSources: [],
  }
  const already = turn.answer.some((entry) => entry.text === text)
  return {
    ...turn,
    ...(turn.note?.kind === 'error' ? { note: undefined } : {}),
    ...(already ? {} : { answer: [...turn.answer, reply], tail: [...turn.tail, reply] }),
  }
}

/**
 * DM routine failures stay visible as one bubble. The raw provider dump and the
 * lease-recovery essay are the same fact twice, in red.
 */
function projectDmRoutineFailures(rows: readonly Row[]): Row[] {
  const stale = new Set<number>()
  const softened = new Map<number, TurnRow>()
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (
      row?.kind === 'event' &&
      row.event.type === 'system_note' &&
      row.event.kind === 'error' &&
      isStaleRoutineLeaseNote(row.event.text)
    ) {
      stale.add(index)
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const marker = rows[cursor]
        if (marker?.kind !== 'event' || marker.event.type !== 'user_message' || marker.event.source !== 'routine') {
          continue
        }
        const turn = rows[cursor + 1]
        if (turn?.kind === 'turn') {
          softened.set(cursor + 1, withRoutineFailureNotice(
            softened.get(cursor + 1) ?? turn,
            marker.event.routineName,
          ))
        }
        break
      }
      continue
    }
    const marker = rows[index]
    const turn = rows[index + 1]
    if (
      marker?.kind === 'event' &&
      marker.event.type === 'user_message' &&
      marker.event.source === 'routine' &&
      turn?.kind === 'turn' &&
      turn.note?.kind === 'error'
    ) {
      softened.set(index + 1, withRoutineFailureNotice(
        softened.get(index + 1) ?? turn,
        marker.event.routineName,
      ))
    }
  }
  if (stale.size === 0 && softened.size === 0) return rows as Row[]
  return rows.flatMap((row, index) => {
    if (stale.has(index)) return []
    return [softened.get(index) ?? row]
  })
}

/**
 * A bot id with no roster entry shows the raw id rather than an invented name.
 * That is the ordinary state of a deleted persona: the messages she wrote stay in
 * the transcript with her id on them, so this fallback is what renders them.
 */
export function personaOf(bots: BotConfig[], botId: string): Persona {
  const bot = bots.find((candidate) => candidate.id === botId)
  if (!bot) {
    return botId === SINGLE_CHAT_VOICE.id
      ? { name: SINGLE_CHAT_VOICE.name, color: UNKNOWN_ACCENT }
      : { name: botId, color: UNKNOWN_ACCENT }
  }
  return {
    name: bot.name,
    color: bot.color,
    avatar: bot.avatar,
    avatarShape: bot.avatarShape,
    avatarTone: bot.avatarTone,
    avatarFinish: bot.avatarFinish,
  }
}

/**
 * The ids a face stack may draw: only those the roster resolves. A face is a claim
 * about who is there, so an id with no persona behind it (a deleted one, or a roster
 * the room trimmed) draws nothing rather than a grey face seeded from the raw id.
 */
export function knownBotIds(bots: readonly BotConfig[], botIds: readonly string[]): string[] {
  return botIds.filter((botId) => bots.some((bot) => bot.id === botId))
}

/** The personas who have actually taken part in this transcript, once each. */
export function participantIds(thread: ThreadShape): string[] {
  const ids = new Set<string>()
  for (const event of thread.events) {
    if ('botId' in event && event.botId !== undefined) ids.add(event.botId)
  }
  for (const turn of thread.liveTurns) ids.add(turn.botId)
  return [...ids]
}

/** Personas whose first turn has started, including a turn that is still live. */
export function runtimeStartedBotIds(thread: Pick<ThreadShape, 'events' | 'liveTurns'>): string[] {
  const ids = new Set(thread.liveTurns.map((turn) => turn.botId))
  for (const event of thread.events) {
    if (event.type === 'bot_message' || event.type === 'turn_result') {
      ids.add(event.botId)
    } else if (
      event.type === 'system_note' &&
      event.kind !== 'info' &&
      event.turnId !== undefined &&
      event.botId !== undefined
    ) {
      ids.add(event.botId)
    }
  }
  return [...ids]
}

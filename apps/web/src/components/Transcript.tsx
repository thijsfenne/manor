import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type WheelEvent } from 'react'
import { clockLabel, dateDividers, isUserBubble, joinsBubbleAbove, revealTimeOf } from '@manor/client-runtime/date-dividers'
import { providerSwitches } from '@manor/client-runtime/provider-switches'
import { splitDeliveredFiles } from '@manor/client-runtime/dm-files'
import { HISTORY_PAGE_SIZE, historyAround, historyEnd, historyStart, newerHistoryKey, olderHistoryKey, pageStart } from '@manor/client-runtime/history-window'
import { quoteFromText } from '@manor/client-runtime/message-quotes'
import type { WorkAcceptanceOptions } from '@manor/client-runtime/commands'
import type { BubbleTint } from '@manor/client-runtime/avatar-bubble'
import { createPortal } from 'react-dom'
import { CellsIcon, GitBranchIcon } from '@hugeicons/core-free-icons'
import { isLostConnectionNote, isModelOnlyMessage, searchMatches, type BotConfig, type ChatKind, type EventImage, type FileAttachment, type MessageQuote, type MessageReply, type Project, type SkillConfig } from '@manor/contracts'
import { attachTimeReveal } from '../timeReveal'
import { turnChangedFiles } from '../changedFiles'
import { useLiveThread } from '../liveThread'
import {
  answerTextOf,
  dmLiveCard,
  endedQuietly,
  finishedSilent,
  goalReportEventId,
  onlyConsulted,
  personaOf,
  reactionTargetOf,
  rowHasQuoteSource,
  feedPlaceOf,
  foldsCard,
  projectThreadFeed,
  stackedConsultationMarkers,
  relayExchanges,
  relayMarkerAction,
  dmMemoryMarks,
  workCardInView,
  proposedFromSession,
  type RelayExchange,
  type Row,
  type SessionLink,
  type StackFront,
  type WorkHandoffRow,
  type ThreadState,
  type TurnRow as TurnRowState,
  type TurnConsultation,
  type TurnStanding,
  messageBrief,
  stackFront,
  threadSpacing,
  streamedMessages,
} from '../state'
import { chatSubagents, dmWorking, hasFold, hasStatus, isCompactNote, type ChatSubagent } from '../turnTrace'
import { endFace, turnFace } from '@manor/client-runtime/face-activity'
import { useFaceState } from '../useFaceState'
import { SubagentLaunchesContext, type SubagentLaunches } from '../subagentContext'
import { WakeNotices } from './SubagentRows'
import { Icon } from './Icon'
import { Badge } from './ui/Badge'
import { CardStack } from './CardStack'
import { SessionList } from './SessionList'
import { BotBubble, ClampedMessage, DM_BUBBLE, DM_CORNER, FileWriteFootnote, KickoffAttachments, ProjectFileWriteCard, RoutineLine, SystemLine, TurnHeader, UserBubble } from './Bubbles'
import { SelectionQuoteBar } from './SelectionQuoteBar'
import { QUIET_CHROME, TurnStatus } from './TurnStatus'
import { DmWorkingIndicator } from './DmWorkingIndicator'
import { AskAnswers } from './AskCard'
import type { DraftActions } from './OutboundDraftBubble'
import { OutboundDraftGroup } from './OutboundDraftGroup'
import { ChangedFiles } from './ChangedFiles'
import { DeliveredBlock, DeliveredFiles } from './DeliveredFiles'
import { ConnectCards } from './ConnectCards'
import { DesignChangeCards } from '../canvas/DesignChangeCards'
import { BOUNDS_ATTRIBUTE, BubbleActions, MessageFooter } from './MessageFooter'
import { ReactionBadge } from './Reactions'
import { TodoList } from './TodoList'
import { PinnedPlan, PlanDockProvider, usePlanDock } from './PinnedPlan'
import { useTopBarSlot } from './TopBar'
import { TurnActivity, type FoldToggle } from './TurnActivity'
import { RowArrivalsContext, arrivalKey, type RowArrivals } from './rowArrivals'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { INSTANT, POPOVER_CLOSING_SCALE, POPOVER_IN, POPOVER_OUT, POPOVER_PRE_SCALE, prefersReducedMotion } from '../motion'
import { BotStack } from './inbox/BotStack'
import { Avatar } from './Avatar'
import { accentStyle } from '../accent'
import { Popover } from './ui/Popover'
import { useDismiss } from './ui/useDismiss'
import type { WorkResultActions } from './WorkResultBody'
import { NotesLine } from './NotesLine'
import { WorkHandoffCard } from './WorkHandoffCard'
import { GoalCard, TrackDoor, TrackStep, type TrackControls } from './TrackRows'
import { Markdown } from './Markdown'
import { useBotMentions } from './mentionMarkdown'
import { useStableCallback } from '../useStableCallback'
import { quoteSourceOf } from '../quoteSelection'
import { scrollWithin } from './scrollWithin'
import { ProviderSwitchLine } from './ProviderSwitchLine'

const NO_CONSULTATION_MARKERS: ReadonlyMap<string, readonly TurnConsultation[]> = new Map()
const NO_EXCHANGES: ReadonlyMap<string, RelayExchange | null> = new Map()
const NO_OPEN_LISTS: ReadonlySet<string> = new Set()
const NO_FRONTS: ReadonlyMap<string, StackFront> = new Map()
const NO_CHANGED_FILES: ReturnType<typeof turnChangedFiles> = []
const NO_SUBAGENT_MAP: ReadonlyMap<string, ChatSubagent> = new Map()

/** Which consultation each turn still waits on: the peer of its last relay sent and not yet answered. A handoff expects no answer. */
function waitingOnByTurnOf(rows: readonly Row[]): Map<string, string> {
  const waiting = new Map<string, string>()
  for (const row of rows) {
    if (row.kind !== 'event' || row.event.type !== 'bot_relay') continue
    if (row.event.phase === 'sent' && row.event.handoff !== true) waiting.set(row.event.turnId, row.event.peerBotId)
    else waiting.delete(row.event.turnId)
  }
  return waiting
}

/** How far off the bottom still counts as "reading the latest". */
const BOTTOM_SLACK_PX = 48
const JUMP_DURATION_MS = 200
/** How long the short first frame stands before the rest of its page goes in above it: a frame, then this, so the frame is on screen first. */
const FILL_PAGE_DELAY_MS = 60
/**
 * How many older rows go in at once while the reader scrolls up. A whole page of replies
 * with code and tables blocks a frame for 100 ms; this few fit in one or two frames, and
 * the scroll event of each step brings the next until `OLDER_LEAD_SCREENS` stand above.
 */
const OLDER_STEP_ROWS = 4
const OLDER_LEAD_SCREENS = 2
/** How far above the scroller's top the first row must start for the rows drawn to count as covering the screen. */
const COVER_SPARE_PX = 40

/** A transcript row that draws something; an empty one is `empty:hidden` and has no box to measure. */
const DRAWN_ROW = '[data-transcript-row]:not(:empty)'
/** How far the first row drawn starts above the scroller's top: the history there is to scroll up into. */
function historyAbovePx(scroller: HTMLElement): number {
  // Not by `scrollHeight` alone: the column stretches, so it can exceed the scroller with few rows in it.
  if (scroller.scrollHeight <= scroller.clientHeight) return 0
  const first = scroller.querySelector(DRAWN_ROW)
  return first === null ? 0 : scroller.getBoundingClientRect().top - first.getBoundingClientRect().top
}
/** Whether the rows drawn reach past the top of the scroller, so rows that go in above them stay out of view. */
const coversScreen = (scroller: HTMLElement) => historyAbovePx(scroller) >= COVER_SPARE_PX
/** How long a message found from the palette stays marked; matches `search-hit` in styles.css. */
const SEARCH_HIT_MS = 1500
/** The CSS highlight find in thread marks its words with; styled as `::highlight(thread-find)` in styles.css. */
const FIND_HIGHLIGHT = 'thread-find'

/** Which transcript's find marks are up: the highlight registry is one per page, so only its owner takes them down. */
let findMarksOwner: object | null = null
/** A message's own element by event id: a quote source, or a reply inside a turn's trace. */
const messageElement = (scroller: HTMLElement | null | undefined, eventId: string) =>
  scroller?.querySelector<HTMLElement>(`[data-quote-event-id="${CSS.escape(eventId)}"], [data-message-ids~="${CSS.escape(eventId)}"]`) ?? null

/** A row by its key; in a project thread also a card in its stack, or the Session list row that stands for it. */
const rowElement = (scroller: HTMLElement | null | undefined, rowKey: string) =>
  scroller?.querySelector<HTMLElement>(`[data-transcript-row="${CSS.escape(rowKey)}"]`) ??
  scroller?.querySelector<HTMLElement>(`[data-stack-card="${CSS.escape(rowKey)}"]`) ??
  scroller?.querySelector<HTMLElement>(`[data-session-cards~="${CSS.escape(rowKey)}"]`) ?? null

/** What a chat's find bar asks of its transcript, through `findRef`. */
export interface TranscriptFind {
  /**
   * Scrolls to the message and marks `words` in it. A message outside the rendered page
   * opens a page around it, not the history between it and the newest messages. False
   * when this thread draws no row for the message.
   */
  show(eventId: string, words: readonly string[]): boolean
  /** Takes the marks away. */
  clear(): void
}
/** A message only the model reads, with nothing Manor says under it: its row would draw nothing. */
const isUnseenUserRow = (row: Extract<Row, { kind: 'event' }>): boolean =>
  row.event.type === 'user_message' && row.event.source === undefined && row.confirmTasks === undefined &&
  isModelOnlyMessage(row.event) && (row.hints?.length ?? 0) === 0
  && (row.forwards?.length ?? 0) === 0 && row.event.forwardedFrom === undefined

/** Consultation markers annotate the conversation, so they sit close to what they annotate. */
const isRelayRow = (row: Row | undefined): boolean => row?.kind === 'event' && row.event.type === 'bot_relay'

/** Pulls a relay marker toward its neighbours; the column's own gap (32 or 24px) stays for every other pair. */
function relaySpacing(row: Row, previous: Row | undefined, panel: boolean): string {
  if (isRelayRow(row)) {
    if (isRelayRow(previous)) return panel ? ' -mt-[24px]' : ' -mt-[32px]'
    return panel ? ' -mt-[16px]' : ' -mt-[24px]'
  }
  if (isRelayRow(previous)) return panel ? ' -mt-[14px]' : ' -mt-[20px]'
  return ''
}

/**
 * A project thread's rhythm against the feed gap (32px, 24px in a panel): the user's own
 * message, like any row under a reply, sits 16px lower. The reply's hung actions need that
 * room; see `threadSpacing`.
 */
const threadRhythm = (row: Row, previous: Row | undefined): string => threadSpacing(row, previous) === 'beat' ? ' mt-4' : ''

function DateSeparator({ label }: { label: string }) {
  return <div className="text-center text-[12px] text-dim">{label}</div>
}

/** In a DM: the time a swipe to the left shows beside a bubble, at the column's right edge (`timeReveal.ts`). */
function RevealTime({ time }: { time: string | undefined }) {
  return time === undefined ? null : <span aria-hidden className="time-reveal-time">{time}</span>
}

/** What `revealEvent` points at, a message by event id or a row by its key. */
export type TranscriptReveal = { id: number } & ({ eventId: string } | { rowKey: string } | { report: true })

interface TranscriptProps {
  rows: Row[]
  bots: BotConfig[]
  /** Full roster for historical attribution when a Single chat hides personas. */
  identityBots?: BotConfig[]
  skills: SkillConfig[]
  hasSnapshot: boolean
  /** Every path this chat's project can show, which is what places a changed file. */
  repoFiles?: string[]
  /** Absent where this chat has no files panel; a turn's files are then inert names. */
  onOpenFile?: (panelPath: string) => void
  /** Opens one helper's view from its card in a turn, by launch call id. */
  onOpenSubagents?: (toolCallId: string) => void
  /**
   * A subagent view lies over this transcript. Underneath it the thread keeps its place
   * and its folds, and coming back lands where it was left.
   */
  held?: boolean
  /** Stands above the first row and scrolls with the thread. */
  leading?: ReactNode
  /** The row of an isolated Session's first brief, which names the branch above itself. */
  isolation?: { rowKey: string; branch: string }
  /** In a project thread: the DM bot behind each brief row she wrote, by row key. */
  briefBots?: ReadonlyMap<string, BotConfig>
  /** The role a helper was given, shown muted at the top of its task card. */
  taskRole?: string
  /**
   * Where this transcript is being read. The stage centres a 780px column inside a
   * scroller that spans the window and leaves room for the composer's fade; a panel
   * is already a narrow card with its own padding, and the stage's measurements read
   * there as one wide margin and a gap at the top nothing fills.
   */
  variant?: 'stage' | 'panel'
  /**
   * Reads at the side chat's 14px instead of the stage's 15px. Sessions set it, so a
   * work room is denser than a conversation; DMs and the project thread keep 15.
   */
  denseText?: boolean
  /** What an empty thread says. The stage's line is about mentioning a bot. */
  emptyNote?: ReactNode
  /** Accepts the proposal. The new Session is listed; Accept never opens it. */
  onAcceptWork?: (handoffId: string, options: WorkAcceptanceOptions) => Promise<unknown> | void
  /** Rejects the proposal without creating a Track. */
  onRejectWork?: (handoffId: string) => void
  /** What a Track's goal card and its last step act through. */
  trackControls?: TrackControls
  /** Opens a Session with its diff beside it, from a ready card's file count. */
  onOpenDiff?: (chatId: string) => void
  /** Confirm and Request changes on a Session's result card in the briefing chat. */
  resultActions?: WorkResultActions
  /** Absent outside DMs and groups, where message targeting is not offered. */
  onReply?: (reply: MessageReply) => void
  /** Sets or takes off the user's reaction on a bot's message. DMs only. */
  onReact?: (eventId: string, emoji: string | null) => void
  /** Stages selected visible text without changing who the next message reaches. */
  onQuote?: (quote: MessageQuote) => void
  /** Stages selected visible text in the side chat and opens its panel. */
  onAddToSideChat?: (quote: MessageQuote) => void
  connected?: boolean
  draftActions?: DraftActions
  /**
   * A DM, which reads as a chat: replies are bubbles that appear only once whole, and
   * one working indicator at the foot stands in for everything the bot is doing.
   */
  bubbleReplies?: boolean
  /** The DM's persona, whose face the working indicator wears before any turn exists. */
  dmBotId?: string
  /** Chats with a turn running, so a DM waits on a colleague only while she is still at it. */
  runningChatIds?: ReadonlySet<string>
  /** A DM fills the user's own bubbles with the colour of the face they are talking to. */
  userBubbleTint?: BubbleTint
  /** The other person's bubbles in a DM two people write in. */
  otherBubbleTint?: BubbleTint
  /** False for a bare session, whose model is not presented as a named persona. */
  showSpeakers?: boolean
  /** True in a room with several personas, where a sent quote names its author. */
  quoteAuthors?: boolean
  /**
   * Set in a project thread: replies speak as the project, Session cards change shape
   * as their Session moves, and a finished turn's chrome shows on hover or focus.
   */
  threadProject?: Project
  /**
   * Set in a Session: a turn's plan stands at its end instead of inside its trace, and
   * stays in view above the composer while the turn runs.
   */
  pinPlan?: boolean
  /** Opens another chat by id: a relay marker's pair thread, an accepted Work card's thread, or a forward's Session. */
  onOpenRelay?: (chatId: string) => void
  /** Opens a Session at its lead's report, from its result card's Open report. */
  onOpenReport?: (chatId: string) => void
  /** In a Session: the project whose thread sent the user's messages on here, named over them. */
  forwardSource?: string
  /** Standing pair threads span days and make those boundaries explicit. */
  showDates?: boolean
  /** The chat's kind, which decides whether a provider switch draws its line. Absent draws none. */
  chatKind?: ChatKind
  /**
   * Filled with a function that scrolls a row into view by key, loading older history
   * when it is not shown yet. `focus` is a selector inside the row to focus instead of it.
   */
  revealRef?: MutableRefObject<((rowKey: string, focus?: string) => void) | null>
  /**
   * A message to bring into view once its row exists, flashed for a moment so the eye
   * lands on it. The ⌘K palette picks a message; the sessions overview picks a row by
   * key, such as a proposal card; a result card's Open report picks the Session's
   * report (`goalReportEventId`). Each new `id` reveals once, loading older history
   * first when the target is above the rendered page; `onEventRevealed` hears that it
   * happened, or that the target is not in this thread.
   */
  revealEvent?: TranscriptReveal | null
  onEventRevealed?: (id: number) => void
  /** Filled with what the chat's find bar steers this transcript by. */
  findRef?: MutableRefObject<TranscriptFind | null>
  /** The bar over the composer always stands, as a Session's own result does, so the thread ends above it. */
  workBarStands?: boolean
  /** Filled with a call that puts a followed thread back at its bottom at once, for a change the parent makes before paint. */
  repinRef?: MutableRefObject<(() => void) | null>
  /**
   * Hears which open Session cards show in the visible part of the thread, by row key,
   * whenever that changes. The pill above the composer goes while all are.
   */
  onWorkCardsInView?: (keys: ReadonlySet<string>) => void
}

/** Whether a subagent view lies over this transcript, read when a turn settles under it. */
const TranscriptHeld = createContext(false)

/**
 * The stage's transcript over the live thread. The pane reads the quiet workspace, so
 * a streamed text frame renders this, its rows and the turn that grew, not the pane.
 */
export function LiveTranscript({ chatId, liveRows, ...props }: Omit<TranscriptProps, 'rows'> & {
  chatId: string
  /** The pane's row pipeline, run over the live thread. */
  liveRows: (thread: ThreadState) => Row[]
}) {
  const thread = useLiveThread(chatId)
  return <Transcript {...props} rows={liveRows(thread)} />
}

export function Transcript({
  rows,
  bots,
  identityBots = bots,
  skills,
  hasSnapshot,
  repoFiles,
  onOpenFile,
  onOpenSubagents,
  held = false,
  leading,
  isolation,
  briefBots,
  taskRole,
  variant = 'stage',
  denseText = false,
  emptyNote,
  onAcceptWork,
  onRejectWork,
  trackControls,
  onOpenDiff,
  resultActions,
  onReply,
  onReact,
  onQuote,
  onAddToSideChat,
  connected = true,
  draftActions,
  bubbleReplies = false,
  dmBotId,
  runningChatIds,
  userBubbleTint,
  otherBubbleTint,
  showSpeakers,
  quoteAuthors = false,
  threadProject,
  pinPlan = false,
  onOpenRelay,
  onOpenReport,
  forwardSource,
  showDates = false,
  chatKind,
  revealRef,
  revealEvent,
  onEventRevealed,
  findRef,
  repinRef,
  onWorkCardsInView,
  workBarStands = false,
}: TranscriptProps) {
  const headerInBar = useTopBarSlot() !== null
  const scrollerRef = useRef<HTMLDivElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const planDock = usePlanDock(stageRef)
  const jumpFrameRef = useRef<number | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  // The same fact as the state above, for a callback that must not resubscribe
  // every time it changes.
  const atBottomRef = useRef(true)
  const heldRef = useRef(held)
  useLayoutEffect(() => {
    heldRef.current = held
  }, [held])
  // In a DM, memory writes are reached through the notepad on a reply bubble only.
  const memoryMarks = bubbleReplies ? dmMemoryMarks(rows) : undefined
  const exchanges = bubbleReplies && onOpenRelay !== undefined ? relayExchanges(rows) : NO_EXCHANGES
  const consultationMarkers = bubbleReplies && onOpenRelay !== undefined ? stackedConsultationMarkers(rows, exchanges) : NO_CONSULTATION_MARKERS
  // A DM's answer after background work speaks for itself, so the wake that prompted it gets
  // no row. Nor do words to the model alone, so the bubbles around them still join.
  // A project thread draws its feed; `rows` stays whole, so a jump to what the feed leaves out finds its place.
  const inThread = threadProject !== undefined
  const visibleRows = (inThread ? projectThreadFeed(rows) : rows).filter((row) => row.kind === 'event'
    ? consultationMarkers.get(row.event.id)?.length !== 0 && exchanges.get(row.event.id) !== null && !isUnseenUserRow(row) && !(bubbleReplies && row.event.type === 'user_message' && row.event.source === 'background_wake')
    : !(bubbleReplies && row.kind === 'turn' && (onlyConsulted(row) || endedQuietly(row))))
  // The page's first row. Unset for the short first frame, which holds only the newest
  // rows that fill the screen, so rows that arrive after the mount still start short.
  const [firstKey, setFirstKey] = useState<string>()
  /** The last rendered row while a jump holds the page away from the newest rows; undefined follows the thread. */
  const [lastKey, setLastKey] = useState<string>()
  const arrivals = useRef<RowArrivals>({ ready: false, known: new Set() })
  useEffect(() => {
    if (!hasSnapshot) return
    const current = arrivals.current
    if (current.ready && current.known.size === rows.length && rows.every((row) => current.known.has(arrivalKey(row)))) return
    arrivals.current = { ready: true, known: new Set(rows.map(arrivalKey)) }
  }, [rows, hasSnapshot])
  const [quoteAction, setQuoteAction] = useState<{ quote: MessageQuote; left: number; top: number } | null>(null)
  const prependAnchor = useRef<{ element: Element; top: number } | null>(null)
  // The memoised rows get handlers that keep one identity while the props behind them change.
  const stableOpenFile = useStableCallback((path: string) => onOpenFile?.(path))
  const stableOpenChat = useStableCallback((chatId: string) => onOpenRelay?.(chatId))
  const stableOpenSubagents = useStableCallback((toolCallId: string) => onOpenSubagents?.(toolCallId))
  const stableReply = useStableCallback((reply: MessageReply) => onReply?.(reply))
  const stableReact = useStableCallback((eventId: string, emoji: string | null) => onReact?.(eventId, emoji))
  // A wake's notice rows find the helper they report on here.
  const launchedSubagents = chatSubagents(rows)
  const subagentLaunches: SubagentLaunches = {
    byCallId: launchedSubagents.length === 0
      ? NO_SUBAGENT_MAP
      : new Map(launchedSubagents.flatMap((subagent) => subagent.step.toolCallId === undefined ? [] : [[subagent.step.toolCallId, subagent] as const])),
    open: onOpenSubagents === undefined ? undefined : stableOpenSubagents,
  }
  const waitingOnByTurn = waitingOnByTurnOf(rows)
  // The Session lists of a project thread that show their folded finished rows too, and its open card stacks.
  const [openLists, setOpenLists] = useState<ReadonlySet<string>>(NO_OPEN_LISTS)
  const openList = (key: string) => setOpenLists((current) => new Set(current).add(key))
  const closeList = (key: string) => setOpenLists((current) => new Set([...current].filter((open) => open !== key)))
  /** The card in front of each closed stack the user browsed, by the stack's row key. */
  const [fronts, setFronts] = useState<ReadonlyMap<string, StackFront>>(NO_FRONTS)
  const bringToFront = (key: string, front: StackFront) => setFronts((current) => new Map(current).set(key, front))
  /** Where the row a jump is after draws, for a project thread also one its feed leaves out. */
  const placeOf = (holds: (row: Row) => boolean): number =>
    inThread ? feedPlaceOf(visibleRows, rows, holds) : visibleRows.findIndex(holds)
  /** Brings what a jump lands on into view: its Session in a folded list, its card in a closed stack. True when the reveal must wait a frame for it to mount. */
  const unfoldAt = (index: number, rowKey: string): boolean => {
    const row = visibleRows[index]
    if (row?.kind === 'card_stack') {
      const place = row.cards.findIndex(({ key }) => key === rowKey)
      if (place === -1 || openLists.has(row.key) || place === stackFront(row.cards, fronts.get(row.key))) return false
      bringToFront(row.key, { key: rowKey, place })
      return true
    }
    if (row?.kind !== 'session_list' || openLists.has(row.key) || !foldsCard(row, rowKey)) return false
    openList(row.key)
    return true
  }
  const firstFrame = firstKey === undefined
  const newestPageStart = historyStart(visibleRows, undefined)
  const start = pageStart(visibleRows, firstKey)
  const bounded = historyEnd(visibleRows, lastKey)
  // A first row that went away puts the start back at the newest page; the end then follows it there.
  const end = bounded > start ? bounded : visibleRows.length
  /** The page ends before the newest row: the reader jumped back, and the bottom is not the latest. */
  const detached = end < visibleRows.length
  const pageRows = visibleRows.slice(start, end)
  const dateLabels = dateDividers(pageRows, bubbleReplies ? 'gaps' : showDates ? 'days' : 'off')
  const switches = providerSwitches(visibleRows, chatKind)
  // The same speaker again stands at the bubble gap, as one reply's beats do.
  const joined = pageRows.map((row, index) => joinsBubbleAbove(row, pageRows[index - 1], dateLabels[index], bubbleReplies))
  const working = bubbleReplies ? dmWorking(rows, runningChatIds) : undefined
  const workingPersona = working === undefined
    ? undefined
    : personaOf(bots, working.kind === 'turn' ? working.turn.botId : working.kind === 'consult' ? working.botId : dmBotId ?? 'unknown')

  /** Remembers where the first row stands, so rows that go in above it leave it in place. */
  const holdFirstRow = () => {
    // The content itself: a newly preceding user bubble can change its compact margin,
    // and the first date separator may disappear after the rows above arrive.
    const element = scrollerRef.current?.querySelector(DRAWN_ROW)?.firstElementChild
    if (element) prependAnchor.current = { element, top: element.getBoundingClientRect().top }
  }
  /** Ends the short first frame with the whole newest page. A page the reader moved meanwhile stays. */
  const fillPage = () => setFirstKey((current) => current ?? visibleRows[newestPageStart]?.key)
  /** Puts the `count` rows before this page in above it; the rows on screen stay where they are. */
  const addOlderRows = (count: number) => {
    if (start === 0 || prependAnchor.current) return
    holdFirstRow()
    setFirstKey(olderHistoryKey(visibleRows, start, count))
  }

  useLayoutEffect(() => {
    // Keep the oldest rendered key stable when new replies arrive at the end.
    if (!firstFrame) setFirstKey(visibleRows[start]?.key)
    const scroller = scrollerRef.current
    if (!scroller) return
    const anchor = prependAnchor.current
    prependAnchor.current = null
    // Rows that went in above a thread at its bottom leave every row where it was once
    // the bottom is the bottom again. Anywhere else the held row goes back to its place.
    if (atBottomRef.current && !heldRef.current) scroller.scrollTop = scroller.scrollHeight
    else if (anchor) {
      const added = anchor.element.getBoundingClientRect().top - anchor.top
      scroller.scrollTop += added
      // Rows that draw nothing, such as failed turns in a DM, bring no scroll event for the
      // next step. A whole page follows, or a reader at the top would be stuck there.
      if (added === 0) addOlderRows(HISTORY_PAGE_SIZE)
    }
    // A first frame that came out short of the screen takes the whole page before it is
    // drawn, so the rest never arrives in view.
    if (firstFrame && hasSnapshot && !detached && start > newestPageStart && scroller.clientHeight > 0 && !coversScreen(scroller)) fillPage()
    // A reader at the newest rows always has a screen of history above to scroll up into,
    // also when the thread opened on a short stretch and its page is only a few rows.
    // Scrolling up from there loads the rest (`handleScroll`).
    else if (!firstFrame && hasSnapshot && !detached && start > 0 && atBottomRef.current && !heldRef.current && scroller.clientHeight > 0 && historyAbovePx(scroller) < scroller.clientHeight) addOlderRows(HISTORY_PAGE_SIZE)
  }, [visibleRows, start, firstFrame, hasSnapshot, detached])

  const loadOlder = () => {
    if (start === 0 || prependAnchor.current) return
    setPinned(false)
    addOlderRows(OLDER_STEP_ROWS)
  }
  /** The page below a jumped-to page; appended rows leave the scroll position where it is. */
  const loadNewer = () => {
    if (detached) setLastKey(newerHistoryKey(visibleRows, end))
  }

  const setPinned = (next: boolean) => {
    atBottomRef.current = next
    setAtBottom(next)
  }

  // Follow new content only while the user is already at the bottom, so reading
  // back through the thread is never yanked away by an incoming delta.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    // The ref, not the state: a wheel that let go a moment ago may not have rendered yet.
    if (!scroller || !atBottomRef.current || held) return
    scroller.scrollTop = scroller.scrollHeight
  }, [rows])

  useLayoutEffect(() => {
    if (repinRef === undefined) return
    repinRef.current = () => {
      const scroller = scrollerRef.current
      if (scroller && atBottomRef.current && !heldRef.current) scroller.scrollTop = scroller.scrollHeight
    }
    return () => { repinRef.current = null }
  }, [repinRef])

  // Once the short first frame has been drawn, the rest of its page goes in above it.
  useEffect(() => {
    if (!firstFrame || detached || !hasSnapshot || visibleRows.length === 0) return
    if (start <= newestPageStart) {
      fillPage()
      return
    }
    if (typeof requestAnimationFrame !== 'function') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        holdFirstRow()
        fillPage()
      }, FILL_PAGE_DELAY_MS)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [firstFrame, hasSnapshot, visibleRows, start, detached])

  // Which open Session cards show, measured against the part of the thread the header,
  // the composer and the bar above it leave visible. Rows rendered above the page are
  // not in the DOM and so count as out of view, which is what brings up the pill.
  const cardsInViewRef = useRef<ReadonlySet<string> | null>(null)
  const cardsFrameRef = useRef<number | null>(null)
  const measureWorkCards = useStableCallback(() => {
    const scroller = scrollerRef.current
    const report = onWorkCardsInView
    if (!scroller || report === undefined) return
    const cards = scroller.querySelectorAll<HTMLElement>('[data-work-card]')
    if (cards.length === 0) {
      if (cardsInViewRef.current !== null && cardsInViewRef.current.size === 0) return
      const empty = new Set<string>()
      cardsInViewRef.current = empty
      report(empty)
      return
    }
    const box = scroller.getBoundingClientRect()
    const stage = getComputedStyle(scroller)
    const covered = (parseFloat(stage.getPropertyValue('--composer-dock')) || 0) + (parseFloat(stage.getPropertyValue('--work-dock')) || 0)
    const shown = new Set<string>()
    for (const card of cards) {
      // The card's top scroll margin is the header floating over the thread.
      const header = parseFloat(getComputedStyle(card).scrollMarginTop) || 0
      if (workCardInView(card.getBoundingClientRect(), { top: box.top + header, bottom: box.bottom - covered })) {
        shown.add(card.dataset.workCard!)
        for (const key of card.closest<HTMLElement>('[data-stacked-cards]')?.dataset.stackedCards?.split(' ') ?? []) shown.add(key)
      }
    }
    const previous = cardsInViewRef.current
    if (previous !== null && previous.size === shown.size && [...shown].every((key) => previous.has(key))) return
    cardsInViewRef.current = shown
    report(shown)
  })
  const scheduleWorkCards = () => {
    if (cardsFrameRef.current !== null) return
    cardsFrameRef.current = requestAnimationFrame(() => {
      cardsFrameRef.current = null
      measureWorkCards()
    })
  }
  // Before paint, so a thread opening on a card never flashes the pill.
  useLayoutEffect(measureWorkCards, [pageRows, measureWorkCards])
  useEffect(() => () => {
    if (cardsFrameRef.current !== null) cancelAnimationFrame(cardsFrameRef.current)
  }, [])

  // A shrinking viewport does not move `scrollTop`: it raises the maximum instead,
  // so a composer growing under the thread slides the newest message down behind
  // its own top edge without a single row changing. Re-pin on every height change —
  // a taller draft, an attached image, a resized window — and only for a reader who
  // had not already scrolled up.
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const observer = new ResizeObserver(() => {
      scheduleWorkCards()
      planDock.measure()
      if (!atBottomRef.current || heldRef.current) return
      scroller.scrollTop = scroller.scrollHeight
    })
    observer.observe(scroller)
    // The stage pads by the composer floating over it, so a taller draft grows the
    // column instead of shrinking the scroller. Border box, because padding is the
    // part that changes.
    if (columnRef.current) observer.observe(columnRef.current, { box: 'border-box' })
    return () => observer.disconnect()
  }, [])

  useEffect(
    () => () => {
      if (jumpFrameRef.current !== null) cancelAnimationFrame(jumpFrameRef.current)
    },
    [],
  )

  /** Where the last scroll left the thread, so the end moving away is told from the reader moving up. */
  const lastScrollTop = useRef(0)
  /** `follow` off measures the bottom without chasing it, as coming back from a subagent view does. */
  const handleScroll = (follow = true) => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
    // A pin's own scroll event lands a frame later, measured against a composer or a
    // Session bar that has since grown and that the observer has not caught up with.
    // The reader did not move up, so the thread follows instead of letting go.
    const endMovedAway = follow && atBottomRef.current && scroller.scrollTop >= lastScrollTop.current
    // Any move up by the reader lets go at once, inside the slack too: a streaming reply
    // grows every frame and would otherwise pull them straight back down. Content that
    // shrinks under a pinned thread also lowers `scrollTop`, but leaves it at the bottom.
    const readerMovedUp = follow && scroller.scrollTop < lastScrollTop.current - 1 && distance > 1
    lastScrollTop.current = scroller.scrollTop
    if (distance > BOTTOM_SLACK_PX && endMovedAway && !heldRef.current) scroller.scrollTop = scroller.scrollHeight
    // The bottom of a jumped-to page is not the latest, so it never pins. A thread that
    // let go takes reaching the bottom itself to follow again, not just the slack.
    else setPinned(!readerMovedUp && distance <= (atBottomRef.current ? BOTTOM_SLACK_PX : 1) && !detached)
    // Ahead of the reader, so a fast scroll up finds the older rows already there instead
    // of stopping dead at the top while they mount. A page goes in the same way downwards
    // on a jumped-to page.
    if (scroller.scrollTop < Math.max(160, scroller.clientHeight * OLDER_LEAD_SCREENS) && !atBottomRef.current) loadOlder()
    if (distance < Math.max(160, scroller.clientHeight)) loadNewer()
    setQuoteAction(null)
    scheduleWorkCards()
    planDock.measure()
  }

  /**
   * A wheel turned upwards lets go at input time. Its scroll event only follows a frame
   * later, and a streaming reply's next pin could land first and undo the move. A wheel
   * that a nested pane (a tool's output) scrolls itself leaves the thread following.
   */
  const releaseOnWheel = (event: WheelEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current
    const target = event.target
    // A portal a row opened (the file viewer) passes its wheel up the React tree too. A
    // sideways swipe the DM's time reveal took (`timeReveal.ts`) scrolled nothing.
    if (event.defaultPrevented || event.deltaY >= 0 || !scroller || scroller.scrollTop <= 0 || !(target instanceof Element) || !scroller.contains(target)) return
    for (let node: Element | null = target; node !== null && node !== scroller; node = node.parentElement) {
      if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return
    }
    if (jumpFrameRef.current !== null) {
      cancelAnimationFrame(jumpFrameRef.current)
      jumpFrameRef.current = null
    }
    setPinned(false)
  }

  // A DM shows its times on a two-finger swipe to the left.
  useEffect(() => {
    const scroller = scrollerRef.current
    const column = columnRef.current
    if (!bubbleReplies || scroller === null || column === null) return
    return attachTimeReveal(scroller, column)
  }, [bubbleReplies])

  // Back from a subagent view the scroll position stands, whichever way it was opened;
  // only whether it is still the bottom is measured afresh.
  const wasHeld = useRef(held)
  useLayoutEffect(() => {
    if (wasHeld.current && !held) handleScroll(false)
    wasHeld.current = held
  }, [held])

  const stageSelection = useStableCallback(() => {
    if (onQuote === undefined && onAddToSideChat === undefined) return
    const selection = window.getSelection()
    if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) {
      setQuoteAction(null)
      return
    }
    const range = selection.getRangeAt(0)
    const source = quoteSourceOf(
      range,
      (text) => text.parentElement?.closest<HTMLElement>('[data-quote-event-id]') ?? null,
      // What the browser leaves out of the selected text: unselectable chrome, and chrome
      // that focus mode or a fold does not draw.
      (text) => text.parentElement !== null
        // Optional call: WebKit before Safari 17.4 has no `checkVisibility`.
        && text.parentElement.checkVisibility?.({ visibilityProperty: true }) !== false
        && getComputedStyle(text.parentElement).userSelect !== 'none',
    )
    // An inert chat lies under a modal; nothing in it is there to quote.
    if (source === null || !scrollerRef.current?.contains(source) || source.closest('[inert]') !== null) {
      setQuoteAction(null)
      return
    }
    const quote = quoteFromText(
      source.dataset.quoteEventId ?? '',
      selection.toString(),
      source.dataset.quoteBotId,
    )
    if (quote === undefined) {
      setQuoteAction(null)
      return
    }
    const box = range.getBoundingClientRect()
    setQuoteAction({
      quote,
      left: Math.max(12, Math.min(box.left + box.width / 2, window.innerWidth - 12)),
      top: Math.max(12, box.top - 8),
    })
  })

  // A selection made with the pointer is staged when the button is let go, wherever that
  // is: a drag past the end of a message often ends on the composer or outside the chat.
  // Only a press that began in this chat arms it, so a click elsewhere stages nothing.
  const armRelease = () => scrollerRef.current?.ownerDocument.addEventListener('pointerup', stageSelection, { once: true })

  // The bar lasts only as long as its selection does, and goes as soon as focus or a press
  // lands outside the chat: a modal, a popover or another pane taking over. It comes back
  // only from a new selection in the chat.
  const quoteShown = quoteAction !== null
  useEffect(() => {
    const page = scrollerRef.current?.ownerDocument
    if (!quoteShown || page === undefined) return
    const elsewhere = (event: Event) => {
      const target = event.target
      if (target instanceof Element && (scrollerRef.current?.contains(target) || target.closest('[data-quote-action]') !== null)) return
      setQuoteAction(null)
    }
    page.addEventListener('selectionchange', stageSelection)
    page.addEventListener('focusin', elsewhere)
    page.addEventListener('pointerdown', elsewhere, true)
    return () => {
      page.removeEventListener('selectionchange', stageSelection)
      page.removeEventListener('focusin', elsewhere)
      page.removeEventListener('pointerdown', elsewhere, true)
    }
  }, [quoteShown, stageSelection])

  // A target above the rendered page opens with a page of context before it, so it
  // can centre instead of sitting at the top under the header, and the scroll does
  // not fire `loadOlder` mid-flight. Unpinning keeps the bottom follow from undoing it.
  const showThenReveal = (index: number, reveal: () => void) => {
    if (index < 0 || (index >= start && index < end)) {
      reveal()
      return
    }
    setPinned(false)
    // Below a jumped-to page the page runs on to the newest row again, from a page above the target.
    if (index >= end) setLastKey(undefined)
    setFirstKey(olderHistoryKey(visibleRows, index))
    requestAnimationFrame(() => requestAnimationFrame(reveal))
  }

  /** The running flash, ended by the next pick so its timer cannot cut the new flash short. */
  const flash = useRef<{ target: HTMLElement; timer: number } | null>(null)
  const endFlash = () => {
    if (flash.current === null) return
    window.clearTimeout(flash.current.timer)
    flash.current.target.removeAttribute('data-search-hit')
    flash.current = null
  }
  /** Washes the landed message for SEARCH_HIT_MS, restarting the wash when it is already running. */
  const flashTarget = (target: HTMLElement) => {
    endFlash()
    void target.offsetWidth
    target.setAttribute('data-search-hit', '')
    flash.current = { target, timer: window.setTimeout(endFlash, SEARCH_HIT_MS) }
  }
  useEffect(() => endFlash, [])

  const openQuoteSource = (eventId: string) => {
    const selector = `[data-quote-event-id="${CSS.escape(eventId)}"]`
    const index = placeOf((row) => rowHasQuoteSource(row, eventId))
    const reveal = () => {
      const scroller = scrollerRef.current
      const source = scroller?.querySelector<HTMLElement>(selector) ?? rowElement(scroller, visibleRows[index]?.key ?? '')
      if (scroller === null || source === null || source === undefined) return
      scrollWithin(scroller, source, { block: 'center', behavior: 'smooth' })
      source.focus({ preventScroll: true })
      flashTarget(source)
    }
    showThenReveal(index, reveal)
  }
  // Quote navigation closes over the loaded page, so it would otherwise change with every row.
  const stableOpenQuoteSource = useStableCallback((eventId: string) => openQuoteSource(eventId))
  // A steering message inside a running turn draws exactly like a top-level one.
  const renderInlineUser = (row: Extract<Row, { kind: 'event' }>) => (
    <EventRow
      row={row}
      bots={bots}
      skills={skills}
      {...(threadProject === undefined ? {} : { threadProject })}
      {...(userBubbleTint === undefined ? {} : { userBubbleTint })}
      {...(otherBubbleTint === undefined ? {} : { otherBubbleTint })}
      dm={bubbleReplies}
      quoteAuthors={quoteAuthors}
      {...(onOpenRelay === undefined ? {} : { onOpenRelay: stableOpenChat })}
      {...(forwardSource === undefined ? {} : { forwardSource })}
      onOpenQuoteSource={stableOpenQuoteSource}
    />
  )

  const revealRow = (rowKey: string, focus?: string) => {
    const reveal = () => {
      const scroller = scrollerRef.current
      const row = rowElement(scroller, rowKey)
      if (scroller === null || row === null) return
      // The target's scroll margins stand for the header and the composer floating over
      // the thread, so it centres in the part that is actually visible.
      const target = row.querySelector<HTMLElement>('[data-reveal-target]') ?? row
      const reduceMotion = prefersReducedMotion()
      // Leaving the bottom on purpose: unpinned, a card that grows as it opens (Request
      // changes from the bar) is not pulled back down by the follow-the-latest observer.
      setPinned(false)
      scrollWithin(scroller, target, { block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' })
      const field = focus === undefined ? null : row.querySelector<HTMLElement>(focus)
      ;(field ?? target).focus({ preventScroll: true })
    }
    const index = placeOf((row) => row.key === rowKey)
    showThenReveal(index, unfoldAt(index, rowKey) ? () => requestAnimationFrame(() => requestAnimationFrame(reveal)) : reveal)
  }
  useEffect(() => {
    if (revealRef === undefined) return
    revealRef.current = revealRow
    return () => { revealRef.current = null }
  })

  const revealedEvent = useRef<number | null>(null)
  // The turn whose folded work Open report opens, so a report written before the call shows.
  const [openTrace, setOpenTrace] = useState<{ key: string; id: number } | null>(null)
  useEffect(() => {
    if (revealEvent === undefined || revealEvent === null || !hasSnapshot) return
    if (revealedEvent.current === revealEvent.id) return
    revealedEvent.current = revealEvent.id
    const { id } = revealEvent
    const eventId = 'eventId' in revealEvent ? revealEvent.eventId : 'report' in revealEvent ? goalReportEventId(visibleRows) : undefined
    const index = 'rowKey' in revealEvent
      ? placeOf((row) => row.key === revealEvent.rowKey)
      : eventId === undefined ? -1 : placeOf((row) => rowHasQuoteSource(row, eventId))
    if (index < 0) {
      onEventRevealed?.(id)
      return
    }
    if ('report' in revealEvent) setOpenTrace({ key: visibleRows[index]!.key, id })
    if ('rowKey' in revealEvent) unfoldAt(index, revealEvent.rowKey)
    const reveal = () => {
      const scroller = scrollerRef.current
      // Its own row, or the one it lands on when the feed leaves it out.
      const row = ('rowKey' in revealEvent ? rowElement(scroller, revealEvent.rowKey) : null) ?? rowElement(scroller, visibleRows[index]?.key ?? '')
      // The message itself when it is drawn; its row when it sits folded inside a turn's work.
      // A row picked by key lands on its card, the way the decision bar's reveal does.
      const target = eventId === undefined
        ? row?.querySelector<HTMLElement>('[data-reveal-target]') ?? row
        : messageElement(scroller, eventId) ?? row
      if (scroller === null || scroller === undefined || target === undefined || target === null) return
      setPinned(false)
      // Landed at once, like following a link: the chat just opened, and a smooth run
      // through a long thread would spend the flash before the message arrives. A
      // message taller than the view, such as a report, lands on its first line.
      scrollWithin(scroller, target, { block: target.offsetHeight > scroller.clientHeight ? 'start' : 'center' })
      flashTarget(target)
    }
    // Two frames: the opening chat pins itself to the bottom first, then this lands.
    const settle = () => requestAnimationFrame(() => requestAnimationFrame(reveal))
    showThenReveal(index, settle)
    onEventRevealed?.(id)
  })

  /** This transcript, as the owner of the find marks it set. */
  const [findMarks] = useState(() => ({}))
  /** The latest jump; a reveal still waiting for its frames lands only while it is the latest, so Escape stops it. */
  const shownFind = useRef(0)
  const clearFind = () => {
    shownFind.current += 1
    if (findMarksOwner !== findMarks) return
    findMarksOwner = null
    if (typeof CSS !== 'undefined') CSS.highlights?.delete(FIND_HIGHLIGHT)
  }
  /** Marks every place a find word starts a word inside `target`; the first mark, if any. */
  const markFind = (target: HTMLElement, words: readonly string[]): Range | undefined => {
    const ranges: Range[] = []
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      for (const [from, to] of searchMatches(node.textContent ?? '', words)) {
        const range = document.createRange()
        range.setStart(node, from)
        range.setEnd(node, to)
        ranges.push(range)
      }
    }
    // Older engines without CSS highlights still land on the message and wash it.
    if (typeof Highlight !== 'undefined' && CSS.highlights !== undefined) {
      CSS.highlights.set(FIND_HIGHLIGHT, new Highlight(...ranges))
      findMarksOwner = findMarks
    }
    return ranges[0]
  }
  const showFind = (eventId: string, words: readonly string[]): boolean => {
    const index = visibleRows.findIndex((row) => rowHasQuoteSource(row, eventId))
    if (index < 0) return false
    const shown = ++shownFind.current
    const reveal = () => {
      const scroller = scrollerRef.current
      const rowKey = visibleRows[index]?.key ?? ''
      const target = messageElement(scroller, eventId) ?? scroller?.querySelector<HTMLElement>(`[data-transcript-row="${CSS.escape(rowKey)}"]`)
      if (shownFind.current !== shown || scroller === null || scroller === undefined || target === null || target === undefined) return
      setPinned(false)
      const first = markFind(target, words)
      // The matched word centres, so a hit deep in a long report is the line in view.
      if (first === undefined) scrollWithin(scroller, target, { block: target.offsetHeight > scroller.clientHeight ? 'start' : 'center' })
      else {
        const box = scroller.getBoundingClientRect()
        const word = first.getBoundingClientRect()
        scroller.scrollTop += word.top + word.height / 2 - (box.top + box.height / 2)
      }
      flashTarget(target)
    }
    const settle = () => requestAnimationFrame(() => requestAnimationFrame(reveal))
    if (index >= start && index < end) {
      reveal()
      return true
    }
    // Only a page around the match renders; the rows between it and the newest page stay unmounted.
    const around = historyAround(visibleRows, index)
    setPinned(false)
    setFirstKey(around.firstKey)
    setLastKey(around.lastKey)
    settle()
    return true
  }
  useEffect(() => {
    if (findRef === undefined) return
    findRef.current = { show: showFind, clear: clearFind }
    return () => { findRef.current = null }
  })
  useEffect(() => clearFind, [])

  const jumpToLatest = () => {
    const scroller = scrollerRef.current
    if (!scroller) return
    // From a jumped-to page the newest page replaces it, landed at once: there is
    // nothing rendered in between to travel through.
    if (detached) {
      setLastKey(undefined)
      setFirstKey(visibleRows[newestPageStart]?.key)
      requestAnimationFrame(() => {
        scroller.scrollTop = scroller.scrollHeight
        setPinned(true)
      })
      return
    }
    if (prefersReducedMotion()) {
      scroller.scrollTop = scroller.scrollHeight
      setPinned(true)
      return
    }
    if (jumpFrameRef.current !== null) cancelAnimationFrame(jumpFrameRef.current)
    const start = scroller.scrollTop
    const startedAt = performance.now()
    const animate = (now: number) => {
      const progress = Math.min((now - startedAt) / JUMP_DURATION_MS, 1)
      const eased = 1 - (1 - progress) ** 3
      // Aim at the bottom as it is now: the Session bar returning mid-jump pads the end.
      scroller.scrollTop = start + (scroller.scrollHeight - scroller.clientHeight - start) * eased
      if (progress < 1) {
        jumpFrameRef.current = requestAnimationFrame(animate)
      } else {
        jumpFrameRef.current = null
        setPinned(true)
      }
    }
    jumpFrameRef.current = requestAnimationFrame(animate)
  }

  const renderCard = (row: WorkHandoffRow): ReactNode => (
    <>
      <FromSessionLine row={row} {...(onOpenRelay === undefined ? {} : { onOpen: onOpenRelay })} />
      <WorkHandoffCard
        row={row}
        bots={bots}
        identityBots={identityBots}
        onReveal={revealRow}
        onAccept={onAcceptWork}
        onReject={onRejectWork}
        {...(onOpenDiff === undefined ? {} : { onOpenDiff })}
        onOpenThread={onOpenRelay}
        {...(onOpenReport === undefined ? {} : { onOpenReport })}
        {...(resultActions === undefined ? {} : { resultActions })}
        {...(inThread ? { inThread } : {})}
      />
    </>
  )

  /** One row as it stands in the feed. */
  const renderRow = (row: Row, joinedBelow = false): ReactNode => {
    const consultationMarker = row.kind === 'event' ? consultationMarkers.get(row.event.id) : undefined
    const exchange = row.kind === 'event' ? exchanges.get(row.event.id) : undefined
    const briefBot = briefBots?.get(row.key)
    return row.kind === 'event' && row.event.type === 'bot_relay' && exchange != null ? (
      <RelayMarker
        event={row.event}
        exchange={exchange}
        bots={bots}
        onOpen={onOpenRelay}
      />
    ) : row.kind === 'event' && row.event.type === 'bot_relay' && consultationMarker !== undefined && onOpenRelay !== undefined ? (
      <ConsultedBots
        action={row.event.phase === 'received' ? 'Message from' : 'Messaged'}
        consultations={consultationMarker}
        bots={bots}
        onOpen={onOpenRelay}
      />
    ) : row.kind === 'event' ? (
      <EventRow
        row={row}
        bots={bots}
        skills={skills}
        {...(threadProject === undefined ? {} : { threadProject })}
        {...(userBubbleTint === undefined ? {} : { userBubbleTint })}
        {...(otherBubbleTint === undefined ? {} : { otherBubbleTint })}
        dm={bubbleReplies}
        quoteAuthors={quoteAuthors}
        onOpenRelay={onOpenRelay === undefined ? undefined : stableOpenChat}
        {...(forwardSource === undefined ? {} : { forwardSource })}
        onOpenQuoteSource={stableOpenQuoteSource}
        {...(isolation?.rowKey === row.key ? { isolatedBranch: isolation.branch } : {})}
        {...(briefBot === undefined ? {} : { briefBot })}
        joinedBelow={joinedBelow}
        {...(taskRole === undefined ? {} : { taskRole })}
      />
    ) : row.kind === 'work_handoff' ? (
      <div className={bubbleReplies ? 'min-w-0 max-w-bubble' : 'contents'}>{renderCard(row)}</div>
    ) : row.kind === 'card_stack' ? (
      <CardStack
        row={row}
        open={openLists.has(row.key)}
        front={fronts.get(row.key)}
        onOpen={(open) => (open ? openList : closeList)(row.key)}
        onFront={(front) => bringToFront(row.key, front)}
        renderCard={renderCard}
      />
    ) : row.kind === 'pending' ? (
      <UserBubble
        text={row.text}
        bots={bots}
        skills={skills}
        images={row.images}
        files={row.files}
        {...(row.documents === undefined ? {} : { documents: row.documents })}
        pageContexts={row.pageContexts}
        {...(row.replyTo === undefined ? {} : { replyTo: row.replyTo })}
        {...(row.quotes === undefined ? {} : { quotes: row.quotes })}
        {...(row.sessions === undefined ? {} : { sessions: row.sessions })}
        {...(onOpenRelay === undefined ? {} : { onOpenSession: onOpenRelay })}
        onOpenQuoteSource={stableOpenQuoteSource}
        quoteAuthors={quoteAuthors}
        dm={bubbleReplies}
        pending
      />
    ) : row.kind === 'session_list' ? (
      <SessionList
        row={row}
        open={openLists.has(row.key)}
        onShowAll={() => openList(row.key)}
        {...(onOpenRelay === undefined ? {} : { onOpenChat: onOpenRelay })}
      />
    ) : row.kind === 'track_door' ? (
      <TrackDoor row={row} {...(onOpenRelay === undefined ? {} : { onOpen: onOpenRelay })} />
    ) : row.kind === 'goal_card' ? (
      trackControls === undefined ? null : <GoalCard key={row.plan.revision} row={row} controls={trackControls} />
    ) : row.kind === 'track_step' ? (
      trackControls === undefined ? null : <TrackStep key={row.step} row={row} controls={trackControls} />
    ) : (
      <TurnRow
        turn={row}
        bots={bots}
        showSpeaker={showSpeakers ?? variant === 'stage'}
        {...(threadProject === undefined ? {} : { threadProject })}
        pinPlan={pinPlan}
        repoFiles={repoFiles}
        onOpenFile={onOpenFile === undefined ? undefined : stableOpenFile}
        onOpenSubagents={onOpenSubagents === undefined ? undefined : stableOpenSubagents}
        onOpenChat={onOpenRelay === undefined ? undefined : stableOpenChat}
        renderUser={renderInlineUser}
        onReply={onReply === undefined ? undefined : stableReply}
        onReact={onReact === undefined || !bubbleReplies ? undefined : stableReact}
        connected={connected}
        waitingOnBotId={waitingOnByTurn.get(row.turnId)}
        bubbleReplies={bubbleReplies}
        joinedBelow={joinedBelow}
        {...(openTrace?.key === row.key ? { openTrace: openTrace.id } : {})}
        {...(draftActions === undefined ? {} : { draftActions })}
        {...(memoryMarks === undefined ? {} : { memoryChanges: memoryMarks.get(row.key) })}
      />
    )
  }

  return (
    <TranscriptHeld.Provider value={held}>
    <RowArrivalsContext.Provider value={arrivals}>
    <SubagentLaunchesContext.Provider value={subagentLaunches}>
    <PlanDockProvider value={planDock}>
    <div ref={stageRef} className="relative flex min-h-0 min-w-0 w-full">
      {/* The scroller spans the whole stage, with the readable column centred inside
          it, so its overlay thumb sits on the pane's edge while the thread is scrolled. `min-w-0` is load-bearing in the panel: a quote or
          a table that sized the column to its content used to push every other
          bubble past the card's overflow, which is how a side chat went blank.
          `overflow-x-hidden` is the same rule on the stage: a 780px column that
          refused to shrink used to paint under the browser. */}
      <div
        // A DM keeps a sideways swipe to itself, for its times, never a history swipe.
        className={`flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto${bubbleReplies ? ' overscroll-x-contain' : ''}`}
        ref={scrollerRef}
        onScroll={() => handleScroll()}
        onWheel={releaseOnWheel}
        onPointerDown={armRelease}
        onKeyUp={stageSelection}
        // The region a message's own popover may use. It is this and not the window
        // because the desktop shell's browser is a native layer over the right of the
        // page, and because the side chat is a card a few hundred pixels wide.
        {...{ [BOUNDS_ATTRIBUTE]: '' }}
      >
        {/* The composer floats over the thread; this padding keeps the last message clear
            while the scroller continues through its transparent rounded corners. The pill of
            waiting cards fits in the 3.5rem and adds nothing: it goes as its card scrolls into
            view, and a thread at its end would jump by the pill's height. */}
        <div
          ref={columnRef}
          // Focus mode narrows the stage column to a reading measure (styles.css).
          {...(variant === 'panel' ? {} : { 'data-reading-column': '' })}
          className={
            variant === 'panel'
              // 768 is a 740 text column plus this column's own inset. The composer runs
              // 20px wider (760) on purpose, so it frames the thread it writes into.
              ? 'mx-auto flex min-w-0 w-full max-w-[768px] flex-1 flex-col gap-6 px-3.5 pt-4 pb-4 [--msg-size:14px]'
              // A header that joined the top bar sits above the pane; one kept in place
              // (the phone, the Browser session column) floats over the first message.
              : `mx-auto flex w-full max-w-[780px] flex-1 flex-col gap-[32px] px-5 ${headerInBar ? 'pt-8' : 'pt-[76px]'} ${workBarStands ? 'pb-[calc(var(--composer-dock,0px)+var(--work-dock,0px)+3.5rem)]' : 'pb-[calc(var(--composer-dock,0px)+3.5rem)]'} ${denseText ? '[--msg-size:14px]' : '[--msg-size:15px]'}`
          }
        >
          {leading}
          {visibleRows.length === 0 ? (
            <div className={variant === 'panel' ? 'py-8 text-dim' : 'py-12 text-center text-dim'}>
              {hasSnapshot
                ? (emptyNote ?? 'Empty chat.')
                : 'Loading…'}
            </div>
          ) : (
            pageRows.map((row, pageIndex) => {
              const switched = switches.get(row.key)
              const spacing = dateLabels[pageIndex] === undefined && switched === undefined
                ? relaySpacing(row, pageRows[pageIndex - 1], variant === 'panel') + (threadProject === undefined ? '' : threadRhythm(row, pageRows[pageIndex - 1]))
                : ''
              return (
                <Fragment key={row.key}>
                  {dateLabels[pageIndex] === undefined ? null : <DateSeparator label={dateLabels[pageIndex]} />}
                  {switched === undefined ? null : <ProviderSwitchLine {...switched} />}
                  {/* `empty:hidden` drops a row with nothing to draw out of the column's gap. */}
                  <div data-transcript-row={row.key} className={`flex min-w-0 flex-col empty:hidden${bubbleReplies ? ' relative' : ''}${joined[pageIndex] === true ? variant === 'panel' ? ' -mt-[18px]' : ' -mt-[26px]' : spacing}`}>
                    {/* His own bubble moves aside for the times; a bot's stays where it is. */}
                    {bubbleReplies && isUserBubble(row)
                      ? <div className="time-reveal-slide flex min-w-0 flex-col">{renderRow(row, joined[pageIndex + 1] === true)}</div>
                      : renderRow(row, joined[pageIndex + 1] === true)}
                    {bubbleReplies ? <RevealTime time={revealTimeOf(row)} /> : null}
                  </div>
                </Fragment>
              )
            })
          )}
          {detached ? (
            <button type="button" className="self-center text-[12px] text-dim hover:text-text" onClick={loadNewer}>
              Load later messages
            </button>
          ) : null}
          {working === undefined || workingPersona === undefined || detached ? null : (
            <DmWorkingIndicator working={working} persona={workingPersona} bots={bots} />
          )}
        </div>
      </div>
      {quoteAction === null ? null : (
        <SelectionQuoteBar
          left={quoteAction.left}
          top={quoteAction.top}
          {...(onQuote === undefined
            ? {}
            : {
                onQuote: () => {
                  onQuote(quoteAction.quote)
                  window.getSelection()?.removeAllRanges()
                  setQuoteAction(null)
                },
              })}
          {...(onAddToSideChat === undefined
            ? {}
            : {
                onAddToSideChat: () => {
                  onAddToSideChat(quoteAction.quote)
                  window.getSelection()?.removeAllRanges()
                  setQuoteAction(null)
                },
              })}
        />
      )}
      <JumpToLatest shown={!atBottom} panel={variant === 'panel'} onJump={jumpToLatest} />
    </div>
    </PlanDockProvider>
    </SubagentLaunchesContext.Provider>
    </RowArrivalsContext.Provider>
    </TranscriptHeld.Provider>
  )
}

/**
 * The pill that appears once the reader has scrolled up. It rises out of the edge it
 * sits on and sinks back into it, because it turns up on its own while the eye is on
 * the thread, and a pill that blinks in reads as something that went wrong.
 */
function JumpToLatest({ shown, panel, onJump }: { shown: boolean; panel: boolean; onJump: () => void }) {
  const reduce = useReducedMotion() ?? false
  return (
    <AnimatePresence initial={false}>
      {shown ? (
        <motion.button
          key="jump"
          type="button"
          data-jump-latest=""
          // The stage footer floats over the thread. Clear its measured height and keep
          // the original gap above it; a panel has no footer and keeps its ordinary inset.
          // A Session's pinned tasks card can stand in its way: `--plan-dock` is where that card's
          // top edge is (0 when it is not in the way), and follows it as it folds or grows.
          className={`absolute left-1/2 z-[4] -translate-x-1/2 origin-bottom cursor-pointer rounded-full border border-line bg-raised h-7 px-3 text-[12px] text-text shadow-pill ${
            panel ? 'bottom-8' : 'bottom-[max(calc(var(--composer-dock,0px)+var(--work-dock,0px)+2rem),calc(var(--plan-dock,0px)+1rem))]'
          }`}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: POPOVER_PRE_SCALE }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0, transition: INSTANT } : { opacity: 0, y: 4, scale: POPOVER_CLOSING_SCALE, transition: POPOVER_OUT }}
          transition={reduce ? INSTANT : POPOVER_IN}
          onClick={onJump}
        >
          Jump to latest
        </motion.button>
      ) : null}
    </AnimatePresence>
  )
}

/**
 * A Session's brief, or a DM brief handed to the project thread, folded to its opening
 * lines like a long message so the thread starts on the work rather than under a wall of
 * text. A bot wrote it, so it reads as markdown with the personas it names as chips,
 * a step below the messages' size so it does not outweigh them. The breadcrumb already
 * names the project. A helper's task card also carries its role above a divider.
 */
function KickoffCard({ text, bots, images = [], files = [], branch, role, from }: { text: string; bots: BotConfig[]; images?: EventImage[]; files?: FileAttachment[]; branch?: string; role?: string; from?: BotConfig }) {
  const { plugins, components } = useBotMentions(bots)
  // A DM bot's brief reads as her message in the DM: her bubble, her face at its foot.
  const card = from !== undefined ? (
    <div className="flex min-w-0 max-w-bubble items-end gap-2">
      <span className="-ml-1 flex-none">
        <Avatar name={from.name} color={from.color} src={from.avatar} shape={from.avatarShape} tone={from.avatarTone} finish={from.avatarFinish} size={32} />
      </span>
      <div className={`flex min-w-0 flex-col gap-2 bg-bubble text-[length:var(--msg-size,16px)] ${DM_CORNER} ${DM_BUBBLE}`} style={accentStyle(from.color)}>
        <KickoffAttachments images={images} files={files} />
        <ClampedMessage clamp lines={KICKOFF_LINES}>
          <Markdown text={text} plugins={plugins} components={components} />
        </ClampedMessage>
      </div>
    </div>
  ) : (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-composer-tray px-4 py-3">
      <KickoffAttachments images={images} files={files} />
      {/* The size sits outside the clamp so its line unit is the brief's own. */}
      <div className="min-w-0 text-[length:calc(var(--msg-size,16px)-1px)]">
        <ClampedMessage clamp lines={role === undefined ? KICKOFF_LINES : KICKOFF_LINES + ROLE_LINES}>
          {/* A helper's role leads the task inside the clamp, so a folded card shows both. */}
          {role === undefined ? null : (
            <>
              <p className="m-0 text-muted [overflow-wrap:anywhere]">{role}</p>
              <hr className="my-2 border-0 border-t border-line" />
            </>
          )}
          <Markdown text={text} plugins={plugins} components={components} />
        </ClampedMessage>
      </div>
    </div>
  )
  if (branch === undefined) return card
  // The helper view's pill, 10px over the card like its facts sit.
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <Badge
        className="self-start"
        mark={<Icon icon={GitBranchIcon} size={13} className="flex-none text-worktree" />}
        title="Isolated in its own worktree. Uncommitted edits in the linked folders did not come along."
      >
        {branch}
      </Badge>
      {card}
    </div>
  )
}

/** How much of a brief shows before Show more: the problem statement, not the whole plan. */
const KICKOFF_LINES = 5
/** Lines a helper's role adds to the fold, so the task keeps its own five under it. */
const ROLE_LINES = 3

/** Memoised like `TurnRow`: a streamed token re-renders the transcript, never a finished message. */
const EventRow = memo(function EventRow({
  row,
  bots,
  skills,
  threadProject,
  userBubbleTint,
  otherBubbleTint,
  dm,
  quoteAuthors,
  onOpenRelay,
  forwardSource,
  onOpenQuoteSource,
  isolatedBranch,
  briefBot,
  taskRole,
  joinedBelow = false,
}: {
  row: Extract<Row, { kind: 'event' }>
  bots: BotConfig[]
  threadProject?: Project
  skills: SkillConfig[]
  userBubbleTint?: BubbleTint
  /** The other person's bubbles in a DM two people write in. */
  otherBubbleTint?: BubbleTint
  dm: boolean
  quoteAuthors: boolean
  onOpenRelay?: (chatId: string) => void
  forwardSource?: string
  onOpenQuoteSource?: (eventId: string) => void
  /** An isolated Session's first brief: the branch shown above it. */
  isolatedBranch?: string
  /** In a project thread: the DM bot who wrote this brief, so it reads as her bubble. */
  briefBot?: BotConfig
  /** A helper's role, which its task card carries above the task. */
  taskRole?: string
  /** The next bubble is the same person's, so it carries the name for both. */
  joinedBelow?: boolean
}) {
  const event = row.event
  switch (event.type) {
    case 'user_message': {
      const tint = event.sender?.guest === true ? otherBubbleTint : userBubbleTint
      // What Manor says about this message stands under it, in the user's corner.
      const hints = row.hints === undefined ? null : row.hints.map((hint, index) => (
        <p key={index} className="m-0 mt-1.5 max-w-[78%] self-end text-right text-[12px] leading-[1.4] text-dim">{hint}</p>
      ))
      // In a project thread: the Session this message went on to, one quiet line each.
      const forwards = row.forwards?.map((link) => (
        <span key={link.sessionChatId} className="mt-1 flex max-w-[78%] items-center gap-1.5 self-end text-[12px] text-dim">
          <span className="shrink-0">Sent to</span>
          <SessionChip link={link} {...(onOpenRelay === undefined ? {} : { onOpen: onOpenRelay })} />
        </span>
      ))
      // In the Session: the same message, saying right under it which thread sent it here.
      // The auto margin holds it to the right inside a turn too, where the parent is a plain block.
      const forwarded = event.forwardedFrom === undefined ? null : (
        <p className="m-0 mt-1.5 ml-auto w-fit max-w-[78%] self-end text-right text-[12px] leading-[1.4] text-dim">
          {forwardSource === undefined ? 'Sent from the project thread' : `Sent from ${forwardSource}`}
        </p>
      )
      // A message the scheduler injected is not a message the user sent, and the
      // transcript is a record before it is a feed: it gets its own line rather
      // than their bubble. Everything else about the turn is unchanged.
      const brief = event.source === 'project_thread' && event.threadReason === 'brief' ? messageBrief(event) : ''
      const message = event.source === 'routine' ? (
        <RoutineLine name={event.routineName} ts={event.ts} prompt={event.text} {...(event.routineDueAt === undefined ? {} : { dueAt: event.routineDueAt })} />
      ) : event.source === 'background_wake' ? (
        <WakeNotices items={event.wakeItems ?? []} ts={event.ts} />
      ) : brief !== '' ? (
        <KickoffCard text={brief} bots={bots} images={event.images ?? NO_IMAGES} files={event.files ?? []} {...(briefBot === undefined ? {} : { from: briefBot })} />
      ) : event.source === 'project_thread' ? (
        // Manor's wake of the thread: `projectThreadFeed` drops it, and it never reads as the user's bubble.
        null
      ) : event.source === 'work_handoff' ? (
        <KickoffCard text={messageBrief(event)} bots={bots} images={event.images ?? NO_IMAGES} files={event.files ?? []} {...(isolatedBranch === undefined ? {} : { branch: isolatedBranch })} />
      ) : event.source === 'subagent_task' ? (
        // A helper's view opens on its task as a handoff card, like a Session's brief.
        // The facts above it already say who started it and on what.
        <KickoffCard text={messageBrief(event)} bots={bots} images={event.images ?? NO_IMAGES} files={event.files ?? []} {...(taskRole === undefined ? {} : { role: taskRole })} />
      ) : event.source === 'bot_relay' ? (
        <RelayedBotMessage event={event} bots={bots} />
      ) : row.confirmTasks !== undefined ? (
        // Confirm's commit request is addressed to the lead; the user reads it as its steps.
        <TodoList todos={row.confirmTasks} label="Confirm" {...(row.confirmTitle === undefined ? {} : { title: row.confirmTitle })} foldKey={`confirm:${row.key}`} />
      ) : isModelOnlyMessage(event) ? (
        // Manor's words to the model alone, such as its report of a stopped merge: nothing for the user to read.
        null
      ) : (
        <UserBubble
          text={event.text}
          bots={bots}
          skills={skills}
          images={event.images ?? NO_IMAGES}
          files={event.files ?? []}
          documents={event.documents ?? []}
          pageContexts={event.pageContexts ?? []}
          {...(event.replyTo === undefined ? {} : { replyTo: event.replyTo })}
          {...(event.quote === undefined ? {} : { quote: event.quote })}
          {...(event.noteQuote === undefined ? {} : { noteQuote: event.noteQuote })}
          {...(event.quotes === undefined ? {} : { quotes: event.quotes })}
          {...(onOpenQuoteSource === undefined ? {} : { onOpenQuoteSource })}
          {...(event.sessions === undefined ? {} : { sessions: event.sessions })}
          {...(onOpenRelay === undefined ? {} : { onOpenSession: onOpenRelay })}
          {...(tint === undefined ? {} : { tint })}
          {...(event.sender === undefined || joinedBelow || hints !== null ? {} : { sender: event.sender.name })}
          dm={dm}
          quoteAuthors={quoteAuthors}
          sourceEventId={event.id}
          {...(dm && event.reaction?.botId !== undefined ? {
            badge: <ReactionBadge reaction={event.reaction} color={personaOf(bots, event.reaction.botId).color} />,
          } : {})}
        />
      )
      return hints === null && forwards === undefined && forwarded === null ? message : <>{message}{forwarded}{hints}{forwards}</>
    }
    case 'system_note':
      // Inside a turn the fold says it; a `/compact` result stands alone.
      if (isCompactNote(event) && event.turnId !== undefined) return null
      // A DM says nothing about a turn that broke off, even one that may have half-run.
      if (dm && isLostConnectionNote(event.text)) return null
      if (event.projectFileWrite !== undefined) return <ProjectFileWriteCard write={event.projectFileWrite} projectName={threadProject?.name} />
      return <SystemLine kind={event.kind} text={event.text} />
    case 'bot_relay':
      return <RelayMarker event={event} bots={bots} onOpen={onOpenRelay} />
  }
})

/** Above a card a running Session proposed: the Session it came from, like a forward's "Sent to". */
function FromSessionLine({ row, onOpen }: { row: WorkHandoffRow; onOpen?: (chatId: string) => void }) {
  const from = proposedFromSession(row)
  if (from === undefined) return null
  return (
    <span className="mx-auto mb-1 flex w-full max-w-[620px] min-w-0 items-center gap-1.5 text-[12px] text-dim">
      <span className="shrink-0">From</span>
      <SessionChip link={from} {...(onOpen === undefined ? {} : { onOpen })} />
    </span>
  )
}

/** A Session by its title, opening it on press: under a forwarded message and under the reply that sent it. */
function SessionChip({ link, onOpen }: { link: SessionLink; onOpen?: (chatId: string) => void }) {
  return (
    <button
      type="button"
      disabled={onOpen === undefined}
      onClick={() => onOpen?.(link.sessionChatId)}
      aria-label={`Open Session ${link.title}`}
      className="flex min-w-0 cursor-pointer items-center gap-1 rounded-md border-0 bg-surface-2 px-1.5 py-0.5 text-[12px] leading-[16px] text-muted [font-family:inherit] hover:text-text disabled:cursor-default disabled:hover:text-muted"
    >
      <Icon icon={CellsIcon} size={13} className="flex-none" />
      <span className="min-w-0 truncate">{link.title}</span>
    </button>
  )
}

function RelayMarker({
  event,
  exchange,
  bots,
  onOpen,
}: {
  event: Extract<Extract<Row, { kind: 'event' }>['event'], { type: 'bot_relay' }>
  /** Set when this marker stands for the bot's whole exchange: "N messages with". */
  exchange?: RelayExchange
  bots: BotConfig[]
  onOpen?: (chatId: string) => Promise<void> | void
}) {
  const peer = personaOf(bots, event.peerBotId)
  const action = relayMarkerAction(event.phase, exchange)
  const label = event.phase === 'failed' && exchange === undefined ? `Message from ${peer.name} failed` : `${action} ${peer.name}`
  return (
    <div className="flex flex-col items-center">
      <button
        type="button"
        disabled={onOpen === undefined}
        onClick={() => onOpen?.(event.pairChatId)}
        title={exchange === undefined ? event.preview : undefined}
        // `font-family`, not `font`: the shorthand would reset the 12px size to the column's.
        className="flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-[12px] leading-[16px] text-dim [font-family:inherit] hover:bg-surface-2 hover:text-muted disabled:cursor-default disabled:hover:bg-transparent"
      >
        <span>{action}</span>
        <Avatar name={peer.name} color={peer.color} src={peer.avatar} shape={peer.avatarShape} tone={peer.avatarTone} finish={peer.avatarFinish} size={13} />
        <span>{peer.name}</span>
      </button>
      <span className="sr-only">{label}</span>
    </div>
  )
}

function RelayedBotMessage({
  event,
  bots,
}: {
  event: Extract<Extract<Row, { kind: 'event' }>['event'], { type: 'user_message' }>
  bots: BotConfig[]
}) {
  const persona = personaOf(bots, event.authorBotId ?? 'unknown')
  return (
    <div className="group/turn flex flex-col gap-1.5">
      <TurnHeader
        name={persona.name}
        color={persona.color}
        avatar={persona.avatar}
        avatarShape={persona.avatarShape}
        avatarTone={persona.avatarTone}
        avatarFinish={persona.avatarFinish}
      />
      <BotBubble color={persona.color} text={event.text} bots={bots} images={event.images ?? NO_IMAGES} />
    </div>
  )
}

/** One shared list, so a report without pictures keeps the bubble's props equal. */
const NO_IMAGES: EventImage[] = []

interface TurnRowProps {
  turn: TurnRowState
  bots: BotConfig[]
  /** Opens the turn's folded work each time it changes: Open report's reveal. */
  openTrace?: number
  /** False in the side chat, whose model voice is deliberately anonymous. */
  showSpeaker: boolean
  threadProject?: Project
  repoFiles?: string[]
  onOpenFile?: (panelPath: string) => void
  onOpenSubagents?: ((toolCallId: string) => void) | undefined
  /** Opens a Session this project thread turn sent the user's message on to. */
  onOpenChat?: ((chatId: string) => void) | undefined
  /** Draws a steering message the user sent into this turn while it ran (Sessions and project threads, never a DM). */
  renderUser?: (row: Extract<Row, { kind: 'event' }>) => ReactNode
  onReply?: (reply: MessageReply) => void
  onReact?: ((eventId: string, emoji: string | null) => void) | undefined
  connected?: boolean
  draftActions?: DraftActions
  waitingOnBotId?: string
  bubbleReplies: boolean
  /** In a DM: the memory writes this turn's last reply bubble shows, its own or carried to it. */
  memoryChanges?: TurnRowState['memoryChanges']
  pinPlan?: boolean
  /** In a DM: the next turn's bubbles stand right under this one's, in the gap its Worked for line would hang in. */
  joinedBelow?: boolean
}

/**
 * Where quiet chrome hangs under a turn: in the gap right below it instead of holding
 * room in it, so a quiet chat has no holes and nothing moves when it appears. It stays
 * pressable, and hovering it is hovering its turn. Without hover it is always shown,
 * so it stays in flow.
 */
const HUNG_BELOW = '[@media(hover:hover)]:absolute [@media(hover:hover)]:inset-x-0 [@media(hover:hover)]:top-full'

const TurnRow = memo(function TurnRow({
  turn, bots, showSpeaker, repoFiles, onOpenFile, onOpenSubagents, onOpenChat, renderUser, onReply, onReact, connected = true, draftActions, waitingOnBotId,
  bubbleReplies, memoryChanges: dmMemory, threadProject, openTrace, pinPlan = false, joinedBelow = false,
}: TurnRowProps) {
  const persona = personaOf(bots, turn.botId)
  // Deltas still arriving have no durable event yet, so they are not a segment;
  // they are always the newest thing the turn has said and go last.
  const streaming = streamedMessages(turn.live)
  // A turn the user steered mid-run already carries its live text as `live` segments, in
  // order beside their messages, so the loose stream below would draw it a second time.
  const inlineUsers = turn.timeline.some((step) => step.kind === 'user')
  // A turn that only spoke has nothing folded away, so there is no list to draw. Its
  // status line still stands: what it cost is a fact about the turn, not about whether
  // the turn happened to use a tool.
  const showActivity = turn.live !== undefined || turn.segments.length > 0 || hasFold(turn)
  const silent = finishedSilent(turn)
  const running = turn.live?.state === 'running'
  const face = useFaceState(turnFace(turn, waitingOnBotId !== undefined), endFace(turn), running)
  // Work keeps the live stream open so the task surface shows what is happening.
  // A DM never shows it live: the bubble is the conversation, the trace is evidence
  // asked for afterwards. Both fold shut again when the turn settles.
  const [open, setOpen] = useState(bubbleReplies ? false : running)
  const [foldToggle, setFoldToggle] = useState<FoldToggle | undefined>(undefined)
  const activityRoot = useRef<HTMLDivElement>(null)
  const held = useContext(TranscriptHeld)
  const wasRunning = useRef(running)
  useEffect(() => {
    if (running && !wasRunning.current && !bubbleReplies) setOpen(true)
    // Under a subagent view the fold stays as it was, so the rows keep their place.
    if (!running && wasRunning.current && !held) setOpen(false)
    wasRunning.current = running
  }, [running, bubbleReplies])
  useEffect(() => {
    if (openTrace !== undefined) setOpen(true)
  }, [openTrace])
  /**
   * A manual stop needs no receipt. A real failure keeps the one notice that says why,
   * except in a DM: there a broken turn just ends and the user carries on by typing, so
   * the reason moves into the turn's trace.
   */
  const note = turn.note?.kind === 'aborted' || (bubbleReplies && turn.note?.kind === 'error') ? undefined : turn.note
  const noted = bubbleReplies && turn.note?.kind === 'error'
    ? { ...turn, traceNotes: [...turn.traceNotes ?? [], { key: `note:${turn.key}`, text: turn.note.text }] }
    : turn
  const traced = pinPlan && turn.todos !== undefined
    ? { ...noted, segments: noted.segments.filter((segment) => segment.kind !== 'todo') }
    : noted
  // A DM shows only whole messages: partial text a stop or failure cut off stays out.
  const standing = bubbleReplies ? turn.tail.filter((segment) => segment.kind !== 'reply' || segment.interrupted !== true)
    : pinPlan ? turn.tail.filter((segment) => segment.kind !== 'todo') : turn.tail
  // A delivered picture is drawn rather than listed, and only once: most are already in the replies above.
  const delivered = turn.files === undefined ? undefined
    : splitDeliveredFiles(turn.files, standing.flatMap((segment) => (segment.kind === 'reply' ? segment.images : [])))
  // A DM reply that ends the turn with a reaction hangs its badge into the gap to the next
  // turn, so the bubble takes no room for it and the Worked for line stands beside it.
  const closing = standing.at(-1)
  const endsOnBadge = bubbleReplies && closing?.kind === 'reply' && closing.reaction !== undefined
    && (delivered?.pictures.length ?? 0) === 0 && (delivered?.rows.length ?? 0) === 0
    && turn.connects === undefined && turn.designs === undefined && turn.sessionLinks === undefined && turn.fileWrites === undefined
    && turn.notesUpdate === undefined && turn.instructionsOffer === undefined && (note === undefined || isCompactNote(note))
  // Only once the turn is over: while it runs, "3 changed files" is a number that
  // is about to be wrong, and the trace above is already saying what is happening.
  const changed = running ? NO_CHANGED_FILES : turnChangedFiles(turn, repoFiles)
  const answerText = answerTextOf(turn.answer)
  const toggleOpen = () => {
    const from = activityRoot.current?.offsetHeight ?? 0
    setFoldToggle((last) => ({ id: (last?.id ?? 0) + 1, from, opens: !open }))
    setOpen(!open)
  }
  const status = (
    <TurnStatus
      turn={traced}
      open={open}
      onToggle={toggleOpen}
      standalone={!showSpeaker || bubbleReplies || threadProject !== undefined}
      dm={bubbleReplies}
      thread={threadProject !== undefined}
      {...(waitingOnBotId === undefined
        ? {}
        : { runningLabel: `${persona.name} is waiting on ${personaOf(bots, waitingOnBotId).name}` })}
    />
  )
  // In a DM nothing would carry the stop or the break; in a Session the header still says Stopped.
  // Nor a turn still at work that has not finished a message or a card yet: the indicator
  // at the foot speaks for it, and an empty row would only open a gap above it.
  const dmBare = bubbleReplies && standing.length === 0 && (turn.files?.length ?? 0) === 0 && (turn.connects?.length ?? 0) === 0 && turn.designs === undefined
    && turn.sessionLinks === undefined && turn.fileWrites === undefined
  if (dmBare && !running && (turn.note?.kind === 'error' || turn.note?.kind === 'aborted')) return null
  if (dmBare && running && !turn.segments.some(dmLiveCard)) return null
  const lastReply = [...standing].reverse().find((segment) => segment.kind === 'reply')
  // Under a joined reply there is no gap to hang the Worked for line in, so the reply's menu
  // opens the steps instead. A turn with no reply bubble keeps the line, in flow.
  const stepsInMenu = joinedBelow && !open && lastReply !== undefined
  // The status line rests itself once the turn is over: see `TurnStatus`.
  const header = bubbleReplies ? (
    // A finished DM turn has no face: the face lives only in the working indicator at
    // the foot of the chat. Its Worked for line waits for hover, hung in the gap under
    // the bubbles, and opens the trace above them. Nothing while it runs. Clicks pass
    // through it to a relay line pulled up beneath; the status button takes its own.
    running || !hasStatus(traced) || stepsInMenu ? null : (
      <div className={`pointer-events-none flex min-h-6 items-center${open || joinedBelow ? '' : ` ${HUNG_BELOW}`}${endsOnBadge ? ' pl-10' : ''}`}>{status}</div>
    )
  ) : showSpeaker && threadProject === undefined ? (
    <TurnHeader
      name={persona.name}
      color={persona.color}
      avatar={persona.avatar}
      avatarShape={persona.avatarShape}
      avatarTone={persona.avatarTone}
      avatarFinish={persona.avatarFinish}
      working={running}
      face={face}
      status={status}
    />
  ) : threadProject !== undefined || hasStatus(turn) ? (
    // No face and no name, as in a project thread or a Single chat: the line is the
    // whole header, and keeps its slot so the reply stays put when the turn ends. A
    // project thread holds the slot on every reply, for the actions of the one before.
    <div className="flex min-h-8 items-center">{status}</div>
  ) : null
  const memoryChanges = bubbleReplies ? dmMemory : turn.memoryChanges
  // A finished DM turn that left nothing (a relay marker is its own row) keeps no
  // Worked for line either: it would hover over an empty gap between rows.
  const signsBubble = standing.length > 0 || (turn.files?.length ?? 0) > 0 || (turn.connects?.length ?? 0) > 0 || turn.designs !== undefined
  return (
    <div className={`group/turn flex flex-col gap-1.5${threadProject === undefined && !bubbleReplies ? '' : ' relative'}`}>
      {bubbleReplies ? null : header}
      {/* `data-chrome` marks what focus mode hides: the work around an answer, not the answer. */}
      {showActivity ? (
        // Its rows mark themselves when the user's words or earlier deliveries must outlast focus mode.
        <div data-chrome={inlineUsers || turn.segments.some((segment) => segment.kind === 'files') ? undefined : ''} className="contents">
        <TurnActivity
          turn={traced}
          persona={persona}
          bots={bots}
          open={open}
          {...(foldToggle === undefined ? {} : { foldToggle })}
          rootRef={activityRoot}
          connected={connected}
          {...(draftActions === undefined ? {} : { draftActions })}
          {...(onOpenSubagents === undefined ? {} : { onOpenSubagents })}
          waitingOnBot={waitingOnBotId !== undefined}
          bubble={bubbleReplies}
          {...(renderUser === undefined ? {} : { renderUser })}
        />
        </div>
      ) : null}
      {/* A project thread keeps its grey lines out of the feed: the next reply says what happened. */}
      {silent && threadProject === undefined ? (
        <SystemLine kind="info" text={showSpeaker ? `${persona.name} finished without a reply.` : 'Finished without a reply.'} />
      ) : null}
      {standing.map((segment, index) => (
        <StandingSegment
          key={segment.key}
          segment={segment}
          badgeRoom={!endsOnBadge || index < standing.length - 1}
          color={persona.color}
          botId={turn.botId}
          bots={bots}
          bubble={bubbleReplies}
          connected={connected}
          renderUser={renderUser}
          trace={turn.memoryTrace}
          // One turn, one memory write: only its last reply beat carries the mark.
          {...(memoryChanges === undefined || segment !== lastReply ? {} : { memoryChanges })}
          {...(stepsInMenu && showActivity && hasStatus(traced) && hasFold(traced) && segment === lastReply ? { onShowSteps: toggleOpen } : {})}
          {...(onReply === undefined ? {} : {
            onReply: (text: string) => onReply({ turnId: turn.turnId, botId: turn.botId, text }),
          })}
          {...(onReact === undefined ? {} : { onReact })}
          {...(draftActions === undefined ? {} : { draftActions })}
        />
      ))}
      {/* A DM holds a reply back until it is whole; its indicator says she is writing. */}
      {bubbleReplies || inlineUsers ? null : streaming.map((message) =>
        message.text.length === 0 ? null : (
          <BotBubble
            key={`live:${message.messageId}`}
            color={persona.color}
            text={message.text}
            bots={bots}
            bubble={bubbleReplies}
            // Only while it is actually still arriving. A turn that was stopped or
            // failed keeps its partial here for good, and that one is finished
            // text: it should be wrapped no differently than any other reply.
            live={running}
          />
        ),
      )}
      {delivered === undefined || delivered.pictures.length === 0 ? null : (
        <BotBubble bubble={bubbleReplies} color={persona.color} text="" bots={bots} images={delivered.pictures} />
      )}
      {delivered === undefined ? null : <DeliveredFiles files={delivered.rows} />}
      {turn.connects === undefined ? null : <ConnectCards cards={turn.connects} bubble={bubbleReplies} />}
      {turn.designs === undefined ? null : <DesignChangeCards designIds={turn.designs} bubble={bubbleReplies} />}
      {turn.sessionLinks === undefined ? null : (
        <div className="flex flex-wrap gap-1.5">
          {turn.sessionLinks.map((link) => (
            <SessionChip key={link.sessionChatId} link={link} {...(onOpenChat === undefined ? {} : { onOpen: onOpenChat })} />
          ))}
        </div>
      )}
      {turn.fileWrites === undefined ? null : <FileWriteFootnote writes={turn.fileWrites} />}
      {running ? null : <NotesLine botId={turn.botId} update={turn.notesUpdate} offer={turn.instructionsOffer} />}
      {/* Last in the turn, so sticking above the composer while it runs and settling
          when it ends are the same place: nothing moves when the turn finishes. */}
      {pinPlan && turn.todos !== undefined && turn.todos.length > 0 ? (
        <PinnedPlan pinned={running}>
          <TodoList todos={turn.todos} label="Plan" foldKey={`plan:${turn.key}`} />
        </PinnedPlan>
      ) : null}
      {/* The project thread speaks in prose; its files show in the Session that wrote them. */}
      {bubbleReplies || threadProject !== undefined || changed.length === 0 ? null : (
        <div data-chrome="" className="mt-1">
          <ChangedFiles files={changed} turnId={turn.turnId} {...(onOpenFile === undefined ? {} : { onOpenFile })} />
        </div>
      )}
      {bubbleReplies && signsBubble ? header : null}
      {/* Only once the turn is over. Half an answer is not a message yet: a copy
          button on text still arriving copies a sentence that is about to be longer,
          and a memory trace is derived after the last word. */}
      {bubbleReplies || running || turn.live !== undefined ? null : (
        <div className={threadProject === undefined ? 'contents' : `${QUIET_CHROME} ${HUNG_BELOW}`}>
        <MessageFooter
          text={answerText}
          {...(turn.endedAt === undefined ? {} : { endedAt: turn.endedAt })}
          {...(turn.memoryTrace === undefined ? {} : { trace: turn.memoryTrace })}
          {...(turn.memoryChanges === undefined ? {} : { memoryChanges: turn.memoryChanges })}
          {...(onReply === undefined || answerText.length === 0
            ? {}
            : { onReply: () => onReply({ turnId: turn.turnId, botId: turn.botId, text: answerText }) })}
        />
        </div>
      )}
      {note === undefined || isCompactNote(note) || (threadProject !== undefined && note.kind === 'info') ? null : <SystemLine kind={note.kind} text={note.text} />}
    </div>
  )
})

/** The compact entrance from a DM into the standing pairs a stacked marker names. */
function ConsultedBots({
  action,
  consultations,
  bots,
  onOpen,
}: {
  action: 'Messaged' | 'Message from'
  consultations: readonly TurnConsultation[]
  bots: BotConfig[]
  onOpen: (chatId: string) => void
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [placement, setPlacement] = useState<ConsultedMenuPlacement | null>(null)
  const hide = () => setOpen(false)
  useDismiss(open, hide, {
    within: [triggerRef, menuRef],
    layoutMoved: true,
    escape: true,
    windowBlur: true,
  })
  const botIds = consultations.map((consultation) => consultation.botId)
  const names = botIds.map((botId) => personaOf(bots, botId).name)
  const count = consultations.length

  useLayoutEffect(() => {
    const trigger = triggerRef.current
    if (!open || trigger === null) return
    const region = trigger.closest(`[${BOUNDS_ATTRIBUTE}]`)?.getBoundingClientRect() ?? null
    setPlacement(placeConsultedMenu(trigger.getBoundingClientRect(), region, {
      width: window.innerWidth,
      height: window.innerHeight,
    }, count))
  }, [count, open])

  const toggle = () => {
    if (open) {
      hide()
      return
    }
    setMounted(true)
    setOpen(true)
  }

  return (
    <div className="flex justify-center">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${action} ${names.join(', ')}`}
        className="flex cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-[12px] leading-[16px] text-dim [font-family:inherit] hover:bg-surface-2 hover:text-muted"
        onClick={toggle}
      >
        <span>{action}</span>
        <BotStack botIds={botIds} bots={bots} size={14} />
        <span>{count} {count === 1 ? 'bot' : 'bots'}</span>
      </button>
      {!mounted || typeof document === 'undefined'
        ? null
        : createPortal(
            <Popover
              ref={menuRef}
              open={open && placement !== null}
              origin={placement?.upward === true ? 'bottom-right' : 'top-right'}
              className="fixed z-30 overflow-y-auto rounded-xl border border-line surface-floating p-1.5 shadow-pill"
              style={{
                left: placement?.left ?? 0,
                width: placement?.width ?? CONSULTED_MENU_WIDTH,
                maxHeight: placement?.maxHeight,
                ...(placement?.top === undefined ? {} : { top: placement.top }),
                ...(placement?.bottom === undefined ? {} : { bottom: placement.bottom }),
              }}
              contentClassName="m-0 list-none"
              element="ul"
              role="menu"
              aria-label={action === 'Messaged' ? 'Consulted bots' : 'Messages from'}
            >
              {consultations.map((consultation) => {
                const persona = personaOf(bots, consultation.botId)
                return (
                  <li key={consultation.botId}>
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[15px] text-text [font:inherit] hover:bg-user-bg"
                      onClick={() => {
                        hide()
                        onOpen(consultation.pairChatId)
                      }}
                    >
                      <Avatar name={persona.name} color={persona.color} src={persona.avatar} shape={persona.avatarShape} tone={persona.avatarTone} finish={persona.avatarFinish} size={24} />
                      <span className="min-w-0 flex-1 truncate">{persona.name}</span>
                    </button>
                  </li>
                )
              })}
            </Popover>,
            document.body,
          )}
    </div>
  )
}

const CONSULTED_MENU_WIDTH = 220
const CONSULTED_MENU_GAP = 6
const CONSULTED_MENU_INSET = 8
const CONSULTED_MENU_ROW_HEIGHT = 40
const CONSULTED_MENU_PADDING = 12

interface ConsultedMenuBox {
  left: number
  right: number
  top: number
  bottom: number
}

export interface ConsultedMenuPlacement {
  left: number
  width: number
  maxHeight: number
  upward: boolean
  top?: number
  bottom?: number
}

/** Places the portalled menu inside the visible transcript, on whichever side fits. */
export function placeConsultedMenu(
  trigger: ConsultedMenuBox,
  region: ConsultedMenuBox | null,
  viewport: { width: number; height: number },
  count: number,
): ConsultedMenuPlacement {
  const leftEdge = Math.max(CONSULTED_MENU_INSET, region?.left ?? 0)
  const rightEdge = Math.min(viewport.width - CONSULTED_MENU_INSET, region?.right ?? viewport.width)
  const topEdge = Math.max(CONSULTED_MENU_INSET, region?.top ?? 0)
  const bottomEdge = Math.min(viewport.height - CONSULTED_MENU_INSET, region?.bottom ?? viewport.height)
  const width = Math.min(CONSULTED_MENU_WIDTH, rightEdge - leftEdge)
  const desiredHeight = count * CONSULTED_MENU_ROW_HEIGHT + CONSULTED_MENU_PADDING
  const above = trigger.top - CONSULTED_MENU_GAP - topEdge
  const below = bottomEdge - trigger.bottom - CONSULTED_MENU_GAP
  const upward = below < desiredHeight && above > below
  const maxHeight = Math.max(0, upward ? above : below)

  return {
    left: Math.max(leftEdge, Math.min(trigger.right - width, rightEdge - width)),
    width,
    maxHeight,
    upward,
    ...(upward
      ? { bottom: viewport.height - trigger.top + CONSULTED_MENU_GAP }
      : { top: trigger.bottom + CONSULTED_MENU_GAP }),
  }
}

function StandingSegment({
  segment,
  badgeRoom,
  color,
  botId,
  bots,
  bubble,
  connected = true,
  draftActions,
  trace,
  memoryChanges,
  onReply,
  onReact,
  onShowSteps,
  renderUser,
}: {
  segment: TurnStanding
  badgeRoom: boolean
  color: string
  botId: string
  bots: BotConfig[]
  bubble: boolean
  connected?: boolean
  draftActions?: DraftActions
  trace?: TurnRowState['memoryTrace']
  memoryChanges?: TurnRowState['memoryChanges']
  onReply?: (text: string) => void
  onReact?: (eventId: string, emoji: string | null) => void
  onShowSteps?: () => void
  renderUser?: (row: Extract<Row, { kind: 'event' }>) => ReactNode
}) {
  if (segment.kind === 'user') return renderUser?.(segment.row) ?? null
  if (segment.kind === 'reply') {
    if (!bubble) return <BotBubble color={color} text={segment.text} bots={bots} images={segment.images} quoteBotId={botId} quoteSources={segment.quoteSources} />
    const target = onReact === undefined ? undefined : reactionTargetOf(segment)
    const react = target === undefined ? undefined : (emoji: string | null) => onReact?.(target, emoji)
    const reaction = segment.reaction
    return (
      <div className="group/beat relative flex min-w-0 items-end gap-1">
        <BotBubble
          bubble
          color={color}
          text={segment.text}
          bots={bots}
          images={segment.images}
          quoteBotId={botId}
          quoteSources={segment.quoteSources}
          {...(reaction === undefined ? {} : {
            badge: <ReactionBadge reaction={reaction} {...(react === undefined ? {} : { onRemove: () => react(null) })} />,
            badgeRoom,
          })}
        />
        <BubbleActions
          text={segment.text}
          {...(trace === undefined ? {} : { trace })}
          {...(memoryChanges === undefined ? {} : { memoryChanges })}
          {...(onReply === undefined ? {} : { onReply: () => onReply(segment.text) })}
          {...(reaction === undefined ? {} : { reaction })}
          {...(react === undefined ? {} : { onReact: react })}
          {...(onShowSteps === undefined ? {} : { onShowSteps })}
        />
        <RevealTime time={segment.startedAt === undefined ? undefined : clockLabel(segment.startedAt)} />
      </div>
    )
  }
  if (segment.kind === 'todo') return <div className={bubble ? 'min-w-0 max-w-bubble' : 'min-w-0'}><TodoList todos={segment.todos} foldKey={segment.key} /></div>
  if (segment.kind === 'draft') {
    return (
      <OutboundDraftGroup
        bubble={bubble}
        color={color}
        connected={connected}
        drafts={segment.drafts}
        {...(draftActions === undefined ? {} : { actions: draftActions })}
      />
    )
  }
  if (segment.kind === 'files') return <DeliveredBlock files={segment.files} color={color} bots={bots} bubble={bubble} />
  return (
    <div className={bubble ? 'min-w-0 max-w-bubble' : 'min-w-0'}>
      <AskAnswers
        questions={segment.ask.questions}
        {...(segment.ask.answers === undefined ? {} : { answers: segment.ask.answers })}
        superseded={segment.ask.superseded === true}
      />
    </div>
  )
}

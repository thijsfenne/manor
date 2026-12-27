import { predictionTarget } from '../useContextSuggestion'
import { chatCommandContext } from '@manor/client-runtime/chat-commands'
import { projectSessionMentions } from '@manor/client-runtime/session-mentions'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Cancel01Icon, LockIcon } from '@hugeicons/core-free-icons'
import {
  SINGLE_CHAT_VOICE,
  dmReferenceBots,
  isSoloRoom,
  runtimeOn,
  type BotConfig,
  type SecretLoginAnswer,
  type BotDraft,
  type Chat,
  type ChatOverride,
  type InlineQuote,
  type SessionMention,
  type MessageQuote,
  type MessageReply,
  type PageContextAttachment,
  type UserInputAnswers,
  workThreadOf,
} from '@manor/contracts'
import type { ComposerAttachments } from '@manor/client-runtime/attachments'
import type { WorkAcceptanceOptions } from '@manor/client-runtime/commands'
import { latestPromptCache, liveSessionContext, singleWorkContext } from '@manor/client-runtime/context-meter'
import { dmBubbleTints, projectBubbleTint } from '@manor/client-runtime/avatar-bubble'
import { quoteNamesAuthor } from '@manor/client-runtime/message-quotes'
import { chatSubagents, chatWaitsOnBackground, subagentStateOf, subagentTask } from '../turnTrace'
import { subagentLevels } from '../subagentLevels'
import { chatFallbackTargets, composerShowsRecipients, roomBots } from '../mentions'
import { usePendingWorkCheckouts } from '../useOpenChatRows'
import {
  canUnsettle,
  withSessionTitle,
  isProjectThread,
  isThreadRoom,
  runningWorkThread,
  withWorkThreads,
  type WorkThreadAction,
  sitsSettled,
  openThreadQuestion,
  openSubagentQuestion,
  openWorkDecisions,
  subagentSummaryOf,
  changeableAnswers,
  type ChangeableAnswer,
  projectWorkHandoffs,
  threadQuestionAdvice,
  sessionLiveOf,
  sessionThreadOf,
  threadBriefBotId,
  messageBrief,
  sessionReadyRow,
  repoListingKey,
  roomOf,
  rowsOf,
  runtimeStartedBotIds,
  threadOf,
  type QuietWorkspace,
  type ThreadShape,
  type ThreadState,
} from '../state'
import { toast } from '../notices'
import type { ConnectionStatus } from '../useWorkspace'
import { isAutoOn, readSingleRuntime, singleChatOverride, withAuto } from '../runtimeChoices'
import { DmRuntimePicker, namesDmRuntime } from './DmRuntimePicker'
import { AskDock } from './AskCard'
import { Composer } from './Composer'
import { SubagentView } from './SubagentView'
import { SubagentDirectory } from '../subagentContext'
import { Icon } from './Icon'
import { IconButton } from './ui/IconButton'
import type { DraftActions } from './OutboundDraftBubble'
import { RepoFileLinkProvider } from './RepoFileLink'
import { ComposerAutoRow } from './NewChatModeControl'
import type { RequestEvents } from '../useRequest'
import type { WorkResultActions } from './WorkResultBody'
import { SingleRuntimeControl, defaultSingleRuntime } from './SingleRuntimeControl'
import { LiveTranscript, type TranscriptFind, type TranscriptReveal } from './Transcript'
import { ThreadFindBar } from './ThreadFindBar'
import { FIND_BAR_SLOT } from './FindBar'
import { useFindSurface } from './findShortcut'
import { NotesActionsContext, type NotesActions } from './NotesLine'
import { WorkDecisionDock, type SessionReadiness } from './WorkDecisionDock'
import { RightRail, type RailItem } from './RightRail'
import type { PanelLayout, RightPanelId } from '../useRightPanel'
import { WorkspaceHeader } from './WorkspaceHeader'
import { useHostAuto } from '../useHostAuto'
import { useOffModels } from '../useOffModels'

const NO_BOTS: BotConfig[] = []
const NO_IDS: string[] = []
/** What covers a chat's own transcript and composer while a subagent lies over them. */
const COVERED = { inert: '' } as const

const NO_OVERRIDE: ChatOverride = {}

/** The composers a chat can have, by what sets their height: a DM's one row, a room's, a Single Session's, the lock line. */
type ComposerShape = 'dm' | 'room' | 'single' | 'locked'

/**
 * The composer height last measured in any pane, for each shape, starting from what an
 * empty one measures. A chat that opens starts its padding from its own shape's: the
 * transcript pins to the bottom before this pane's composer is measured, and a padding
 * that changes afterwards would move the newest message.
 */
const composerDockByShape: Record<ComposerShape, number> = { dm: 88, room: 112, single: 148, locked: 56 }

export interface ChatPaneSend {
  (
    text: string,
    attachments: ComposerAttachments,
    pageContexts: PageContextAttachment[],
    replyTo?: MessageReply,
    quotes?: InlineQuote[],
    sessions?: SessionMention[],
  ): boolean
}

interface ChatPaneProps {
  chat: Chat
  workspace: QuietWorkspace
  status: ConnectionStatus
  phone: boolean
  focused: boolean
  split: boolean
  /** Left pane keeps the sidebar toggle when the panel is away. */
  side: 'left' | 'right'
  sidebarCollapsed: boolean
  /** Absent where the destination has no sidebar to show. */
  onToggleSidebar?: () => void
  onClose?: () => void
  onFocus: () => void
  onEditProject?: () => void
  onEditPersona?: (botId: string) => void
  /** Undo on a turn's "Updated its notes" line. */
  onUndoMemoryWrite?: (chatId: string, writeId: string, requestId: string) => boolean
  onAcceptWork: (handoffId: string, options: WorkAcceptanceOptions) => Promise<unknown> | void
  onRejectWork: (handoffId: string) => boolean
  /** Accept, Reject, Stop, Resume and Settle on a work thread. */
  onWorkThread?: (action: WorkThreadAction) => Promise<void>
  onConfirmGoal: (handoffId: string, mergeInto?: string, version?: number, requestId?: string) => boolean
  onReviseGoal: (handoffId: string, version: number, text: string, requestId?: string) => boolean
  onRetryCompletion: (handoffId: string, requestId?: string) => boolean
  onApproveMergeFix: (handoffId: string, tip: string, requestId?: string) => boolean
  /** Opens a Session with its diff beside it: a ready card's file count, a Session's own Ready row. */
  onOpenDiff?: (chatId: string) => void
  /** Reads a Session's Changes, which says what Confirm would leave out of its Ready result. */
  askSessionRepo?: (chatId: string) => void
  requestEvents: RequestEvents
  /** Find in thread's server search; the answer arrives on `requestEvents`. */
  findInChat: (chatId: string, query: string, requestId: string) => boolean
  onOpenRelay: (chatId: string) => void
  /** Opens a Session at its lead's report, from a result card in this chat. */
  onOpenReport?: (chatId: string) => void
  /** Opens a chat on the stage: a session's project thread, from its waiting line. */
  onOpenProjectThread?: (chatId: string) => void
  onOpenFile?: (path: string) => void
  /** This chat's subagent views, stacked over its transcript. */
  subagentStage?: SubagentStage
  onAddToSideChat?: (quote: MessageQuote) => void
  onOpenRoutines?: () => void
  onGoBack?: () => void
  /** The crumb before the title that leads back: a session beside its project thread returns to the overview. */
  parent?: { label: string; onClick: () => void; back?: boolean }
  /** A session its project thread started: it stands in its room, so the header names no project. */
  inRoom?: boolean
  sendToChat: (
    chatId: string,
    text: string,
    attachments: ComposerAttachments,
    pageContexts?: PageContextAttachment[],
    replyTo?: MessageReply,
    quotes?: InlineQuote[],
    sessions?: SessionMention[],
  ) => boolean
  stopTurn: (turnId: string) => void
  /** The chat-wide Stop while it only waits on background work its turns started. */
  stopBackground?: (chatId: string) => void
  answerUserInput: (chatId: string, requestId: string, answers: UserInputAnswers) => boolean
  answerSecretRequest: (chatId: string, requestId: string, value?: string, login?: SecretLoginAnswer) => boolean
  changeSessionAnswer?: (threadChatId: string, requestId: string, answers: UserInputAnswers) => boolean
  setChatOverride: (botId: string, override: ChatOverride, chatId?: string) => boolean
  /** Saves a bot's own settings: a DM's top-bar model picks land on its bot. */
  saveBot: (draft: BotDraft, requestId: string) => boolean
  askCheckoutStatus: (chatId: string) => boolean
  askProjectCheckout?: (projectId: string) => boolean
  listRepoFiles: (projectId: string, chatId?: string) => void
  setChatSettled: (chatId: string, settled: boolean) => boolean
  pageContexts: PageContextAttachment[]
  onRemovePageContext: (contextId: string) => void
  reply?: MessageReply
  onRemoveReply?: () => void
  onReply?: (reply: MessageReply) => void
  onReact?: (eventId: string, emoji: string | null) => void
  onQuote?: (quote: MessageQuote) => void
  outboundActions: DraftActions
  trailing?: ReactNode
  /** The header's last control, after a hairline: a project thread's Sessions toggle. */
  endControl?: ReactNode
  panel?: ReactNode
  birthPending?: ComposerAttachments & { text: string; pageContexts: PageContextAttachment[]; quotes?: InlineQuote[] }
  /** The panel doors in this pane's header, one set per thread. */
  rail?: {
    items: RailItem[]
    layout: PanelLayout
    onSelect: (id: RightPanelId) => void
  }
  /** ⌘. reading mode, see `Composer`'s `focusMode`. */
  focusMode?: boolean
  /** A message to scroll to and flash, see `Transcript`'s `revealEvent`. */
  revealEvent?: TranscriptReveal | null
  onEventRevealed?: (id: number) => void
  /** The answer note whose other answer the user is choosing, by event id; the project sidebar opens it. */
  changingAnswer?: string | null
  onChangeAnswer?: (noteId: string | null) => void
}

function blockedNote(status: string, hasSnapshot: boolean, title: string | undefined) {
  if (status !== 'live') return 'Disconnected, sending is paused'
  if (!hasSnapshot) return title === undefined ? 'Opening a chat…' : `Opening ${title}…`
  return ''
}

const NO_CHANGEABLE: ReadonlyMap<string, ChangeableAnswer> = new Map()

export type SubagentStage = {
  /** Open views from the chat outwards, by launch call id. */
  path: readonly string[]
  open: (toolCallId: string) => void
  back: () => void
  load: (childId: string) => void
  stop: (chatId: string, toolCallId: string) => boolean
}

/**
 * One work thread's header, transcript and composer. Split puts two of these
 * beside each other; drafts and sends stay keyed to this chat.
 */
export function ChatPane({
  chat,
  workspace,
  status,
  phone,
  focused,
  split,
  side,
  sidebarCollapsed,
  onToggleSidebar,
  onClose,
  onFocus,
  onEditProject,
  onEditPersona,
  onUndoMemoryWrite,
  onAcceptWork,
  onRejectWork,
  onWorkThread,
  onConfirmGoal,
  onReviseGoal,
  onRetryCompletion,
  onApproveMergeFix,
  onOpenDiff,
  askSessionRepo,
  requestEvents,
  findInChat,
  onOpenRelay,
  onOpenReport,
  onOpenProjectThread,
  onOpenFile,
  subagentStage,
  onAddToSideChat,
  onOpenRoutines,
  onGoBack,
  sendToChat,
  stopTurn,
  stopBackground,
  answerUserInput,
  answerSecretRequest,
  changeSessionAnswer,
  setChatOverride,
  saveBot,
  askCheckoutStatus,
  askProjectCheckout,
  listRepoFiles,
  setChatSettled,
  pageContexts,
  onRemovePageContext,
  reply,
  onRemoveReply,
  onReply,
  onReact,
  onQuote,
  outboundActions,
  trailing,
  endControl,
  parent,
  inRoom = false,
  panel,
  birthPending,
  focusMode = false,
  rail,
  revealEvent,
  onEventRevealed,
  changingAnswer: changing = null,
  onChangeAnswer,
}: ChatPaneProps) {
  const hostAuto = useHostAuto()
  // Every hook comes first. A value the compiler sees made before a hook and used after
  // it loses its memo, and the rows below must keep theirs while a reply streams.
  const stageRef = useRef<HTMLDivElement>(null)
  const revealRowRef = useRef<((rowKey: string, focus?: string) => void) | null>(null)
  const repinRef = useRef<(() => void) | null>(null)
  const revealRow = (rowKey: string, focus?: string) => revealRowRef.current?.(rowKey, focus)
  const findRef = useRef<TranscriptFind | null>(null)
  /** The open find bar; `summon` counts ⌘F presses so a repeat refocuses its field. */
  const [find, setFind] = useState<{ summon: number } | null>(null)
  // The open Session cards the thread shows right now, so the pill of waiting ones goes while
  // all are. Null until this chat's transcript has measured, so the pill never flashes.
  const [cardsInView, setCardsInView] = useState<{ chatId: string; keys: ReadonlySet<string> } | null>(null)
  const chatId = chat.id
  const onWorkCardsInView = (keys: ReadonlySet<string>) => setCardsInView({ chatId, keys })
  const workCardsInView = cardsInView?.chatId === chatId ? cardsInView.keys : null
  const footerRef = useRef<HTMLElement>(null)
  const workDockRef = useRef<HTMLDivElement>(null)
  const dmBot = chat.kind === 'dm' ? workspace.bots.find((bot) => bot.id === chat.memberIds[0]) : undefined
  // A Session persona's old DM stays readable; it no longer takes messages.
  const sessionDm = dmBot?.placement === 'session'
  const composerShape: ComposerShape = chat.kind === 'pair' || sessionDm ? 'locked' : chat.kind === 'dm' ? 'dm' : chat.mode === 'single' ? 'single' : 'room'
  // Read once: the pane lives as long as its chat. The effect below writes the measured
  // height from then on, and a later render must not put back what another pane of the
  // same shape measured since.
  const [dockEstimate] = useState(() => composerDockByShape[composerShape])
  // The thread runs under the composer so the card's frost has something to show.
  // The footer's height goes out as `--composer-dock`, which the transcript pads by;
  // written straight to the style so a growing draft does not re-render the pane.
  useLayoutEffect(() => {
    const stage = stageRef.current
    const footer = footerRef.current
    if (stage === null || footer === null) return
    // The Session pill floats above the footer rather than in it, so its coming and going
    // never moves the thread; it goes out as `--work-dock` for what sits above it. Its open
    // list hangs over the thread and is not part of that height.
    const workDock = workDockRef.current
    /** Writes a height the stage does not have yet; true when it did. */
    const setPx = (name: string, px: number) => {
      const value = `${px}px`
      if (stage.style.getPropertyValue(name) === value) return false
      stage.style.setProperty(name, value)
      return true
    }
    const write = () => {
      composerDockByShape[composerShape] = footer.offsetHeight
      const dockMoved = setPx('--composer-dock', footer.offsetHeight)
      const workMoved = setPx('--work-dock', workDock?.offsetHeight ?? 0)
      // What the open list above the composer measures its room by; it moves nothing in the thread.
      setPx('--stage-height', stage.offsetHeight)
      return dockMoved || workMoved
    }
    // The transcript pinned to the bottom in its own layout effect, which ran before this
    // one, against the estimate. A height that came out different moved the bottom, so the
    // thread follows it before the frame is drawn.
    if (write()) repinRef.current?.()
    const observer = new ResizeObserver(write)
    observer.observe(footer)
    observer.observe(stage)
    if (workDock !== null) observer.observe(workDock)
    return () => observer.disconnect()
  }, [chatId, composerShape, focusMode])
  // The quiet thread: it holds still while a reply streams, and so does this pane. Only
  // the transcript reads the streamed text, through `liveRows` below.
  const thread = threadOf(workspace, chat.id)
  // What runs in each Session, so its card says what its overview row says.
  const { activity, subagents, backgroundWork } = workspace
  const sessionLive = sessionLiveOf({ activity, subagents, backgroundWork })
  // A DM's indicator waits on a consulted colleague only while her pair chat still runs.
  const runningChatIds = new Set(Object.entries(activity).filter(([, entry]) => entry.runningTurns.length > 0).map(([id]) => id))
  const projectRows = (source: ThreadShape) => {
    const baseRows = rowsOf(source, chat.kind)
    const rawRows = birthPending !== undefined && baseRows.length === 0
      ? rowsOf({ ...source, pending: [{ key: 'pending:new-chat', ...birthPending }] })
      : baseRows
    return withWorkThreads(projectWorkHandoffs(rawRows, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, sessionLive, chat.id), workspace, chat.id)
  }
  // Without streamed text: the docks, the question card and Stop read structure only.
  const rows = projectRows(thread)
  // Split panes (like a project thread beside its Session) do not always match `open` in
  // useOpenChatRows, so each pane requests checkout status for its own pending proposals.
  usePendingWorkCheckouts(rows, workspace.projects, status, askProjectCheckout)
  // An isolated Session names its branch above its opening brief, which a later `/goal` brief is not.
  const firstUser = chat.checkout.mode === 'worktree' && chat.checkout.branch !== null
    ? rows.find((row) => row.kind === 'event' && row.event.type === 'user_message')
    : undefined
  const isolation = firstUser?.kind === 'event' && firstUser.event.type === 'user_message' && firstUser.event.source === 'work_handoff' && chat.checkout.branch !== null
    ? { rowKey: firstUser.key, branch: chat.checkout.branch }
    : undefined
  // Through a string, so the composer keeps its Stop while the running rows change per token.
  const runningKey = rows.flatMap((row) => row.kind === 'turn' && row.live?.state === 'running' ? [row.turnId] : []).join('\0')
  const runningTurnIds = runningKey === '' ? NO_IDS : runningKey.split('\0')
  // The server steers the running turn with a message that names no one else, in the rooms
  // its turn runner marks steerable (DMs, groups, side and Browser chats, Sessions that are
  // not routine runs). One running turn in a group or such a Session means the composer
  // can say whose it is.
  const runningBotId = runningTurnIds.length === 1
    ? rows.flatMap((row) => row.kind === 'turn' && row.live?.state === 'running' ? [row.botId] : [])[0]
    : undefined
  const steeredBot = runningBotId !== undefined && (chat.kind === 'group' || (chat.kind === 'project' && chat.routineId === null))
    ? workspace.bots.find((bot) => bot.id === runningBotId)
    : undefined
  // A Session has no card of its own result, so its Ready row comes from the handoff.
  const sessionReady = sessionReadyRow(chat, workspace.workHandoffs, workspace.chats, workspace.projects, workspace.bots, workspace.checkoutStatus, sessionLive)
  // A project thread (2026-10-10) holds its sessions' questions; a session it started
  // confirms there and asks there. Its sessions themselves stand in the room's overview.
  const projectThread = isProjectThread(workspace, chat.id)
  // A work thread in the project is the same kind of room for the Sessions it started.
  const threadRoom = isThreadRoom(workspace, chat.id)
  const workThread = projectThread ? undefined : workThreadOf(workspace.workThreads, chat.id)
  // A brief a DM bot handed the thread reads as her bubble, with her face.
  const briefBots = new Map<string, BotConfig>()
  if (projectThread && chat.projectId !== null) {
    for (const row of rows) {
      if (row.kind !== 'event' || row.event.type !== 'user_message' || row.event.source !== 'project_thread' || row.event.threadReason !== 'brief') continue
      const botId = threadBriefBotId(workspace, chat.projectId, messageBrief(row.event), row.event.ts)
      const bot = botId === undefined ? undefined : workspace.bots.find((entry) => entry.id === botId)
      if (bot !== undefined) briefBots.set(row.key, bot)
    }
  }
  // The thread's `@` also names its own Sessions, open ones first.
  const sessionMentions = projectThread ? projectSessionMentions(workspace, chat.id) : undefined
  const liveRows = (live: ThreadState) => projectRows(live)
  // The id alone, which keeps its identity while the whole workspace moves under it.
  const startedByThreadId = sessionThreadOf(workspace, chat.id)?.threadChatId
  // Only a Session its project thread started reads and writes at the side chat's
  // density (Single or Multiple). A standalone Session, a DM and the thread keep the
  // conversation size, and the phone keeps its touch sizes.
  const sessionDensity = !phone && startedByThreadId !== undefined
  const threadQuestion = threadRoom ? openThreadQuestion(workspace, chat.id) : null
  const threadAdvice = threadRoom ? threadQuestionAdvice(rows) : undefined
  // An answer the thread gave from a preference, which the user may replace from the project sidebar.
  const changeable = threadRoom && changeSessionAnswer !== undefined ? changeableAnswers(thread.events) : NO_CHANGEABLE
  const changingAnswer = changing === null ? undefined : changeable.get(changing)
  const openStartedBy = startedByThreadId === undefined || onOpenProjectThread === undefined
    ? undefined
    : () => onOpenProjectThread(startedByThreadId)
  // A Session's bar carries its result's own two actions, wherever the card sits (2026-10-14).
  const dockRows = sessionReady === undefined ? rows : [sessionReady]
  // Without a card that waits there is no bar, and the transcript need not measure for it.
  const hasOpenWorkDecisions = openWorkDecisions(dockRows).length > 0
  const { sessionRepos, chats } = workspace
  const readiness: SessionReadiness | undefined = askSessionRepo === undefined ? undefined : {
    excluded: (sessionId) => sessionRepos[sessionId]?.excluded,
    ask: askSessionRepo,
    updatedAt: (sessionId) => chats.find((candidate) => candidate.id === sessionId)?.lastMessageAt,
  }
  // In a Session its own row opens the diff, where Request changes and Confirm also live.
  const revealDecision = (rowKey: string, focus?: string) => {
    if (sessionReady !== undefined && rowKey === sessionReady.key) onOpenDiff?.(chatId)
    else revealRow(rowKey, focus)
  }
  // Children outlive the turn that started them, so a chat can wait with no turn running.
  // So does a turn that waits for a usage limit to reset, which lists itself as work.
  const waiting = runningTurnIds.length === 0 && (chatWaitsOnBackground(rows) || (backgroundWork[chat.id]?.length ?? 0) > 0)
  // Its Sessions run on while the work thread itself is quiet, so its Stop stays within reach.
  const runningThread = onWorkThread === undefined ? undefined : runningWorkThread(workspace, chat.id)
  const stopAll = () => {
    if (runningThread !== undefined) void onWorkThread?.({ type: 'set_work_thread_stopped', workThreadId: runningThread.id, stopped: true }).catch((cause: unknown) => toast.error(cause instanceof Error ? cause.message : 'The work thread did not stop.'))
    for (const turnId of runningTurnIds) stopTurn(turnId)
    // A turn's Stop already ends the chat's background work on the server.
    if (runningTurnIds.length === 0 && waiting) stopBackground?.(chat.id)
  }

  const project = roomOf(workspace, chat.projectId)
  // Next to `project`: a method call on it further down would hold the whole body in one cache block.
  const repoKey = `${project?.repoPaths.join('\0') ?? ''}\0${chat.checkout.mode}\0${chat.checkout.branch}`
  const singleChat = chat.mode === 'single'
  // The word for this room in its own notes: a Session is a piece of work, the thread is the project's standing chat.
  const chatNoun = projectThread ? 'project thread' : threadRoom ? 'work thread' : chat.kind === 'project' ? 'Session' : 'chat'
  const singleDefault = defaultSingleRuntime(workspace.bots)
  const offModels = useOffModels()
  const openSingleOverride = thread.overrides[SINGLE_CHAT_VOICE.id] ?? NO_OVERRIDE
  // Changes only with a new server reading, never with the text streaming beside it.
  const liveContext = liveSessionContext(thread.liveTurns)
  // Single Work's meter only: the project thread rolls over like a DM and, like a DM, has no ring.
  const contextMeter = singleChat && !threadRoom ? singleWorkContext(thread.events, openSingleOverride, workspace.bots, liveContext) : undefined
  // A DM fills the user's bubbles with her face's colour and a project thread with the
  // project's icon colour; every other room, its Sessions included, keeps the plain cloud.
  const projectColor = threadRoom ? project?.color : undefined
  const dmTints = dmBot === undefined ? undefined : dmBubbleTints(dmBot, chat.shared === true)
  const userBubbleTint = dmBot !== undefined ? dmTints?.own : projectColor === undefined ? undefined : projectBubbleTint({ color: projectColor })
  const pairBots = chat.kind === 'pair'
    ? chat.memberIds.flatMap((id) => {
        const bot = workspace.bots.find((candidate) => candidate.id === id)
        return bot === undefined ? [] : [bot]
      })
    : []
  const pairTitle = pairBots.map((bot) => bot.name).join(' and ')
  // A Browser session never runs Auto: it always names one model, the default until
  // picked, so a pin left on Auto from before reads as that concrete model.
  const browserChat = chat.kind === 'browser'
  const singleOverride = singleChatOverride(chat.kind, openSingleOverride, singleDefault)
  // Beside the ring, for the runtime the picker holds. Auto pins its pick at the first
  // turn, so before then there is no turn and no reading either.
  const promptCache = singleChat && !threadRoom ? latestPromptCache(thread.events, readSingleRuntime(singleOverride, singleDefault)) : undefined
  // No switch on a host without Auto: the picker stays open and names the model.
  const singleCanAuto = hostAuto && !browserChat &&
    !runtimeStartedBotIds(thread).includes(SINGLE_CHAT_VOICE.id) && openSingleOverride.autoResolved !== true
  // Mentions offer only who can sit in this room: Session personas in a Session. A DM
  // offers the other chat personas, as references its bot reads and nobody answers.
  const composerBots = singleChat ? NO_BOTS
    : dmBot !== undefined ? dmReferenceBots(workspace.bots, dmBot.id)
      : roomBots(workspace.bots, chat)
  const notesActions: NotesActions | undefined = onEditPersona === undefined || onUndoMemoryWrite === undefined ? undefined : {
    requestEvents,
    connected: status === 'live',
    undoWrite: (writeId, requestId) => onUndoMemoryWrite(chat.id, writeId, requestId),
    editBot: onEditPersona,
  }
  const resultActions: WorkResultActions = {
    requestEvents,
    connected: status === 'live',
    accept: (handoffId, mergeInto, version, requestId) => onConfirmGoal(handoffId, mergeInto, version, requestId),
    revise: onReviseGoal,
    retry: onRetryCompletion,
    approveFix: onApproveMergeFix,
    askCheckout: (chatId) => { askCheckoutStatus(chatId) },
  }
  const sessionLeadId = workspace.workHandoffs.find((handoff) => handoff.workChatId === chat.id)?.leadBotId
  const composerFallback = chat.kind === 'dm'
    ? (dmBot !== undefined ? [dmBot] : NO_BOTS)
    : chatFallbackTargets(chat, thread.events, workspace.bots, sessionLeadId)

  const composerFilesKey = project === undefined ? undefined : repoListingKey(project.id, chat.id)
  const composerFiles = composerFilesKey === undefined ? undefined : workspace.repoFiles[composerFilesKey]

  const canBrowseFiles = project !== undefined && (project.repoPaths.length ?? 0) > 0 && status === 'live'
  const opening = !thread.hasSnapshot

  const send: ChatPaneSend = (text, attachments, pageContexts, replyTo, quotes, sessions) =>
    sendToChat(chat.id, text, attachments, pageContexts, replyTo, quotes, sessions)

  // A subagent lies over the chat that started it, which stays mounted underneath: the
  // scroll position, the fold of each turn and an unsent draft all survive the visit.
  const subagentSummary = (childId: string) => subagentSummaryOf(workspace, childId)
  // The memoised transcript rows read the directory from context, so a settled turn
  // learns its helper ended without every row re-rendering on each streamed token.
  const listedSubagents = workspace.subagents
  const directory = (childId: string) => listedSubagents.find((child) => child.id === childId)
  const helpersOf = (childId: string) => chatSubagents(rowsOf(threadOf(workspace, childId)))
  const levels = subagentLevels(chat.id, chatSubagents(rows), subagentStage?.path ?? NO_IDS, helpersOf)
  const level = levels.at(-1)
  const covered = level !== undefined
  const coveredAttrs = covered ? COVERED : undefined
  // ⌘F finds in this pane while it holds focus, or as the focused pane when focus sits in
  // no find surface. A split's other pane, a subagent view over the chat and the phone keep
  // it closed; the Browser and the panels beside the chat take it as their own surfaces.
  const findSurface = useFindSurface(
    phone || (split && !focused) || covered ? null : () => setFind((current) => ({ summon: (current?.summon ?? 0) + 1 })),
    !phone && focused,
  )
  const sessionTitle = chat.kind === 'pair' ? pairTitle : withSessionTitle(chat).title
  const parentTitle = levels.length > 1 ? subagentTask(levels.at(-2)!.subagent.step) : (dmBot?.name ?? sessionTitle)
  const footerPadding = phone ? 'px-3 pb-[max(12px,env(safe-area-inset-bottom))]' : split ? 'px-3 pb-3' : 'px-5 pb-3'

  const doors = rail === undefined || rail.items.length === 0 ? null : (
    <RightRail items={rail.items} layout={rail.layout} onSelect={rail.onSelect} />
  )
  const closeControl = onClose === undefined ? null : (
    <IconButton icon={Cancel01Icon} label="Close pane" onClick={onClose} />
  )

  const projectId = project?.id
  // Last, after everything it could cost a memo (see the top of this component).
  useEffect(() => {
    if (projectId === undefined || status !== 'live') return
    listRepoFiles(projectId, chatId)
  }, [projectId, chatId, repoKey, status, listRepoFiles])

  // And again once a turn ends, so a file a bot just made is in Files, its search and its links.
  const working = runningTurnIds.length > 0
  const wasWorking = useRef(false)
  useEffect(() => {
    if (wasWorking.current && !working && projectId !== undefined && status === 'live') listRepoFiles(projectId, chatId)
    wasWorking.current = working
  }, [working])

  // The runtime row under the box, and the box itself, outside the footer's ternary: there
  // they would share one cache block with the ask dock, which takes the rows a token changes.
  // A DM has no row: its model is its bot's own, set in Bot settings beside the chat.
  const composerControls = singleChat ? (
    <ComposerAutoRow
      {...(singleCanAuto
        ? {
            auto: {
              checked: isAutoOn(openSingleOverride, hostAuto),
              disabled: status !== 'live',
              onChange: (checked: boolean) =>
                setChatOverride(
                  SINGLE_CHAT_VOICE.id,
                  checked ? withAuto(openSingleOverride, true) : runtimeOn(singleDefault, offModels),
                  chat.id,
                ),
            },
          }
        : {})}
      pickerOpen={!singleCanAuto || !isAutoOn(openSingleOverride, hostAuto)}
      pickerCollapsible={singleCanAuto}
      picker={
        <SingleRuntimeControl
          override={singleOverride}
          fallback={singleDefault}
          {...(browserChat ? { standard: singleDefault } : {})}
          disabled={status !== 'live'}
          onChange={(override) => setChatOverride(SINGLE_CHAT_VOICE.id, override, chat.id)}
        />
      }
    />
  ) : undefined
  const composer = (
    <Composer
      prediction={phone || waiting || thread.refreshing || thread.pending.length > 0
        ? undefined : predictionTarget(chat.id, thread.events)}
      bots={composerBots}
      commandContext={() => chatCommandContext(chat, project, thread.events, workspace.workHandoffs,
        runningTurnIds.length > 0 || sessionLive(chat.id).running || waiting || thread.pending.length > 0)}
      household={workspace.bots}
      allowBotMentions={!singleChat && !sessionDm}
      referenceMentions={chat.kind === 'dm'}
      allowWorkDestination={chat.kind === 'dm'}
      allSkillsAvailable={singleChat}
      showRecipients={!singleChat && composerShowsRecipients(chat.kind, thread.events, thread.pending.length)}
      {...(chat.kind === 'group' ? { memberIds: chat.memberIds } : {})}
      recipientsUnknown={runningTurnIds.length > 0 || thread.pending.length > 0}
      {...(steeredBot === undefined ? {} : { steeredBot })}
      {...(threadRoom ? { placeholder: 'Reply…' }
        : dmBot === undefined ? {} : { placeholder: `Message ${dmBot.name}` })}
      oneRow={dmBot !== undefined}
      touchMode={phone}
      compact={sessionDensity}
      {...(phone ? {} : { heights: 'session' as const })}
      overrides={thread.overrides}
      files={composerFiles?.files}
      filesTruncated={composerFiles?.truncated}
      skills={workspace.skills}
      {...(sessionMentions === undefined ? {} : { sessionMentions })}
      dictation={workspace.houseSettings}
      {...(!singleChat && composerFallback !== undefined ? { fallbackTargets: composerFallback } : {})}
      draftKey={chat.id}
      onSend={send}
      pageContexts={pageContexts}
      {...(reply === undefined || onRemoveReply === undefined ? {} : { replyTo: reply, onRemoveReply })}
      onRemovePageContext={onRemovePageContext}
      canSend={status === 'live' && thread.hasSnapshot}
      blockedNote={blockedNote(status, thread.hasSnapshot, opening ? chat.title : undefined)}
      running={runningTurnIds.length > 0 || runningThread !== undefined || (waiting && stopBackground !== undefined)}
      onStop={stopAll}
      autoFocus={focused && !split && !focusMode}
      {...(contextMeter === undefined ? {} : { contextMeter })}
      {...(promptCache === undefined ? {} : { promptCache })}
      {...(composerControls === undefined ? {} : { controls: composerControls })}
      // Only the pane on screen: a split shows the focused one alone.
      focusMode={focusMode && focused}
    />
  )

  return (
    <SubagentDirectory.Provider value={directory}>
      <RepoFileLinkProvider
        {...(canBrowseFiles && composerFiles !== undefined ? { files: composerFiles.files } : {})}
        open={onOpenFile ?? (() => {})}
      >
      <div
        ref={findSurface}
        data-chat-pane=""
        className="grid h-full min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_auto]"
        onPointerDown={onFocus}
        onFocusCapture={onFocus}
        data-focused={focused ? 'true' : 'false'}
      >
      <div className={`relative isolate grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_auto] ${split ? 'overflow-clip' : ''}`}>
      <div
        ref={stageRef}
        className="relative grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto] bg-bg"
        style={{ '--composer-dock': `${dockEstimate}px` } as CSSProperties}
      >
        <WorkspaceHeader
          title={level === undefined ? sessionTitle : subagentTask(level.subagent.step)}
          persona={covered ? undefined : dmBot}
          {...(covered || !namesDmRuntime(dmBot) ? {} : {
            runtime: (
              <DmRuntimePicker
                key={dmBot.id}
                bot={dmBot}
                {...(thread.overrides[dmBot.id] === undefined ? {} : { pin: thread.overrides[dmBot.id] })}
                disabled={status !== 'live'}
                onSaveBot={saveBot}
                onClearPin={() => setChatOverride(dmBot.id, {}, chat.id)}
              />
            ),
          })}
          {...(pairBots.length === 0 || covered ? {} : { pairPersonas: pairBots })}
          project={covered || inRoom || (singleChat && chat.routineId != null) ? undefined : project}
          {...(covered && subagentStage !== undefined
            ? { parent: { label: parentTitle, onClick: subagentStage.back, shrinks: true } }
            : singleChat && chat.routineId != null && onOpenRoutines !== undefined
              ? { section: 'routines' as const, parent: { label: 'Scheduled tasks', onClick: onOpenRoutines } }
              : parent === undefined ? {} : { parent })}
          projectThread={projectThread && !covered}
          {...(workThread === undefined || covered ? {} : {
            workThread: {
              icon: workThread.icon,
              ...(onOpenProjectThread === undefined || project?.threadChatId === undefined ? {} : { onOpenProject: () => onOpenProjectThread(project.threadChatId!) }),
            },
          })}
          status={status}
          overlay
          sidebarCollapsed={side === 'left' ? sidebarCollapsed : false}
          phoneBack={side === 'left' && phone}
          {...(onToggleSidebar === undefined ? {} : { onToggleSidebar })}
          trailing={
            closeControl === null && trailing === undefined && doors === null && endControl === undefined ? undefined : (
              <span className="pointer-events-auto flex items-center gap-0.5">
                {trailing}
                {doors}
                {closeControl}
                {endControl === undefined ? null : (
                  <>
                    {closeControl === null && trailing === undefined && doors === null ? null : (
                      <span aria-hidden="true" className="mx-1.5 h-4 w-px flex-none bg-line" />
                    )}
                    {endControl}
                  </>
                )}
              </span>
            )
          }
          {...(onEditProject === undefined || project === undefined ? {} : { onEditProject })}
          {...(dmBot === undefined || onEditPersona === undefined
            ? {}
            : { onEditPersona: () => onEditPersona(dmBot.id) })}
        />

        {!covered && sitsSettled(workspace, chat) && canUnsettle(chat) ? (
          // Under the pane's top edge; the phone's header still floats above it there.
          <div className="pointer-events-none absolute inset-x-0 top-3 z-[5] flex justify-center px-5 [@media(max-width:600px)]:top-[54px]">
            <div className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-line bg-surface-2 py-1 pr-1 pl-3 text-[12px] text-muted shadow-pill">
              <span>This {chatNoun} is settled</span>
              <button
                type="button"
                className="cursor-pointer rounded-button-sm border-0 bg-transparent px-2 py-px text-[12px] text-text [font:inherit] hover:bg-user-bg"
                onClick={() => setChatSettled(chat.id, false)}
              >
                Unsettle
              </button>
            </div>
          </div>
        ) : null}

        {find === null || covered ? null : (
          <div className={`${FIND_BAR_SLOT} [@media(max-width:600px)]:top-[54px]`}>
            <ThreadFindBar
              chatId={chat.id}
              connected={status === 'live'}
              findInChat={findInChat}
              requestEvents={requestEvents}
              transcript={findRef}
              summon={find.summon}
              onClose={() => setFind(null)}
            />
          </div>
        )}
        {split && !focused ? <div aria-hidden="true" className="split-focus-overlay" /> : null}
        <main className={`col-start-1 row-span-2 row-start-1 flex min-h-0 min-w-0 justify-center bg-bg ${covered ? 'invisible' : ''}`} {...coveredAttrs}>
          <NotesActionsContext.Provider value={notesActions}>
          <LiveTranscript
            key={chat.id}
            chatId={chat.id}
            liveRows={liveRows}
            bots={singleChat ? NO_BOTS : workspace.bots}
            identityBots={workspace.bots}
            skills={workspace.skills}
            hasSnapshot={thread.hasSnapshot}
            denseText={sessionDensity}
            showSpeakers={!singleChat}
            quoteAuthors={quoteNamesAuthor(chat, threadRoom)}
            {...(threadRoom && project !== undefined ? { threadProject: project } : {})}
            pinPlan={chat.kind === 'project' && !threadRoom}
            emptyNote={`Empty ${chatNoun}.${isSoloRoom(chat) ? '' : ' Mention a bot with @ to start.'}`}
            onAcceptWork={onAcceptWork}
            onRejectWork={onRejectWork}
            {...(onWorkThread === undefined ? {} : {
              workThreadControls: {
                connected: status === 'live',
                runtime: {
                  override: singleOverride,
                  fallback: singleDefault,
                  onChange: (override: ChatOverride) => setChatOverride(SINGLE_CHAT_VOICE.id, override, chat.id),
                },
                act: onWorkThread,
                onOpenChat: onOpenRelay,
              },
            })}
            {...(onOpenDiff === undefined ? {} : { onOpenDiff })}
            resultActions={resultActions}
            onOpenRelay={onOpenRelay}
            {...(onOpenReport === undefined ? {} : { onOpenReport })}
            {...(project === undefined || project.name === '' ? {} : { forwardSource: project.name })}
            showDates={chat.kind === 'pair'}
            chatKind={chat.kind}
            bubbleReplies={chat.kind === 'dm'}
            {...(dmBot === undefined ? {} : { dmBotId: dmBot.id, runningChatIds })}
            {...(userBubbleTint === undefined ? {} : { userBubbleTint })}
            {...(dmTints === undefined ? {} : { otherBubbleTint: dmTints.other })}
            {...(onReply === undefined || (chat.kind !== 'dm' && chat.kind !== 'group') ? {} : { onReply })}
            {...(onReact === undefined || chat.kind !== 'dm' ? {} : { onReact })}
            {...(onQuote === undefined || chat.kind === 'pair' ? {} : { onQuote })}
            {...(onAddToSideChat === undefined || chat.kind === 'pair' ? {} : { onAddToSideChat })}
            {...(canBrowseFiles && composerFiles !== undefined ? { repoFiles: composerFiles.files, onOpenFile } : {})}
            {...(subagentStage === undefined ? {} : { onOpenSubagents: subagentStage.open })}
            {...(isolation === undefined ? {} : { isolation })}
            {...(briefBots.size === 0 ? {} : { briefBots })}
            held={levels.length > 0}
            connected={status === 'live'}
            draftActions={outboundActions}
            revealRef={revealRowRef}
            findRef={findRef}
            {...(revealEvent === undefined ? {} : { revealEvent })}
            {...(onEventRevealed === undefined ? {} : { onEventRevealed })}
            repinRef={repinRef}
            workBarStands={sessionReady !== undefined}
            {...(hasOpenWorkDecisions ? { onWorkCardsInView } : {})}
          />
          </NotesActionsContext.Provider>
        </main>

        <footer ref={footerRef} className={`pointer-events-none relative col-start-1 row-start-2 z-[4] flex min-w-0 flex-col items-center bg-transparent ${footerPadding} ${covered ? 'invisible' : ''}`} {...coveredAttrs}>
          {/* The thread scrolls behind the frosted card; the bottom inset fades to the canvas. */}
          <div aria-hidden="true" data-composer-fade="" className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-16 bg-gradient-to-t from-bg from-50% to-transparent" />
          <div className="pointer-events-auto relative flex min-w-0 w-full flex-col items-center">
            {/* Rendered for every chat, so the footer's observer always has it to measure. */}
            <div ref={workDockRef} className="pointer-events-none absolute inset-x-0 bottom-full flex flex-col items-center">
              {/* Focus mode reads without it (2026-10-09); leaving the mode brings it back. */}
              {chat.kind === 'pair' || sessionDm || focusMode ? null : (
                <WorkDecisionDock
                  rows={dockRows}
                  inView={workCardsInView}
                  direct={sessionReady !== undefined}
                  footerRef={footerRef}
                  bots={workspace.bots}
                  onAcceptProposal={onAcceptWork}
                  onRejectProposal={onRejectWork}
                  resultActions={resultActions}
                  {...(readiness === undefined ? {} : { readiness })}
                  onReveal={revealDecision}
                />
              )}
            </div>
            {chat.kind === 'pair' || sessionDm ? (
              <div className="flex items-center gap-2.5 rounded-lg border border-line bg-surface-2 py-1 pr-1 pl-3 text-[12px] text-muted shadow-pill">
                <Icon icon={LockIcon} size={14} />
                <span>{sessionDm ? `${dmBot?.name ?? chat.title} works in Sessions now` : 'This chat is view-only'}</span>
                {runningTurnIds.length === 0 ? null : (
                  <button
                    type="button"
                    className="cursor-pointer rounded-button-sm border-0 bg-raised px-2.5 py-1 text-[12px] text-danger [font:inherit] hover:bg-user-bg"
                    onClick={stopAll}
                  >
                    Stop
                  </button>
                )}
                {onGoBack === undefined ? null : (
                  <button
                    type="button"
                    className="cursor-pointer rounded-button-sm border-0 bg-raised px-2.5 py-1 text-[12px] text-text [font:inherit] hover:bg-user-bg"
                    onClick={onGoBack}
                  >
                    Close Chat
                  </button>
                )}
              </div>
            ) : (
              <>
                <AskDock
                  rows={rows}
                  bots={workspace.bots}
                  connected={status === 'live'}
                  chatId={chat.id}
                  onAnswer={(requestId, answers) => answerUserInput(chat.id, requestId, answers)}
                  onAnswerSecret={answerSecretRequest}
                  threadQuestion={threadQuestion}
                  subagentQuestion={openSubagentQuestion(workspace, chat.id)}
                  {...(threadAdvice === undefined ? {} : { threadAdvice })}
                  {...(threadRoom && project !== undefined ? { projectName: project.name } : {})}
                  onAnswerThread={answerUserInput}
                  {...(openStartedBy === undefined ? {} : { routedToThread: { onOpen: openStartedBy } })}
                  changeAnswer={changing === null || changingAnswer === undefined || changeSessionAnswer === undefined ? null : {
                    noteId: changing,
                    answer: changingAnswer,
                    // The card leaves once the thread records the change; a refusal comes back as a notice.
                    onSubmit: (answers) => changeSessionAnswer(chat.id, changingAnswer.requestId, answers),
                    onCancel: () => onChangeAnswer?.(null),
                  }}
                />
                {composer}
              </>
            )}
          </div>
        </footer>
        {subagentStage === undefined ? null : levels.map((open, index) => {
          const childId = open.subagent.step.subagent?.childChatId
          return (
            <SubagentView
              key={open.subagent.step.key}
              subagent={open.subagent}
              state={subagentStateOf(open.subagent, subagentSummary)}
              summary={childId === undefined ? undefined : subagentSummary(childId)}
              bots={workspace.bots}
              starter={singleChat ? undefined : workspace.bots.find((bot) => bot.id === open.subagent.botId)}
              connected={status === 'live'}
              denseText={sessionDensity}
              footerPadding={footerPadding}
              covered={index < levels.length - 1}
              load={subagentStage.load}
              onOpenChild={subagentStage.open}
              onOpenParent={subagentStage.back}
            />
          )
        })}
      </div>
      {panel}
      </div>
      </div>
      </RepoFileLinkProvider>
    </SubagentDirectory.Provider>
  )
}

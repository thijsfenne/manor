import {
  ARCHIVE_RETENTION_MS,
  daysToMs,
  DEFAULT_PROJECT_COLOR,
  DEFAULT_PROJECT_ICON,
  HOME_PROJECT_ID,
  SIDE_CHAT_VOICE,
  isDoneWorkThreadItem,
  isDoneWorkThreadPhase,
  isInThreadOnly,
  isOpenWorkThread,
  workThreadItemPhase,
  workThreadOf,
} from '@manor/contracts'
import type { BotConfig, Chat, Project, ProjectIcon, SubagentSummary, ThreadEvent, UserInputAnswers, UserInputQuestion, WorkHandoff, WorkThread, WorkThreadPlanItem } from '@manor/contracts'
import { IDLE, type ChatActivity } from './activityState'
import { projectLettersField } from './projectLetters'
import { reuseRows } from './rowReuse'
import { backgroundReason, needsUser, sessionGroup, sessionMark, sessionStatus, QUIET_SESSION, type SessionLive, type SessionStatus } from './sessionStatus'
import { landingAsks } from './threadLanding'
import { emptyThread, type ThreadState } from './threadState'
import type { SessionMark } from './transcriptState'
import type { WorkspaceState } from './workspaceState'
import type { QuietThread, QuietWorkspace, ThreadShape, WorkspaceShape } from './quietState'

export function threadOf(state: QuietWorkspace, chatId: string): QuietThread
export function threadOf(state: WorkspaceState, chatId: string): ThreadState
export function threadOf(state: WorkspaceShape, chatId: string): ThreadShape
export function threadOf(state: WorkspaceShape, chatId: string): ThreadShape {
  return state.threads[chatId] ?? emptyThread
}

/**
 * The roster plus the one voice that is not on it: the side chat's, which is a model
 * rather than a persona and so has no row to be listed in. One reader, which names
 * a speaker rather than offering one: the side chat panel labelling whoever spoke.
 * Everywhere else reads `state.bots`.
 */
export const wholeRoster = (state: WorkspaceShape): BotConfig[] => [...state.bots, SIDE_CHAT_SPEAKER]

/**
 * The side voice as the naming surface needs it: an id, a name and a colour, with
 * the rest filled in so it satisfies `BotConfig`. It never reaches a driver, so none
 * of the rest is read.
 */
export const SIDE_CHAT_SPEAKER: BotConfig = {
  ...SIDE_CHAT_VOICE,
  character: '',
  driver: 'grok',
  effort: 'medium',
  allowedTools: [],
  mcpServers: [],
  memoryScope: false,
  description: '',
  role: '',
  isCos: false,
}

/** What the transcript renders: the open chat, or nothing pretending to be a chat. */
export function openThread(state: QuietWorkspace): QuietThread
export function openThread(state: WorkspaceState): ThreadState
export function openThread(state: WorkspaceShape): ThreadShape {
  return state.openChatId === null ? emptyThread : threadOf(state, state.openChatId)
}

export const activityOf = (state: Pick<WorkspaceShape, 'activity'>, chatId: string): ChatActivity =>
  state.activity[chatId] ?? IDLE

/** One parent's working children as its sidebar row nests them. */
export interface SubagentGroup {
  /**
   * Every running child, plus a finished one whose own child still runs so that one
   * does not hang loose, in start order with each child's own children right under it.
   * A finished line leaves the sidebar; the subagent view keeps the full record.
   */
  children: SidebarSubagent[]
  /** How far below the row a child sits: 0 for its own, 1 for a child's child. */
  depth: Record<string, number>
}

/**
 * One row under a sidebar chat: a Manor-run child, or a provider's own helper, which
 * has no thread or chosen model and is listed only while it runs.
 */
export type SidebarSubagent = Pick<SubagentSummary, 'id' | 'parentChatId' | 'toolCallId' | 'driver' | 'title' | 'state' | 'startedAt'>
  & Partial<Pick<SubagentSummary, 'model' | 'effort'>>

/** Every child the sidebar can draw. A provider-run helper's id is its chat and launch call, never a chat id. */
export function sidebarSubagentRows(state: Pick<WorkspaceShape, 'subagents' | 'nativeSubagents'>): SidebarSubagent[] {
  return [
    ...state.subagents,
    ...state.nativeSubagents.map((helper) => ({ ...helper, id: `${helper.parentChatId}:${helper.toolCallId}`, state: 'running' as const })),
  ]
}

/**
 * A listed child's line of descent, the row's own child first and this one last.
 * Stops at the first parent that is not itself a listed child, which is the chat
 * whose sidebar row carries the whole line.
 */
export function subagentLineage<Child extends Pick<SubagentSummary, 'id' | 'parentChatId'>>(subagents: readonly Child[], childId: string): Child[] {
  const byId = new Map(subagents.map((child) => [child.id, child]))
  const line: Child[] = []
  for (let child = byId.get(childId); child !== undefined && !line.includes(child); child = byId.get(child.parentChatId)) {
    line.unshift(child)
  }
  return line
}

/** Every chat a child's open question waits in: its line of descent's top, never the child. */
function subagentAskChats(subagents: readonly SubagentSummary[]): Set<string> {
  return new Set(subagents.flatMap((child) =>
    child.ask === undefined ? [] : [subagentLineage(subagents, child.id)[0]!.parentChatId]))
}

/**
 * The directory's word on a child, or what its own snapshot says once it fell off that
 * list. A snapshot from while it ran says nothing a launch row does not.
 */
export function subagentSummaryOf(state: Pick<WorkspaceShape, 'subagents' | 'threads'>, childId: string): SubagentSummary | undefined {
  const listed = state.subagents.find((child) => child.id === childId)
  if (listed !== undefined) return listed
  const stored = state.threads[childId]?.subagent
  return stored?.state === 'running' ? undefined : stored
}

/** The question a child under this chat waits on, oldest child first. */
export interface SubagentQuestion {
  /** The child's own chat: the broker holds the turn there, so the answer goes there too. */
  childChatId: string
  title: string
  requestId: string
  questions: UserInputQuestion[]
  /** How many further children wait behind this one. */
  more: number
}

/**
 * A child's question, nested children included. It stands in the chat at the top of
 * its line and never in the child's own view, which takes nothing from the user.
 */
export function openSubagentQuestion(state: Pick<WorkspaceShape, 'subagents'>, chatId: string): SubagentQuestion | null {
  const asking = state.subagents
    .filter((child) => child.ask !== undefined && subagentLineage(state.subagents, child.id)[0]?.parentChatId === chatId)
    .sort((a, b) => a.startedAt - b.startedAt)
  const first = asking[0]
  if (first?.ask === undefined) return null
  return { childChatId: first.id, title: first.title, requestId: first.ask.requestId, questions: first.ask.questions, more: asking.length - 1 }
}

/**
 * The sidebar's working children by the chat whose row shows them; a parent with
 * nothing running has no entry. A child's child has no row of its own to hang off,
 * so it nests under the row its line of descent starts from.
 */
export function subagentGroups(state: WorkspaceShape): Record<string, SubagentGroup> {
  const groups: Record<string, SubagentGroup> = {}
  const rows = sidebarSubagentRows(state)
  const lines = new Map(rows.map((child) => [child.id, subagentLineage(rows, child.id)]))
  // A running child keeps its whole line up to the row in view. The server stops a
  // child's own children when it ends, so a finished parent only stands here for the
  // directory update between its end and theirs.
  const working = new Set(rows
    .filter((child) => child.state === 'running')
    .flatMap((child) => lines.get(child.id)!.map((ancestor) => ancestor.id)))
  // Ordered by the start of each ancestor in turn, so a child's children follow it.
  const ordered = rows.filter((child) => working.has(child.id)).sort((a, b) => {
    const left = lines.get(a.id)!
    const right = lines.get(b.id)!
    for (let at = 0; at < Math.min(left.length, right.length); at++) {
      if (left[at] !== right[at]) return left[at]!.startedAt - right[at]!.startedAt
    }
    return left.length - right.length
  })
  for (const child of ordered) {
    const line = lines.get(child.id)!
    const group = groups[line[0]!.parentChatId] ??= { children: [], depth: {} }
    if (line.length > 1) group.depth[child.id] = line.length - 1
    group.children.push(child)
  }
  return groups
}

/**
 * The instant every list sorts a chat on. A working chat holds the position its run
 * started at instead of riding `lastMessageAt`, which every streamed message bumps:
 * two chats working at once would trade places for the whole run. It takes its real
 * place once the run ends, which is one move on a real event instead of a shuffle.
 */
export const orderAt = (state: Pick<WorkspaceShape, 'activity'>, chat: Chat): number => {
  const activity = activityOf(state, chat.id)
  return activity.runningTurns.length > 0 && activity.runStartedAt !== null
    ? activity.runStartedAt
    : chat.lastMessageAt
}

export const chatOf = (state: Pick<WorkspaceShape, 'chats'>, chatId: string | null): Chat | null =>
  chatId === null ? null : (state.chats.find((chat) => chat.id === chatId) ?? null)

/** The three state marks a listed chat shows at rest: a running turn, an open question, an unread answer. */
export interface ChatStanding {
  unread: boolean
  running: boolean
  /** A question of this chat's is open and nobody has answered it. */
  waiting: boolean
}

/**
 * A chat's own reading of its standing, for a sidebar card with no Session status to read.
 * A Session's marks come from `overviewMarks`.
 */
export const standingOf = (activity: ChatActivity): ChatStanding => ({
  unread: activity.unread,
  running: activity.runningTurns.length > 0,
  waiting: activity.awaitingInput.length > 0,
})

export interface SidebarChat extends ChatStanding {
  chat: Chat
  /**
   * The row the stage belongs to, from the click rather than from the snapshot that
   * answers it. A chat being opened is therefore selected while its transcript is
   * still in flight, and the one it replaces is not, so exactly one row is ever lit
   * and the click is answered at once. That a snapshot is still coming is the
   * stage's news to break, not the list's.
   */
  selected: boolean
}

/** The chat the stage is on or heading to, which is the row a list lights. */
const selectedChatId = (state: Pick<WorkspaceShape, 'openChatId' | 'pendingChatId'>) => state.pendingChatId ?? state.openChatId

/**
 * The slices the listed-chat selectors read: `inbox`, `projectThreads`, `chatList` and
 * `sitsSettled`. They are typed by it, so one that reads another slice does not compile.
 */
const LISTED_SLICES = [
  'chats', 'projects', 'bots', 'workHandoffs', 'workThreads', 'activity', 'subagents', 'backgroundWork', 'houseSettings', 'openChatId', 'pendingChatId',
] as const satisfies readonly (keyof WorkspaceShape)[]

export type ListedState = Pick<WorkspaceShape, (typeof LISTED_SLICES)[number]>

/**
 * A selector that narrows a workspace to those slices and hands back its previous answer
 * until one of them moves. A streamed text frame changes only `threads`, which no list
 * reads, so a list memoized on this answer holds still through a reply; memoized on the
 * workspace it rebuilt, and redrew every row, on every frame.
 */
export function createListedState(): (state: ListedState) => ListedState {
  let last: ListedState | null = null
  return (state) => {
    if (last !== null && LISTED_SLICES.every((slice) => last![slice] === state[slice])) return last
    last = {
      chats: state.chats, projects: state.projects, bots: state.bots, workHandoffs: state.workHandoffs, workThreads: state.workThreads,
      activity: state.activity, subagents: state.subagents, backgroundWork: state.backgroundWork,
      houseSettings: state.houseSettings, openChatId: state.openChatId, pendingChatId: state.pendingChatId,
    }
    return last
  }
}

/** One inbox row: the same chat the sidebar knows, plus the room it lives in. */
export interface InboxChat extends SidebarChat {
  /**
   * The room, flattened onto the row: a flat list has no accordion above it to say
   * which project a chat belongs to, so every row wears the project's own name,
   * icon and colour. Flattened rather than carrying the `Project`, because a chat
   * whose project the directory has not listed still has to render as something.
   */
  projectName: string
  projectIcon: ProjectIcon
  /** The project's repo icon link, drawn in place of the glyph while it loads. */
  projectIconSrc?: string
  /** The project's letters, drawn in place of the glyph (`markLetters`). */
  projectLetters?: string
  projectColor: string
  /** The Session has no project: its room is the memory system, which reads as "No project". */
  noProject?: true
  /** Started by its project's thread; the Mac's inbox names that, and the phone leaves the row out. */
  viaThread?: true
}

export interface Inbox {
  unsettled: InboxChat[]
  settled: InboxChat[]
  /** Archived project chats, newest archive first. The accordion hides when this is empty. */
  archived: InboxChat[]
  /** How long an archived chat stays restorable, as saved in Settings. */
  archiveKeepMs?: number
}

export type InboxSettleLanding =
  | { kind: 'chat'; chatId: string }
  | { kind: 'new-chat' }

/**
 * Where the stage should land when its active inbox chat is settled. Prefer the row
 * below, so working down the list keeps moving forward; at the bottom, keep the last
 * remaining row. An emptied inbox becomes a new draft; the workspace chooses its room
 * by the same rule as every other New chat entrance.
 */
export function inboxSettleLanding(
  unsettled: readonly InboxChat[],
  settledChat: Chat,
): InboxSettleLanding | undefined {
  const index = unsettled.findIndex((entry) => entry.chat.id === settledChat.id)
  if (index < 0) return undefined
  const next = unsettled[index + 1] ?? unsettled[index - 1]
  if (next !== undefined) return { kind: 'chat', chatId: next.chat.id }
  return settledChat.projectId === null ? undefined : { kind: 'new-chat' }
}

/**
 * Whether a chat is done with. Only a project chat can be: a dm and a group are
 * endless threads, and one carrying a stamp from before that rule still reads as
 * unsettled here — the store no longer writes them, this ignores the ones it did.
 */
// A run settles the same way a project chat does, and is born settled when a
// repeating routine did not ask to be told. A dm and a group never settle.
export const isSettled = (chat: Chat): boolean =>
  (chat.kind === 'project' || chat.kind === 'run') && chat.settledAt !== null

/**
 * Whether a chat sits under Settled as its settle control shows it. A Session reads its
 * shared status, so a confirmed result the user did not stamp is settled here too; any
 * other chat keeps its own stamp. A quiet `done` Session was never settled,
 * so it stays live here and keeps Settle (2026-11-24).
 */
export function sitsSettled(state: Pick<ListedState, 'projects' | 'workHandoffs' | 'workThreads' | 'activity' | 'subagents' | 'backgroundWork'>, chat: Chat, live = sessionLiveOf(state)) {
  const handoff = handoffIndex(state).byWorkChat.get(chat.id)
  if (handoff === undefined) return isSettled(chat)
  return isSettledStatus(sessionStatus(handoff, chat, live(chat.id)))
}

const isSettledStatus = (status: SessionStatus): boolean => status === 'confirmed' || status === 'settled'

/**
 * A project chat is a Session, and the server titles it "New chat" until a title is
 * written. The row says what it is meanwhile; the stored title stays the server's.
 */
export const withSessionTitle = (chat: Chat): Chat =>
  chat.kind === 'project' && chat.title === 'New chat' ? { ...chat, title: 'New Session' } : chat

/**
 * Whether a settled chat can be put back on the inbox. A project chat always can:
 * settling it is the user's own act and the way back belongs with it. A run never
 * can: it is not an inbox row, so an unsettle would invent one.
 */
export const canUnsettle = (chat: Chat): boolean => chat.kind !== 'run'

/**
 * Opening a finished run is reading it, and the settle stamp keeps it out of pushes.
 * A turn still in flight waits: settling mid-run would hide a finish you have
 * not actually seen yet if you leave before it ends.
 */
export const shouldSettleOpenRun = (chat: Chat, running: boolean): boolean =>
  chat.kind === 'run' && chat.settledAt === null && !running

/** Client-side alias for the server's default archive retention window. */
export const ARCHIVE_KEEP_MS = ARCHIVE_RETENTION_MS

/**
 * Past its restore window, so the list drops it before the hourly sweep deletes it.
 * `keepMs` is the window saved in Settings; the default stands in before it arrives.
 */
export const isArchiveExpired = (archivedAt: number, now: number, keepMs = ARCHIVE_KEEP_MS): boolean =>
  now - archivedAt >= keepMs

/**
 * Every *project* chat as one flat list, split by whether it has been settled,
 * newest activity first on both sides. The split is the client's: the server orders
 * on `lastMessageAt` and says nothing about which list a chat belongs in, so
 * settling one moves it between these two without a round trip. A dm, a group
 * and a run are left out: the first two never settle, and a run already has a
 * row under its routine.
 */
export function inbox(state: ListedState, options: { hideThreadSessions?: boolean } = {}): Inbox {
  const rooms = new Map<string, Project>()
  const threads = new Set<string>()
  for (let i = 0; i < state.projects.length; i += 1) {
    const project = state.projects[i]!
    rooms.set(project.id, project)
    if (project.threadChatId !== undefined) threads.add(project.threadChatId)
  }
  // A work thread hangs under its project's row, on the Mac and the phone alike.
  const workThreads = new Map(state.workThreads.map((thread) => [thread.chatId, thread]))
  // A project thread has its own row above the list (2026-10-10). The sessions it
  // started stay out of the Mac's list, whose project row carries their state.
  // A hidden project's archived thread stays out as well: it is not a Session, and the
  // project comes back through + in Projects. Its Sessions have no project row to carry
  // them, so they are listed here like any other.
  const liveThreads = new Set<string>()
  for (let i = 0; i < state.chats.length; i += 1) {
    const chat = state.chats[i]!
    if (chat.archivedAt === null && threads.has(chat.id)) liveThreads.add(chat.id)
  }
  const { byWorkChat, threadStarted } = handoffIndex(state)
  const live = sessionLiveOf(state)
  const selectedId = selectedChatId(state)
  const hideThread = options.hideThreadSessions === true

  const unsettledItems: { row: InboxChat; at: number }[] = []
  const settledItems: { row: InboxChat; at: number }[] = []
  const archivedItems: { row: InboxChat; at: number }[] = []

  for (let i = 0; i < state.chats.length; i += 1) {
    const chat = state.chats[i]!
    // Runs live under their routine, never here. Notify lights the routine orb;
    // putting the same thread in the inbox was a second row for the same work.
    if (chat.kind !== 'project' || threads.has(chat.id) || workThreads.has(chat.id)) continue
    const threadHandoff = threadStarted.get(chat.id)
    const isViaThread = threadHandoff !== undefined
      && liveThreads.has(workThreads.get(threadHandoff.sourceChatId)?.sourceChatId ?? threadHandoff.sourceChatId)
    if (hideThread && isViaThread) continue

    const activity = activityOf(state, chat.id)
    const handoff = byWorkChat.get(chat.id)
    const session = live(chat.id)
    const status = handoff === undefined ? 'closed' : sessionStatus(handoff, chat, session)
    // A Session's marks come from its shared status, so its sidebar card says what its Work
    // card and overview row say, settled included. A plain chat, or a closed Session no
    // list shows, keeps the chat's own reading.
    const marks = status === 'closed'
      ? { ...standingOf(activity), waiting: session.asking }
      : overviewMarks(status, activity.unread)
    const project = chat.projectId === null ? undefined : rooms.get(chat.projectId)
    const row: InboxChat = {
      chat: withSessionTitle(chat),
      projectName: project?.name ?? '',
      projectIcon: project?.icon ?? DEFAULT_PROJECT_ICON,
      ...(project?.repoIconSrc === undefined ? {} : { projectIconSrc: project.repoIconSrc }),
      ...projectLettersField(project),
      projectColor: project?.color ?? DEFAULT_PROJECT_COLOR,
      ...(isHomeRoom(chat.projectId) ? { noProject: true as const } : {}),
      selected: selectedId === chat.id,
      ...marks,
      ...(isViaThread ? { viaThread: true as const } : {}),
    }

    const at = orderAt(state, chat)
    if (chat.archivedAt !== null) archivedItems.push({ row, at })
    // `sitsSettled`, on the status already worked out above.
    else if (handoff === undefined ? isSettled(chat) : isSettledStatus(status)) settledItems.push({ row, at })
    else unsettledItems.push({ row, at })
  }

  unsettledItems.sort((a, b) => b.at - a.at)
  settledItems.sort((a, b) => b.at - a.at)
  archivedItems.sort((a, b) => (b.row.chat.archivedAt ?? 0) - (a.row.chat.archivedAt ?? 0) || b.at - a.at)

  return {
    unsettled: unsettledItems.map((item) => item.row),
    settled: settledItems.map((item) => item.row),
    archived: archivedItems.map((item) => item.row),
    archiveKeepMs: state.houseSettings === null ? ARCHIVE_KEEP_MS : daysToMs(state.houseSettings.archiveRetentionDays),
  }
}

const inboxRowKey = (row: InboxChat): string => row.chat.id

/**
 * One list's inbox across rebuilds. Every stored event of any chat moves that chat's
 * `lastMessageAt`, so `inbox` builds every row again; a row that says what it said before
 * is handed back as the same object, and a memoized row then holds still. Hold one per list.
 */
export function createInboxMemory(): { reuse(next: Inbox): Inbox } {
  let previous: Inbox | undefined
  return {
    reuse(next) {
      previous = {
        ...next,
        unsettled: reuseRows(previous?.unsettled, next.unsettled, inboxRowKey),
        settled: reuseRows(previous?.settled, next.settled, inboxRowKey),
        archived: reuseRows(previous?.archived, next.archived, inboxRowKey),
      }
      return previous
    },
  }
}

interface HandoffIndex {
  projects: readonly Project[]
  workThreads: readonly WorkThread[]
  /** The first handoff naming each Session chat, as `workHandoffs.find` would pick it. */
  byWorkChat: ReadonlyMap<string, WorkHandoff>
  /** The same chats' handoffs, kept only where a project or work thread started them. */
  threadStarted: ReadonlyMap<string, WorkHandoff>
  /** Unaccepted proposals with no workChat yet, grouped by `sourceChatId`. */
  proposalsBySource: ReadonlyMap<string, readonly WorkHandoff[]>
}

const handoffIndexes = new WeakMap<readonly WorkHandoff[], HandoffIndex>()

/**
 * Handoffs keyed by their Session's chat, built once per directory. The sidebar lists
 * ask once per chat, and a scan of every handoff for each of ~1,000 chats is what made
 * a chat switch or a directory broadcast recompute for tens of milliseconds.
 */
export function handoffIndex(state: Pick<WorkspaceShape, 'projects' | 'workHandoffs' | 'workThreads'>): HandoffIndex {
  const cached = handoffIndexes.get(state.workHandoffs)
  if (cached?.projects === state.projects && cached.workThreads === state.workThreads) return cached
  const threadOfProject = new Map(state.projects.flatMap((project) => project.threadChatId === undefined ? [] : [[project.id, project.threadChatId] as const]))
  const workThreadChats = new Set(state.workThreads.map((thread) => thread.chatId))
  const byWorkChat = new Map<string, WorkHandoff>()
  const threadStarted = new Map<string, WorkHandoff>()
  const proposalsBySource = new Map<string, WorkHandoff[]>()
  for (const handoff of state.workHandoffs) {
    if (handoff.workChatId === null) {
      if (handoff.supersededById === undefined) {
        let list = proposalsBySource.get(handoff.sourceChatId)
        if (list === undefined) {
          list = []
          proposalsBySource.set(handoff.sourceChatId, list)
        }
        list.push(handoff)
      }
      continue
    }
    if (!byWorkChat.has(handoff.workChatId)) byWorkChat.set(handoff.workChatId, handoff)
    const thread = threadOfProject.get(handoff.projectId)
    if (thread !== undefined && (thread === handoff.sourceChatId || workThreadChats.has(handoff.sourceChatId)) && !threadStarted.has(handoff.workChatId)) {
      threadStarted.set(handoff.workChatId, handoff)
    }
  }
  const index = { projects: state.projects, workThreads: state.workThreads, byWorkChat, threadStarted, proposalsBySource }
  handoffIndexes.set(state.workHandoffs, index)
  return index
}

/** Whether this chat is a project's curated thread. */
export const isProjectThread = (state: WorkspaceShape, chatId: string): boolean =>
  state.projects.some((project) => project.threadChatId === chatId)

/** Whether this chat starts and keeps its own Sessions: a project's thread, or a work thread in it. */
export const isThreadRoom = (state: Pick<WorkspaceShape, 'projects' | 'workThreads'>, chatId: string): boolean =>
  state.projects.some((project) => project.threadChatId === chatId) || workThreadOf(state.workThreads, chatId) !== undefined

/**
 * The live project or work thread that started this session, with the handoff that links them. A
 * hidden project's Session stands alone. Typed by the slices it reads, here and on the
 * selectors below, so a caller that memoizes can name exactly those as its dependencies.
 */
export function sessionThreadOf(state: Pick<WorkspaceShape, 'projects' | 'workHandoffs' | 'workThreads' | 'chats'>, chatId: string): { project: Project; threadChatId: string; handoff: WorkHandoff } | undefined {
  const handoff = handoffIndex(state).threadStarted.get(chatId)
  const project = handoff === undefined ? undefined : state.projects.find((entry) => entry.id === handoff.projectId)
  if (handoff === undefined || project?.threadChatId === undefined) return undefined
  const workThread = workThreadOf(state.workThreads, handoff.sourceChatId)
  if (workThread !== undefined && chatOf(state, workThread.chatId)?.archivedAt === null) return { project, threadChatId: workThread.chatId, handoff }
  return chatOf(state, project.threadChatId)?.archivedAt === null ? { project, threadChatId: project.threadChatId, handoff } : undefined
}

/**
 * The DM bot who wrote a brief the project thread was handed, so the brief reads as her
 * message. The thread's wake carries the brief's task word for word, so that text and the
 * hand-over time find it in the thread's project; the newest match wins. A brief from anywhere else has none.
 */
export function threadBriefBotId(state: Pick<WorkspaceShape, 'workHandoffs' | 'chats'>, projectId: string, text: string, ts: number): string | undefined {
  const task = text.trim()
  let found: WorkHandoff | undefined
  for (const handoff of state.workHandoffs) {
    if (handoff.projectId !== projectId || handoff.forwardedAt === undefined || handoff.forwardedAt > ts || handoff.authorBotId === undefined) continue
    if ((handoff.task ?? handoff.kickoff ?? handoff.title).trim() !== task) continue
    if (chatOf(state, handoff.sourceChatId)?.kind !== 'dm') continue
    if (found === undefined || handoff.forwardedAt > (found.forwardedAt ?? 0)) found = handoff
  }
  return found?.authorBotId
}

/**
 * What runs in a chat right now, as every Session reader takes it. The card reads it
 * through `projectWorkHandoffs`, the overview and the project row read it directly.
 * Running counts a turn and the work it started that outlives the turn (a Manor helper,
 * or a provider's helper or shell in its live session); background is that work alone,
 * once no turn runs.
 */
export const sessionLiveOf = (state: Pick<WorkspaceShape, 'activity' | 'subagents' | 'backgroundWork'>): ((chatId: string) => SessionLive) => {
  // Built once per reader, which then asks about every listed chat.
  const helping = new Set(state.subagents.flatMap((child) => child.state === 'running' ? [child.parentChatId] : []))
  const childAsks = subagentAskChats(state.subagents)
  return (chatId: string) => {
    const activity = state.activity[chatId] ?? IDLE
    const turn = activity.runningTurns.length > 0
    const background = Object.hasOwn(state.backgroundWork, chatId) || helping.has(chatId)
    return {
      running: turn || background,
      background: !turn && background,
      asking: activity.awaitingInput.length > 0 || childAsks.has(chatId),
    }
  }
}

/** What a chat's ended turn left running: its live session's work and its running Manor children. */
const backgroundWorkOf = (state: Pick<WorkspaceShape, 'subagents' | 'backgroundWork'>, chatId: string) => [
  ...state.backgroundWork[chatId] ?? [],
  ...state.subagents.flatMap((child) => child.state === 'running' && child.parentChatId === chatId ? [{ title: child.title, kind: 'agent' as const }] : []),
]

/**
 * The overview group a project session stands in. `waiting` reads Needs you, the user's
 * move; `working` also holds a quiet `done` Session, which has not ended until it is
 * settled; `background` reads Waiting, on work the Session started; `settled` holds the
 * settled and confirmed ones (2026-11-28).
 */
export type SessionOverviewGroup = 'waiting' | 'working' | 'background' | 'settled'

/** What a row says of its Session, in one word of its own. `SESSION_ROW_TEXT` holds the ones the user reads. */
export type SessionRowState =
  | 'working' | 'question' | 'attention' | 'ready' | 'blocked' | 'proposed' | 'goal' | 'failed' | 'stopped'
  | 'waiting' | 'planned' | 'idle' | 'merged' | 'done' | 'dropped'

/** One row of a project thread's session overview, wearing the sidebar card's state marks. */
export interface SessionOverviewRow extends ChatStanding {
  /** The session's chat id, or the key of the card in the thread that this row leads to. */
  key: string
  title: string
  /** Null while there is no Session: a proposal, a work thread's goal, or a Session it only planned or dropped. */
  chat: Chat | null
  /** The same reading the session's card in the thread shows. */
  status: SessionStatus
  /** The dot its row in the thread wears, which also tells a failed or stopped turn from a finished one. */
  mark: SessionMark
  state: SessionRowState
  /** Whose mark stands at the end of the row; none for a Multiple Session or a goal. */
  driver?: BotConfig['driver']
  /** The Session that proposed this one, when one did. The thread's own proposals have none. */
  sourceChatId?: string
  /**
   * The newest line said in the session, or a proposal's goal; empty before anyone spoke.
   * A Session in `background` says what it waits on instead.
   */
  line: string
  /** When it last moved, the way the sidebar orders it. A running turn's start, else its last message. */
  at: number
}

/** A work thread as its project's lists show it. */
export interface WorkThreadOverview {
  thread: WorkThread
  chat: Chat
  /** Its Sessions in the plan's order, also the ones not started and the ones dropped. */
  rows: SessionOverviewRow[]
  /** What the thread itself waits on the user for: its goal, a decision, or a question of its own. */
  asks: SessionOverviewRow | null
  /** Sessions confirmed or dropped. */
  done: number
}

export interface SessionOverview extends Record<SessionOverviewGroup, SessionOverviewRow[]> {
  /** The project's work threads, whose Sessions stand in none of the lists above. */
  threads: WorkThreadOverview[]
  /**
   * The thread's Sessions the user archived, newest archived first. The sidebar list leaves
   * these out on the Mac (a thread's Sessions live in this overview), so this is the only
   * place a restore can be offered. Not grouped: an archived Session has no standing.
   */
  archived: SessionOverviewRow[]
  /** The retention window from Settings, so the view can drop a row past its restore window. */
  archiveKeepMs: number
}

type OverviewState = Pick<WorkspaceShape, 'projects' | 'chats' | 'workHandoffs' | 'workThreads' | 'activity' | 'subagents' | 'backgroundWork' | 'houseSettings'>

/**
 * The sessions a project thread started, newest first, in the groups its overview
 * shows (decided 2026-10-11), each from the Session's shared status. Needs you holds
 * a proposal to accept, a question, a result to confirm or a blocked commit, all of them
 * the user's move; a question counts even mid-turn. Working is a running turn. Waiting
 * (2026-11-18) is a turn that ended while work it started still runs (a Manor helper, or
 * a provider's helper or shell in its live session), whose end wakes it; the overview
 * shows that fold only while it has rows. Settled is the stamp, the user's or Manor's
 * quiet re-settle, or a result they confirmed. A Session gone quiet without a result and
 * never settled stays under Working, read as Done (2026-11-28). Sessions of the
 * project that the thread did not start are ordinary sessions and stay in the sidebar list.
 *
 * Inside a work thread the same groups hold that thread's own Sessions (2026-12-26): a
 * planned one stands under Waiting, a dropped one under Settled, and its goal under Needs
 * you while it waits for approval.
 */
export function projectSessionOverview(state: OverviewState, threadChatId: string): SessionOverview {
  const groups: SessionOverview = {
    waiting: [], working: [], background: [], settled: [], archived: [], threads: [],
    archiveKeepMs: state.houseSettings === null ? ARCHIVE_KEEP_MS : daysToMs(state.houseSettings.archiveRetentionDays),
  }
  const workThread = workThreadOf(state.workThreads, threadChatId)
  if (workThread === undefined && !state.projects.some((entry) => entry.threadChatId === threadChatId)) return groups
  const live = sessionLiveOf(state)
  const { threadStarted, proposalsBySource } = handoffIndex(state)
  const rows: SessionOverviewRow[] = []
  for (const chat of state.chats) {
    if (chat.kind !== 'project') continue
    const handoff = threadStarted.get(chat.id)
    if (handoff?.sourceChatId !== threadChatId) continue
    if (chat.archivedAt !== null) groups.archived.push(archivedRow(state, chat))
    else if (workThread === undefined) rows.push(sessionRow(state, chat, handoff, live(chat.id)))
  }
  if (workThread !== undefined) {
    const own = workThreadOverview(state, workThread, live)
    if (own?.asks != null) rows.push(own.asks)
    // An archived one stands under Archived, where it can be restored.
    rows.push(...own?.rows.filter((row) => row.chat?.archivedAt == null) ?? [])
  } else {
    // A proposal has no chat yet, so it is found from its handoff; Accept turns it into the session's row.
    for (const handoff of proposalsBySource.get(threadChatId) ?? []) {
      if (sessionStatus(handoff, undefined, QUIET_SESSION) === 'proposed') rows.push(proposalRow(handoff, handoff.title))
    }
    for (const thread of state.workThreads) {
      if (thread.sourceChatId !== threadChatId || thread.state === 'rejected') continue
      const listed = workThreadOverview(state, thread, live)
      if (listed !== null && listed.chat.archivedAt === null) groups.threads.push(listed)
      else if (listed !== null) groups.archived.push(archivedRow(state, listed.chat))
    }
  }
  groups.archived.sort((a, b) => (b.chat?.archivedAt ?? 0) - (a.chat?.archivedAt ?? 0))
  for (const row of rows.sort((a, b) => b.at - a.at)) {
    const group = overviewGroup(row.status)
    if (group !== null) groups[group].push(row)
  }
  return groups
}

const archivedRow = (state: Pick<WorkspaceShape, 'activity'>, chat: Chat): SessionOverviewRow => ({
  key: chat.id, title: chat.title, chat, status: 'closed', mark: 'done', state: 'done', ...driverOf(chat),
  line: chat.lastMessagePreview ?? '', at: orderAt(state, chat), unread: false, running: false, waiting: false,
})

const driverOf = (chat: Chat): { driver?: BotConfig['driver'] } =>
  chat.mode === 'single' && chat.singleDriver !== undefined ? { driver: chat.singleDriver } : {}

function sessionRow(state: OverviewState, chat: Chat, handoff: WorkHandoff, live: SessionLive): SessionOverviewRow {
  const status = sessionStatus(handoff, chat, live)
  // A legacy proposal owned its chat before Accept; it still leads to its card, not the chat.
  if (status === 'proposed') return proposalRow(handoff, chat.title)
  const mark = sessionMark(handoff, chat, live)
  return {
    key: chat.id, title: chat.title, chat, status, mark, state: rowState(status, mark, live.asking), ...driverOf(chat),
    ...(handoff.fromSession === undefined ? {} : { sourceChatId: handoff.fromSession.chatId }),
    line: status === 'background' ? backgroundReason(backgroundWorkOf(state, chat.id))
      : status === 'ready' && handoff.intoThread?.hold !== undefined ? handoff.intoThread.hold : chat.lastMessagePreview ?? '',
    at: orderAt(state, chat), ...overviewMarks(status, activityOf(state, chat.id).unread),
  }
}

function rowState(status: SessionStatus, mark: SessionMark, asking: boolean): SessionRowState {
  switch (status) {
    case 'waiting': return asking ? 'question' : 'attention'
    case 'background': return 'waiting'
    case 'done': return mark === 'failed' || mark === 'stopped' ? mark : 'idle'
    case 'confirmed':
    case 'settled':
    case 'closed': return 'done'
    case 'proposed':
    case 'working':
    case 'ready':
    case 'blocked': return status
  }
}

/** Everything the lists show of one work thread; null once its chat is gone. */
export function workThreadOverview(state: OverviewState, thread: WorkThread, live = sessionLiveOf(state)): WorkThreadOverview | null {
  const chat = chatOf(state, thread.chatId)
  if (chat === null) return null
  let done = 0
  const planned = (item: WorkThreadPlanItem): SessionOverviewRow => ({
    key: `item:${thread.id}:${item.key}`, title: item.title, chat: null, status: 'background', mark: 'started', state: 'planned',
    driver: item.runtime.driver, line: '', at: thread.createdAt, unread: false, running: false, waiting: false,
  })
  // Before the first Accept the card's own plan is the list.
  const rows = thread.state === 'proposed' ? (thread.proposal?.items ?? []).map((item) => ({ ...planned(item), line: afterLine(thread, item) })) : thread.items.map((item): SessionOverviewRow => {
    const handoff = item.handoffId === undefined ? undefined : state.workHandoffs.find((entry) => entry.id === item.handoffId)
    const session = handoff?.workChatId == null ? undefined : chatOf(state, handoff.workChatId) ?? undefined
    const phase = workThreadItemPhase(item, handoff, session)
    if (thread.branch === undefined ? isDoneWorkThreadPhase(phase) : isDoneWorkThreadItem(phase, handoff)) done += 1
    if (item.state === 'started' && handoff !== undefined && session !== undefined) {
      const row = sessionRow(state, session, handoff, live(session.id))
      if (phase === 'closed') return { ...row, status: 'settled', state: 'dropped' }
      // Done here, but its work is not on main yet.
      return row.state === 'done' && isInThreadOnly(thread, item, handoff) ? { ...row, state: 'merged', line: 'In thread' } : row
    }
    const row = planned(item)
    switch (phase) {
      case 'starting': return { ...row, status: 'working', mark: 'working', state: 'working', running: true, line: 'Starting' }
      case 'failed': return { ...row, status: 'waiting', mark: 'failed', state: 'failed', waiting: true, line: item.error ?? 'Did not start' }
      case 'dropped':
      case 'closed': return { ...row, status: 'settled', mark: 'rejected', state: 'dropped', line: item.why ?? '' }
      default: return item.held === undefined ? { ...row, line: thread.stoppedAt === undefined ? afterLine(thread, item) : 'Stopped' } : { ...row, state: 'waiting', line: 'Waits for the subscription limit' }
    }
  })
  return { thread, chat, rows, asks: threadAsks(state, thread, chat), done }
}

/** What a planned Session waits on: the ones before it, else just its turn. */
function afterLine(thread: WorkThread, item: WorkThreadPlanItem): string {
  const titles = new Map([...(thread.proposal?.items ?? []), ...thread.items].map((entry) => [entry.key, entry.title]))
  const first = item.after.flatMap((key) => titles.get(key) ?? [])
  return first.length === 0 ? 'Planned' : `After ${first.join(', ')}`
}

/** The user's move in the thread itself. Not a Session, so its row leads to the thread (`threadCardKey`). */
function threadAsks(state: OverviewState, thread: WorkThread, chat: Chat): SessionOverviewRow | null {
  if (!isOpenWorkThread(thread)) return null
  const row = {
    title: thread.title, status: 'waiting' as const, mark: 'waiting' as const, unread: false, running: false, waiting: true,
  }
  if (thread.proposal !== undefined) {
    const { items, revision } = thread.proposal
    const count = `${items.length} ${items.length === 1 ? 'Session' : 'Sessions'}`
    return {
      ...row, key: `goal:${thread.id}`, chat: null, status: 'proposed', state: 'goal', at: thread.createdAt,
      line: revision === 1 ? `Approve the goal to start ${count}.` : `Approve version ${revision} of the goal.`,
    }
  }
  if (thread.stuckAt !== undefined) return { ...row, key: `asks:${thread.id}`, chat: null, state: 'attention', at: thread.stuckAt, line: 'Asks whether more Sessions still help.' }
  if (activityOf(state, chat.id).awaitingInput.length > 0) {
    return { ...row, key: `asks:${thread.id}`, chat: null, state: 'question', at: orderAt(state, chat), line: chat.lastMessagePreview ?? '' }
  }
  const landing = landingAsks(state, thread)
  if (landing === undefined) return null
  const { into, problem } = landing
  return {
    ...row, key: `land:${thread.id}`, chat: null, at: orderAt(state, chat), ...(problem === undefined
      ? { status: 'ready', state: 'ready', line: `Merge into ${into}` }
      : { status: 'blocked', state: 'blocked', line: problem }),
  }
}

/** Every row of an overview, in no order: its own, and the Sessions and asks of its work threads. */
const allRows = (overview: SessionOverview): SessionOverviewRow[] => [
  ...overview.waiting, ...overview.working, ...overview.background, ...overview.settled,
  ...overview.threads.flatMap(({ rows, asks }) => asks === null ? rows : [asks, ...rows]),
]

/** What the phone's Sessions button says about its project: The user is needed, a Session finished unseen, or one runs. */
export type SessionsDot = 'waiting' | 'finished' | 'working'

/**
 * The one dot a project thread's Sessions button wears, strongest first: a question,
 * proposal, result to confirm or blocked commit (`needsUser`), then a Session that
 * finished with an answer the user has not opened, then any running one. Opening a Session
 * clears its unread mark, which is what clears the green.
 */
export function sessionsDot(overview: SessionOverview): SessionsDot | null {
  const rows = allRows(overview)
  if (rows.some((row) => needsUser(row.status))) return 'waiting'
  if (rows.some((row) => row.unread && row.status !== 'working' && row.status !== 'background')) return 'finished'
  return rows.some((row) => row.status === 'working') ? 'working' : null
}

/**
 * The number on a closed project sidebar's toggle (2026-11-30): every Session that is the
 * user's move, a proposal to accept, a question, a result to confirm or a blocked commit.
 * A Session that is still working is not counted, so zero means nothing waits unseen.
 */
export const waitingOnYou = (overview: SessionOverview): number => allRows(overview).filter((row) => needsUser(row.status)).length

/** A proposal's overview row, which leads to its card in the thread where Accept is. */
const proposalRow = (handoff: WorkHandoff, title: string): SessionOverviewRow => ({
  key: `work:${handoff.id}`, title, chat: null, status: 'proposed', mark: 'waiting', state: 'proposed',
  ...(handoff.fromSession === undefined ? {} : { sourceChatId: handoff.fromSession.chatId }),
  line: handoff.summary ?? handoff.task ?? '', at: handoff.createdAt, ...overviewMarks('proposed', false),
})

/** The overview lists a `done` Session under Working until it is settled (2026-11-28). */
export const overviewGroup = (status: SessionStatus) => status === 'done' ? 'working' : sessionGroup(status)

/**
 * A Session row's Standing marks from its status, so its spinner and Waiting say what
 * the card says. Waiting stands for `waiting` and `proposed`, the spinner for working.
 */
const overviewMarks = (status: SessionStatus, unread: boolean) => ({
  unread,
  running: status === 'working',
  waiting: status === 'waiting' || status === 'proposed',
})

/** A question a session asked its project thread, waiting there for an answer. */
export interface ThreadQuestion {
  sessionChatId: string
  requestId: string
  botId: string
  title: string
  questions: UserInputQuestion[]
  /** How many further session questions wait behind this one. */
  more: number
}

/**
 * The oldest session question this thread still holds open, or null. Open means the
 * session's turn still waits on it and no answer note followed it here.
 */
export function openThreadQuestion(state: WorkspaceShape, threadChatId: string): ThreadQuestion | null {
  return threadQuestionIn(threadOf(state, threadChatId).events, state)
}

/** The same reading from a thread's events, for a caller that already holds them. */
export function threadQuestionIn(events: readonly ThreadEvent[], state: Pick<WorkspaceShape, 'activity'>): ThreadQuestion | null {
  const answered = new Set(events.flatMap((event) => event.type === 'system_note' && event.sessionAnswer !== undefined ? [event.sessionAnswer.requestId] : []))
  const open = events.flatMap((event) => {
    const question = event.type === 'system_note' ? event.sessionQuestion : undefined
    if (question === undefined || answered.has(question.requestId)) return []
    return activityOf(state, question.sessionChatId).awaitingInput.includes(question.requestId) ? [question] : []
  })
  const [first, ...rest] = open
  return first === undefined ? null : { ...first, more: rest.length }
}

/**
 * An answer the thread gave a Session from a preference that the user may still replace:
 * the question it answered, keyed by the answer note's id. One the user already replaced is gone.
 */
export interface ChangeableAnswer extends Omit<ThreadQuestion, 'more'> {
  answers: UserInputAnswers
}

export function changeableAnswers(events: readonly ThreadEvent[]): ReadonlyMap<string, ChangeableAnswer> {
  const asked = new Map(events.flatMap((event) => event.type === 'system_note' && event.sessionQuestion !== undefined ? [[event.sessionQuestion.requestId, event.sessionQuestion] as const] : []))
  const changeable = new Map<string, ChangeableAnswer>()
  const noteOf = new Map<string, string>()
  for (const event of events) {
    const answer = event.type === 'system_note' ? event.sessionAnswer : undefined
    if (answer === undefined) continue
    const question = asked.get(answer.requestId)
    if (answer.by === 'thread' && question !== undefined) {
      changeable.set(event.id, { ...question, answers: answer.answers })
      noteOf.set(answer.requestId, event.id)
    } else if (answer.by !== 'thread') changeable.delete(noteOf.get(answer.requestId) ?? '')
  }
  return changeable
}

/** One row of the Projects section: a project with a thread and what its sessions are doing. */
export interface ProjectThreadRow {
  project: Project
  chat: Chat
  selected: boolean
  unread: boolean
  /** Its Sessions whose status is working, "1 running". */
  running: number
  /** A started Session needs the user (`needsUser`), or the thread's own question waits. */
  waiting: boolean
  /** The newest message in the thread or any session in Needs you or Working. */
  lastActivityAt: number
  /** Its open work threads, oldest first, which hang under the row. */
  threads: WorkThreadRow[]
}

export interface WorkThreadRow {
  thread: WorkThread
  chat: Chat
  selected: boolean
  /** Something in it is the user's move, which its orange dot says. */
  waiting: boolean
  done: number
  total: number
}

/** "2/5": how many Sessions of a work thread are confirmed or dropped. */
export const threadCount = ({ done, total }: { done: number; total: number }): string => `${done}/${total}`

export { HOME_PROJECT_ID }

/**
 * Whether this room is the home room, the memory system a Session without a project
 * works in. No project list holds it, and everything that names a room says "No project".
 */
export const isHomeRoom = (projectId: string | null | undefined): boolean => projectId === HOME_PROJECT_ID

/**
 * The room a chat works in: one of the user's projects, or the home room. Use this to
 * find what a chat can reach (its folders, its files). A list or a menu of projects
 * reads `projects` instead, which never holds the home room.
 */
export const roomOf = (state: { projects: readonly Project[]; home?: Project }, projectId: string | null | undefined): Project | undefined =>
  projectId == null ? undefined : isHomeRoom(projectId) ? state.home : state.projects.find((project) => project.id === projectId)

/** Picker order uses all project chats, including settled and archived activity, without changing sidebar order. */
export function projectsByRecentActivity(state: Pick<WorkspaceShape, 'projects' | 'chats'>): Project[] {
  const latest = new Map<string, number>()
  for (const chat of state.chats) {
    if (chat.projectId === null) continue
    latest.set(chat.projectId, Math.max(latest.get(chat.projectId) ?? -Infinity, chat.lastMessageAt))
  }
  return [...state.projects].sort((a, b) => {
    const left = latest.get(a.id)
    const right = latest.get(b.id)
    if (left === undefined) return right === undefined ? 0 : 1
    if (right === undefined) return -1
    return right - left
  })
}

/** The Projects section, in the projects' own order; a thread whose chat is gone or archived is left out. */
export function projectThreads(state: ListedState): ProjectThreadRow[] {
  const { threadStarted, proposalsBySource } = handoffIndex(state)
  const live = sessionLiveOf(state)
  const selectedId = selectedChatId(state)

  // Single pass over chats: find thread chats and group thread-started Sessions by their thread.
  const threadIds = new Set<string>()
  for (let i = 0; i < state.projects.length; i += 1) {
    const id = state.projects[i]!.threadChatId
    if (id !== undefined) threadIds.add(id)
  }
  const threadChats = new Map<string, Chat>()
  const sessionsByThread = new Map<string, { chat: Chat; handoff: WorkHandoff }[]>()
  for (let i = 0; i < state.chats.length; i += 1) {
    const chat = state.chats[i]!
    if (threadIds.has(chat.id) && !threadChats.has(chat.id)) threadChats.set(chat.id, chat)
    if (chat.kind !== 'project' || chat.archivedAt !== null) continue
    const handoff = threadStarted.get(chat.id)
    if (handoff === undefined) continue
    let list = sessionsByThread.get(handoff.sourceChatId)
    if (list === undefined) {
      list = []
      sessionsByThread.set(handoff.sourceChatId, list)
    }
    list.push({ chat, handoff })
  }

  const rows: ProjectThreadRow[] = []
  const idleLive = live('')
  for (let i = 0; i < state.projects.length; i += 1) {
    const project = state.projects[i]!
    const chat = project.threadChatId === undefined ? undefined : threadChats.get(project.threadChatId)
    if (chat === undefined || chat.archivedAt !== null) continue
    const activity = activityOf(state, chat.id)
    let running = 0
    let waiting = activity.awaitingInput.length > 0
    let lastActivityAt = chat.lastMessageAt

    const sessions = sessionsByThread.get(chat.id)
    if (sessions !== undefined) {
      for (let j = 0; j < sessions.length; j += 1) {
        const entry = sessions[j]!
        const status = sessionStatus(entry.handoff, entry.chat, live(entry.chat.id))
        if (status === 'proposed') {
          waiting = true
          continue
        }
        const group = overviewGroup(status)
        if (group === 'waiting') {
          if (needsUser(status)) waiting = true
          if (entry.chat.lastMessageAt > lastActivityAt) lastActivityAt = entry.chat.lastMessageAt
        } else if (group === 'working') {
          if (status === 'working') running += 1
          if (entry.chat.lastMessageAt > lastActivityAt) lastActivityAt = entry.chat.lastMessageAt
        }
      }
    }

    if (!waiting) {
      const proposals = proposalsBySource.get(chat.id)
      if (proposals !== undefined) {
        for (let j = 0; j < proposals.length; j += 1) {
          if (sessionStatus(proposals[j]!, undefined, idleLive) === 'proposed') {
            waiting = true
            break
          }
        }
      }
    }

    const threads = state.workThreads.flatMap((thread): WorkThreadRow[] => {
      if (thread.projectId !== project.id || !isOpenWorkThread(thread)) return []
      const listed = workThreadOverview(state, thread, live)
      if (listed === null || listed.chat.archivedAt !== null) return []
      running += listed.rows.filter((row) => row.status === 'working').length
      const asks = listed.asks !== null || listed.rows.some((row) => needsUser(row.status))
      if (asks) waiting = true
      lastActivityAt = Math.max(lastActivityAt, listed.chat.lastMessageAt)
      return [{ thread, chat: listed.chat, selected: selectedId === thread.chatId, waiting: asks, done: listed.done, total: listed.rows.length }]
    })

    rows.push({
      project,
      chat,
      selected: selectedId === chat.id,
      unread: activity.unread,
      running,
      waiting,
      lastActivityAt,
      threads,
    })
  }
  return rows
}

/**
 * One row of the sidebar's chat list: a persona to talk to, or a group to talk in.
 * A DM row exists for every persona in the household whether or not a chat behind it
 * does, because the list answers "who can I message" and a name that only appears
 * once you have already messaged it answers that badly.
 */
export interface ChatListRow {
  /** The persona for a DM row, the chat for a group; stable as a DM gains its chat. */
  key: string
  kind: 'dm' | 'group' | 'pair'
  /** Null for a persona with no DM yet. Its first send is what creates the chat. */
  chat: Chat | null
  /** Who the DM is with; null on a group row. */
  botId: string | null
  title: string
  /** The faces on the row: one persona for a DM, the invited set for a group. */
  botIds: string[]
  /** The last thing said here, one line. Empty for a chat that has none yet. */
  preview: string
  /** Null for a DM nobody has opened yet, which is what sorts it to the bottom. */
  lastMessageAt: number | null
  /** Lit from the click, on the same terms as `SidebarChat['selected']`. */
  selected: boolean
  unread: boolean
  running: boolean
  /** A question of this chat's is open and nobody has answered it. */
  waiting: boolean
}

/**
 * Every persona that can be messaged, plus every group and every pair with a message,
 * ordered by what happened last. A
 * persona with no DM yet has nothing to order on and sits at the bottom in roster
 * order, which is the household's own order and not an alphabet nobody chose.
 *
 * Project chats are deliberately absent: they live in a room and the inbox is where
 * the whole house is listed. This view is the messaging one.
 */
export function chatList(state: ListedState): ChatListRow[] {
  const childAsks = subagentAskChats(state.subagents)
  const standing = (chat: Chat) => {
    const activity = activityOf(state, chat.id)
    return {
      selected: selectedChatId(state) === chat.id,
      unread: activity.unread,
      running: activity.runningTurns.length > 0,
      waiting: activity.awaitingInput.length > 0 || childAsks.has(chat.id),
    }
  }

  // A DM is one persona's, and the server keeps exactly one per persona, so the
  // first member is the whole key. Collect DMs, groups and pairs in one scan.
  const dms = new Map<string, Chat>()
  const groups: Chat[] = []
  const pairs: Chat[] = []
  for (let i = 0; i < state.chats.length; i += 1) {
    const chat = state.chats[i]!
    if (chat.kind === 'dm') {
      const member = chat.memberIds[0]
      if (member !== undefined) dms.set(member, chat)
    } else if (chat.kind === 'group') {
      groups.push(chat)
    } else if (chat.kind === 'pair' && chat.lastMessagePreview !== null) {
      // Pair rows are created before their opening event can be stored. Keep that
      // implementation gap out of the Bots list; a standing channel begins with its first ask.
      pairs.push(chat)
    }
  }

  // Session personas work only inside Sessions, so they have no row to message.
  const rows: ChatListRow[] = []
  for (let i = 0; i < state.bots.length; i += 1) {
    const bot = state.bots[i]!
    if (bot.placement === 'session') continue
    const chat = dms.get(bot.id) ?? null
    rows.push({
      key: `dm:${bot.id}`,
      kind: 'dm',
      chat,
      botId: bot.id,
      // The persona's current name, not the title frozen into the chat when it was
      // made: a renamed persona must not keep the old name in the list forever.
      title: bot.name,
      botIds: [bot.id],
      preview: chat?.lastMessagePreview ?? '',
      lastMessageAt: chat?.lastMessageAt ?? null,
      ...(chat === null
        ? { selected: false, unread: false, running: false, waiting: false }
        : standing(chat)),
    })
  }

  for (let i = 0; i < groups.length; i += 1) {
    const chat = groups[i]!
    rows.push({
      key: `chat:${chat.id}`,
      kind: 'group',
      chat,
      botId: null,
      title: chat.title,
      botIds: chat.memberIds,
      preview: chat.lastMessagePreview ?? '',
      lastMessageAt: chat.lastMessageAt,
      ...standing(chat),
    })
  }

  for (let i = 0; i < pairs.length; i += 1) {
    const chat = pairs[i]!
    const names = chat.memberIds.map((id) => state.bots.find((bot) => bot.id === id)?.name ?? id)
    rows.push({
      key: `chat:${chat.id}`,
      kind: 'pair',
      chat,
      botId: null,
      title: names.join(' ⇄ '),
      botIds: chat.memberIds,
      preview: chat.lastMessagePreview ?? '',
      lastMessageAt: chat.lastMessageAt,
      ...standing(chat),
    })
  }

  // A stable sort, so the personas nobody has messaged keep the roster order they
  // arrived in rather than whatever the comparator happens to leave them in.
  return rows.sort((a, b) => {
    const at = a.chat === null ? null : orderAt(state, a.chat)
    const bt = b.chat === null ? null : orderAt(state, b.chat)
    if (at === null && bt === null) return 0
    if (at === null) return 1
    if (bt === null) return -1
    return bt - at
  })
}

/** How many personas the top of the chat list holds; the form refuses a third. */
export const CHAT_LIST_PIN_LIMIT = 2

/**
 * The personas lifted above the chat list, chief of staff first, then roster order.
 * Capped here too, so a roster saved past the limit elsewhere still draws two.
 */
export function chatListPins(bots: readonly BotConfig[]): BotConfig[] {
  return chiefFirst(bots.filter((bot) => bot.pinned === true && bot.placement !== 'session')).slice(0, CHAT_LIST_PIN_LIMIT)
}

/** The personas with a face in the desktop rail, chief of staff first, then roster order. */
export function railPins(bots: readonly BotConfig[]): BotConfig[] {
  return chiefFirst(bots.filter((bot) => bot.railPinned === true && bot.placement !== 'session'))
}

const chiefFirst = (bots: BotConfig[]) => [
  ...bots.filter((bot) => bot.isCos === true),
  ...bots.filter((bot) => bot.isCos !== true),
]

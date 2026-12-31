import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { openSqlite, readTransaction, SqliteRecords, transaction } from './sqliteDatabase.js'
import { CONFIRM_REQUEST_PREFIX, HOME_PROJECT_ID, HOME_PROJECT_NAME, PERSONA_TOOLS, SINGLE_CHAT_VOICE, modelTextOf, planProgress, workUnpublishedLine, type TurnEnding } from '@manor/contracts'
import { completionFor, confirmTasks } from '@manor/client-runtime/confirm-tasks'
import { singleRuntime, singleRuntimeRequired } from '../singleChat.js'
import { SqliteTranscript, SqliteBundles } from './sqliteTranscript.js'
import { SqliteCanvas } from './sqliteCanvas.js'
import { SqliteTriggers } from './sqliteTriggers.js'
import { DEFAULT_PROJECT_COLOR, DEFAULT_PROJECT_ICON, DriverSchema, DEFAULT_SUBAGENT_POLICY, normalizeReviewers, DEFAULT_USER_PROFILE, DEFAULT_HOUSE_SETTINGS, HouseSettingsSchema, ROUTINE_LEASE_MS, SIDE_CHAT_DEFAULTS, driverForModel, type SubagentPolicy, CURRENT_CHECKOUT, checkoutFromMapping, type BotConfig, type BotDraft, type Chat, type ChatOverride, type McpServerConfig, type Project, type ProjectIcon, type ProjectMemoryScope, type ProjectRepoIcon, type Routine, type SkillConfig, type ThreadEvent, type UserProfile, type WorkHandoff, type Track, isOpenRoom, isOpenTrack, } from '@manor/contracts'
import { bots as seedBots } from '../bots.js'
import { keptRepoIcon } from '../repoIcons.js'
import { sessionChangedFiles } from '../goalReview.js'
import { attachmentFields } from '../handoffAttachments.js'
import { nextRunAfter } from '../routineSchedule.js'
import type { NoteAges } from '../noteMarkers.js'
import { continuationKey, type UsageContinuation } from '../usageContinuation.js'
import { checkChatDraft, checkGroupMembers, checkRoutineDraft, assertEventId, deriveBotId, isLaterEventId, SIDE_CHAT_TITLE, stampEvent, scrubPersistedEvent, type ChatDraft, type ChatSummary, type ChatWorktree, type ClaimedRoutine, type DraftEvent, type OutboundThreadDecision, type RoutineRunRecord, type Store, type TurnSweepMark, ENDED_ROUTINE, RUNNING_ONE_TIME, SUPERSEDED_PROPOSAL, withRoutineDefaults, withUnreadRun, } from '../store.js'
export interface SqliteStoreOptions {
  filename: string
  seed?: boolean
  /** Roster this store hands out; the seed pair from `bots.ts` by default. */
  bots?: readonly BotConfig[]
  /** Name of the project seeded at construction, so a fresh store is usable. */
  projectName?: string
  /** False refuses a database that needs a migration instead of applying one. Only the server migrates. */
  migrate?: boolean
  onUpdate?: () => void
}
const withRepoIcon = (icon: ProjectRepoIcon | undefined) =>
  icon === undefined ? {} : { repoIcon: { folder: icon.folder, path: icon.path, ...(icon.opaque === true ? { opaque: true as const } : {}), ...(icon.inset === undefined ? {} : { inset: icon.inset }), ...(icon.radius === undefined ? {} : { radius: icon.radius }) } }
/** The (chat, persona) key the per-pair maps share: CLI sessions and model pins. */
const pairKey = (chatId: string, botId: string) => `${chatId}::${botId}`
/** A CLI session's key: its pair plus the provider that minted it, empty when unknown. */
const sessionKey = (chatId: string, botId: string, driver: BotConfig['driver'] | undefined) =>
  `${pairKey(chatId, botId)}::${driver ?? ''}`

/** Routine records, read with the fields older rows predate filled in. */
class RoutineRecords extends SqliteRecords<Routine> {
  override get(key: string): Routine | undefined {
    const routine = super.get(key)
    return routine === undefined ? undefined : withRoutineDefaults(routine)
  }
  override *entries(): IterableIterator<[string, Routine]> {
    for (const [key, routine] of super.entries()) yield [key, withRoutineDefaults(routine)]
  }
}
/**
* A checked draft as a stored persona. Absent optional avatar settings stay absent
* rather than becoming undefined keys.
*/
const toBot = (draft: BotDraft, id: string): BotConfig => ({
  id,
  name: draft.name,
  color: draft.color,
  character: draft.character,
  driver: draft.driver,
  ...(draft.model === undefined ? {} : { model: draft.model }),
  effort: draft.effort,
  ...(draft.speed === 'fast' ? { speed: 'fast' as const } : {}),
  allowedTools: [...PERSONA_TOOLS],
  mcpServers: draft.mcpServers.map((attachment) => ({ ...attachment, disabledTools: [...attachment.disabledTools] })),
  skillIds: [...(draft.skillIds ?? [])],
  mentionAllowlist: [...(draft.mentionAllowlist ?? [])],
  memoryScope: draft.memoryScope,
  description: draft.description,
  role: draft.role,
  isCos: draft.isCos,
  placement: draft.placement ?? 'chat',
  ...(draft.pinned === true ? { pinned: true } : {}),
  ...(draft.railPinned === true ? { railPinned: true } : {}),
  ...(draft.avatar === undefined ? {} : { avatar: draft.avatar }),
  ...(draft.avatarShape === undefined || draft.avatarShape === '' ? {} : { avatarShape: draft.avatarShape }),
  ...(draft.avatarTone === undefined ? {} : { avatarTone: draft.avatarTone }),
  ...(draft.avatarFinish === undefined ? {} : { avatarFinish: draft.avatarFinish }),
})
/** Store operations run synchronously inside one SQLite transaction, then cross the async runtime seam. */
export function createSqliteStore(options: SqliteStoreOptions): Store & {
  db: DatabaseSync
  close: () => void
} {
  const db = openSqlite(options.filename, options)
  const pushTokens = new SqliteRecords<boolean>(db, 'pushTokens')
  const roster = new SqliteRecords<BotConfig>(db, 'bots')
  const projects = new SqliteRecords<Project>(db, 'projects')
  const chats = new SqliteRecords<Chat>(db, 'chats')
  /**
  * When each chat was last picked back up.
  * Kept beside the chat rather than on it, because the wire contract has no field
  * for it: only the sweep and the quiet re-settle read it.
  */
  const unsettledAt = new SqliteRecords<number>(db, 'unsettledAt')
  const events = new SqliteTranscript(db)
  const canvas = new SqliteCanvas(db)
  const triggers = new SqliteTriggers(db)
  /** One Manor-owned rolling summary per chat. */
  const summaries = new SqliteRecords<ChatSummary>(db, 'summaries')
  /** `chatId::botId::driver` → the CLI session and the canon through which it was seeded. */
  const sessions = new SqliteRecords<{
    sessionId: string
    driver?: BotConfig['driver']
    seededThroughEventId?: string
  }>(db, 'sessions')
  /** The side chats' own CLI sessions. */
  const sideSessions = new SqliteRecords<{
    sessionId: string
    contextEventId?: string
    seededThroughEventId?: string
    parentSeededThroughEventId?: string
  }>(db, 'sideSessions')
  /** Provider/model/effort pins, `chatId::botId` → the pin. */
  const pins = new SqliteRecords<ChatOverride>(db, 'pins')
  /** Per-chat worktree mapping. Empty is current checkout. */
  const worktrees = new SqliteRecords<ChatWorktree[]>(db, 'worktrees')
  const mcpServers = new SqliteRecords<McpServerConfig>(db, 'mcpServers')
  const skills = new SqliteRecords<SkillConfig>(db, 'skills')
  const skillBundles = new SqliteBundles(db)
  /** Scheduled turns, keyed by id. */
  const routines = new RoutineRecords(db, 'routines')
  const workHandoffs = new SqliteRecords<WorkHandoff>(db, 'workHandoffs')
  const tracks = new SqliteRecords<Track>(db, 'tracks')
  const outboundThreadDecisions = new SqliteRecords<OutboundThreadDecision>(db, 'outboundThreadDecisions')
  /** Household settings that are one document each, keyed by name. */
  const subagentPolicy = new SqliteRecords<SubagentPolicy>(db, 'subagentPolicy')
  const profile = new SqliteRecords<UserProfile>(db, 'profile')
  const houseSettings = new SqliteRecords<unknown>(db, 'settings')
  const projectSetup = new SqliteRecords<{ version: number }>(db, 'projectSetup')
  const setupSteps = new SqliteRecords<boolean>(db, 'setupSteps')
  const noteAges = new SqliteRecords<NoteAges>(db, 'noteAges')
  const turnSweep = new SqliteRecords<TurnSweepMark>(db, 'turnSweep')
  const usageContinuations = new SqliteRecords<UsageContinuation>(db, 'usageContinuations')
  let projectCounter = 0
  let chatCounter = 0
  let mcpCounter = 0
  let routineCounter = 0
  let handoffCounter = 0
  const addProject = (name: string, repoPaths?: readonly string[], icon: ProjectIcon = DEFAULT_PROJECT_ICON, color = DEFAULT_PROJECT_COLOR, memoryScope: ProjectMemoryScope = 'project', letters = false): Project => {
    projectCounter += 1
    const project: Project = {
      id: options.filename === ':memory:' ? `project_${projectCounter}` : randomUUID(), name, icon, color, memoryScope, repoPaths: [...(repoPaths ?? [])],
      ...(letters ? { letters: true } : {}),
    }
    projects.set(project.id, project)
    return project
  }
  /**
   * The home room: the memory system as the place a Session without a project works
   * in. Built here rather than stored, so it cannot be listed, renamed or deleted.
   */
  let homeFolders: readonly string[] = []
  const homeProject = (): Project => ({
    id: HOME_PROJECT_ID, name: HOME_PROJECT_NAME, icon: DEFAULT_PROJECT_ICON, color: DEFAULT_PROJECT_COLOR,
    memoryScope: 'knowledge', repoPaths: [...homeFolders],
  })
  const knownRoom = (projectId: string) => projectId === HOME_PROJECT_ID || projects.has(projectId)
  const addChat = (draft: ChatDraft): Chat => {
    const checked = checkChatDraft(draft)
    if (checked.projectId !== null && !knownRoom(checked.projectId)) throw new Error(`unknown project ${checked.projectId}`)
    if (checked.routineId !== null && !routines.has(checked.routineId)) throw new Error(`unknown routine ${checked.routineId}`)
    // A DM is created lazily on first send, so asking twice is normal and answers
    // with the chat that already exists.
    if (checked.kind === 'dm') {
      const existing = [...chats.values()].find((chat) => chat.kind === 'dm' && chat.memberIds[0] === checked.memberIds[0])
      if (existing !== undefined)
        return existing
    }
    if (checked.kind === 'pair') {
      const existing = [...chats.values()].find((chat) => chat.kind === 'pair' &&
        chat.memberIds[0] === checked.memberIds[0] &&
        chat.memberIds[1] === checked.memberIds[1])
      if (existing !== undefined)
        return existing
    }
    // The same lazy shape one parent up: the rail item opens the panel rather than
    // creating it, and this lookup is what makes a second open idempotent
    // rather than a second thread.
    if (checked.kind === 'side') {
      if (!chats.has(checked.parentChatId ?? '')) {
        throw new Error(`unknown chat ${checked.parentChatId}`)
      }
      const existing = [...chats.values()].find((chat) => chat.kind === 'side' && chat.parentChatId === checked.parentChatId)
      if (existing !== undefined)
        return existing
    }
    chatCounter += 1
    const createdAt = Date.now()
    const chat: Chat = {
      id: options.filename === ':memory:' ? `chat_${chatCounter}` : randomUUID(),
      projectId: checked.projectId,
      kind: checked.kind,
      mode: checked.mode,
      routineId: checked.routineId,
      parentChatId: checked.parentChatId,
      // Born without either, which reads as the code defaults until somebody picks.
      sideModel: null,
      sideEffort: null,
      memberIds: [...checked.memberIds],
      lastMessagePreview: null,
      title: checked.title ?? 'New chat',
      createdAt,
      lastMessageAt: createdAt,
      // Born settled when the caller asked for it, which only a quiet run does. The
      // inbox already refuses to list a settled chat, so this is the whole of the
      // "a run that wants nothing stays out of the way" rule.
      settledAt: checked.settled ? createdAt : null,
      archivedAt: null,
      botIds: [],
      checkout: CURRENT_CHECKOUT,
    }
    chats.set(chat.id, chat)
    events.create(chat.id)
    return chat
  }
  const dropChat = (chatId: string): void => {
    // A side chat goes with its parent: it is a panel on one conversation and has
    // nothing to hang off once that is gone.
    // Before the delete below, so the child is still findable.
    for (const chat of [...chats.values()]) {
      if (chat.parentChatId === chatId)
        dropChat(chat.id)
    }
    // A schedule targeting this continuing conversation has nowhere to land once
    // the DM is gone.
    for (const routine of [...routines.values()]) {
      if (routine.chatId === chatId)
        dropRoutine(routine.id)
    }
    for (const [handoffId, handoff] of workHandoffs) {
      if (handoff.sourceChatId === chatId) {
        const session = handoff.acceptedAt === null || handoff.workChatId === chatId ? null : handoff.workChatId
        // An accepted Session outlives the chat that proposed it, result and Confirm included:
        // it becomes its own source, as a goal set with `/goal` is.
        if (session !== null && chats.has(session)) workHandoffs.set(handoffId, { ...handoff, sourceChatId: session })
        else workHandoffs.delete(handoffId)
      }
      else if (handoff.workChatId === chatId) {
        workHandoffs.set(handoffId, {
          ...handoff,
          workChatId: null,
          state: 'deleted',
        })
      }
    }
    for (const [trackId, track] of [...tracks]) {
      if (track.chatId === chatId) tracks.delete(trackId)
    }
    // A deleted thread hides its project, the way Hide project does.
    for (const project of [...projects.values()]) {
      if (project.threadChatId === chatId) {
        const { threadChatId: _thread, ...rest } = project
        projects.set(project.id, rest)
      }
    }
    chats.delete(chatId)
    events.delete(chatId)
    canvas.deleteChat(chatId)
    summaries.delete(chatId)
    unsettledAt.delete(chatId)
    sideSessions.delete(chatId)
    worktrees.delete(chatId)
    for (const key of [...sessions.keys()]) {
      if (key.startsWith(`${chatId}::`))
        sessions.delete(key)
    }
    for (const key of [...pins.keys()]) {
      if (key.startsWith(`${chatId}::`))
        pins.delete(key)
    }
    // A run still says nothing about its owning project routine. A continuing DM is
    // different: the loop above removes a routine whose explicit target disappeared.
    // It only stops waiting to be read, since there is no longer a run to show.
    for (const routine of [...routines.values()]) {
      if (routine.unreadRunIds.includes(chatId))
        routines.set(routine.id, { ...routine, unreadRunIds: routine.unreadRunIds.filter((id) => id !== chatId) })
    }
  }
  /**
  * A routine and the runs it owns: the run threads exist only under their routine,
  * so nothing would list them once it is gone.
  */
  const dropRoutine = (routineId: string): void => {
    routines.delete(routineId)
    for (const chat of [...chats.values()]) {
      if (chat.routineId === routineId)
        dropChat(chat.id)
    }
  }
  const dropBotRows = (botId: string): void => {
    for (const key of [...sessions.keys()]) {
      if (key.split('::')[1] === botId)
        sessions.delete(key)
    }
    for (const key of [...pins.keys()]) {
      if (key.endsWith(`::${botId}`))
        pins.delete(key)
    }
    // A schedule addressed to a voice that no longer exists can never run, and its
    // runs go with it.
    for (const routine of [...routines.values()]) {
      if (routine.botId === botId)
        dropRoutine(routine.id)
    }
  }
  /** Takes a deleted server out of every persona holding it; see `Store`. */
  const detachEverywhere = (serverId: string): void => {
    for (const [index, bot] of roster.entries()) {
      const kept = bot.mcpServers.filter((attachment) => attachment.serverId !== serverId)
      if (kept.length !== bot.mcpServers.length)
        roster.set(index, { ...bot, mcpServers: kept })
    }
  }
  const detachSkillEverywhere = (skillId: string): void => {
    for (const [index, bot] of roster.entries()) {
      const held = bot.skillIds ?? []
      const kept = held.filter((id) => id !== skillId)
      if (kept.length !== held.length)
        roster.set(index, { ...bot, skillIds: kept })
    }
  }
  const stmtSideChat = db.prepare("SELECT value FROM records WHERE collection = 'chats' AND json_extract(value, '$.kind') = 'side' AND json_extract(value, '$.parentChatId') = ? LIMIT 1")
  const stmtChatsForProject = db.prepare("SELECT value FROM records WHERE collection = 'chats' AND json_extract(value, '$.projectId') = ? ORDER BY ordinal")
  const stmtWorkHandoffsByTarget = db.prepare("SELECT value FROM records WHERE collection = 'workHandoffs' AND json_extract(value, '$.workChatId') = ? ORDER BY ordinal")
  /** One Session's handoffs through the index on `workChatId`, without parsing any other record. */
  const handoffsForTarget = (workChatId: string): WorkHandoff[] =>
    stmtWorkHandoffsByTarget.all(workChatId).map((row) => JSON.parse(String(row.value)) as WorkHandoff)
  // Ordered on row numbers, like `SqliteRecords.entries`: one thread can own megabytes of handoffs.
  const stmtWorkHandoffsBySource = db.prepare(`SELECT value FROM records WHERE ordinal IN (
    SELECT ordinal FROM records WHERE collection = 'workHandoffs' AND json_extract(value, '$.sourceChatId') = ?) ORDER BY ordinal`)
  // `instr` picks the few records worth parsing: the word may also stand elsewhere in one.
  const stmtWorkHandoffsNamingBlocked = db.prepare(`SELECT value FROM records WHERE collection = 'workHandoffs' AND instr(value, '"status":"blocked"') > 0 ORDER BY ordinal`)
  const stmtSinglePins = db.prepare("SELECT key, value FROM records WHERE collection = 'pins' AND key LIKE ?")
  const singlePinSuffix = `::${SINGLE_CHAT_VOICE.id}`
  const participantsFromMeta = (meta: { participants: Record<string, number> } | undefined): string[] =>
    Object.entries(meta?.participants ?? {}).sort(([, a], [, b]) => b - a).map(([id]) => id)
  const participantsOf = (chatId: string): string[] => events.participants(chatId)
  const singlePin = (pin: ChatOverride | undefined): Pick<Chat, 'singleDriver' | 'singleOverride'> =>
    pin === undefined ? { singleDriver: undefined } : { singleDriver: pin.driver, singleOverride: pin }
  const withCheckout = (chat: Chat, singlePins?: ReadonlyMap<string, ChatOverride>, worktreeMap?: ReadonlyMap<string, ChatWorktree[]>): Chat => ({
    ...chat,
    ...(chat.mode === 'single' ? singlePin(singlePins !== undefined ? singlePins.get(chat.id) : pins.get(`${chat.id}${singlePinSuffix}`)) : {}),
    checkout: checkoutFromMapping((worktreeMap !== undefined ? worktreeMap.get(chat.id) : worktrees.get(chat.id)) ?? []),
  })
  /** Reads the handoffs once and groups them by Session, for a listing that asks for many chats. */
  const handoffsByChat = (read: () => Iterable<WorkHandoff> = () => workHandoffs.values()): ((chatId: string) => WorkHandoff[]) => {
    let grouped: Map<string, WorkHandoff[]> | undefined
    return (chatId) => {
      if (grouped === undefined) {
        grouped = new Map()
        for (const row of read()) if (row.workChatId !== null) grouped.set(row.workChatId, [...grouped.get(row.workChatId) ?? [], row])
      }
      return grouped.get(chatId) ?? []
    }
  }
  const transcriptLineFromMeta = (
    chatId: string,
    meta: { preview: string | null; fromUser?: boolean; ended?: TurnEnding; plan?: ReturnType<typeof planProgress>; confirm?: { eventId: string; request: Parameters<typeof confirmTasks>[0] } } | undefined,
    handoffsOf = handoffsByChat(),
  ) => {
    const preview = meta?.preview ?? null
    const fromUser = meta?.fromUser
    const plan = meta?.plan
    const confirm = meta?.confirm
    // Confirm's card ticks off with Git, not with a plan event, so its count is read now,
    // by the rules the card itself draws by. Manor's own request has no turn to wait on.
    const confirmed = confirm === undefined ? undefined : planProgress(confirmTasks(
      confirm.request,
      'running',
      completionFor(handoffsOf(chatId), confirm.eventId),
    ))
    const progress = confirmed ?? plan
    return {
      lastMessagePreview: preview,
      ...(fromUser === undefined ? {} : { lastMessageFromUser: fromUser }),
      ...(progress === undefined ? {} : { planProgress: progress }),
      ...(meta?.ended === undefined ? {} : { lastTurnEnding: meta.ended }),
    }
  }
  // Newest activity first, each chat carrying who has worked in it, read off the
  // transcript.
  // Batch-loads metadata, worktrees and single pins once instead of per chat.
  const listedChats = (handoffsOf = handoffsByChat()): Chat[] => {
    const metaMap = events.allMetadata()
    const worktreeMap = worktrees.asMap()
    const singlePinMap = new Map<string, ChatOverride>()
    for (const row of stmtSinglePins.all(`%${singlePinSuffix}`)) {
      const key = String(row.key)
      if (key.endsWith(singlePinSuffix)) {
        singlePinMap.set(key.slice(0, -singlePinSuffix.length), JSON.parse(String(row.value)) as ChatOverride)
      }
    }
    return [...chats.values()]
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      // Invited beats spoken: a dm or a group already knows who is in it, so its
      // avatars are complete from the moment it is made.
      .map((chat) => {
        const meta = metaMap.get(chat.id)
        return withCheckout({
          ...chat,
          botIds: isOpenRoom(chat) ? participantsFromMeta(meta) : [...chat.memberIds],
          ...transcriptLineFromMeta(chat.id, meta, handoffsOf),
        }, singlePinMap, worktreeMap)
      })
  }
  const transcriptLine = (chatId: string) =>
    transcriptLineFromMeta(chatId, events.summary(chatId), handoffsForTarget)
  if (options.seed) {
    transaction(db, () => {
      for (const bot of options.bots ?? seedBots)
        roster.set(bot.id, bot)
      const seeded = addProject(options.projectName ?? 'Manor')
      addChat({ projectId: seeded.id })
    })
  }
  /** A published, unconfirmed result in an open Session can still be reopened. */
  const awaitingFeedback = (held: WorkHandoff): boolean => {
    const room = held.workChatId === null ? undefined : chats.get(held.workChatId)
    // Single has a goal too since 2026-10-11, so its result takes feedback and reopens the same way.
    return held.state === 'active' && room !== undefined && room.settledAt === null && room.archivedAt === null
  }
  /**
   * The one way a published result reopens, for Request changes and for files changed after
   * it: the result, its files and its completion go, the version moves so the old card
   * goes stale, and the source chat gets the reopened receipt.
   */
  const reopenGoal = (held: WorkHandoff, receipt: string, changed = false): { handoff: WorkHandoff; sourceEvent: ThreadEvent } => {
    const { goalReachedAt: _reached, goalReport: _report, goalChangedFiles: _files, goalCompletion: _completion, goalConfirmedAt, ...previous } = held
    const handoff: WorkHandoff = { ...previous, result: null, resultAt: null, version: held.version + 1,
      // A confirmation the new round replaces stays readable, with what Git made of it.
      ...(goalConfirmedAt === undefined ? {} : { goalConfirmations: [...(held.goalConfirmations ?? []), {
        confirmedAt: goalConfirmedAt, version: held.version,
        ...(held.goalCompletion === undefined ? {} : { completion: held.goalCompletion }),
      }] }),
      ...(changed ? { goalUnpublished: 'ended' as const } : {}),
    }
    workHandoffs.set(held.id, handoff)
    const sourceEvent = operations.appendEvent(held.sourceChatId, {
      type: 'system_note', kind: 'info', text: receipt,
      workHandoffId: held.id, workHandoffVersion: handoff.version, workHandoffPhase: 'reopened',
      ...(changed && held.goalReachedAt !== undefined ? { workChangedAfterReady: true as const } : {}),
    })
    return { handoff, sourceEvent }
  }
  const reopenConfirmedGoal = (held: WorkHandoff): void => {
    reopenGoal(held, `New work in “${held.title}”; the previous confirmation stays in its history.`)
  }
  const operations: SyncStore = {
    subscribeHouseholdChanges: (onChange, onError) => {
   let version = Number(db.prepare('PRAGMA data_version').get()?.data_version)
   const timer = setInterval(() => {
    try {
     const current = Number(db.prepare('PRAGMA data_version').get()?.data_version)
     if (current !== version) {
      version = current
      onChange({ resource: 'bots', event: 'reconnect' })
      onChange({ resource: 'routines', event: 'reconnect' })
     }
    } catch (error) { onError(error instanceof Error ? error : new Error('SQLite change check failed')) }
   }, 2000)
   timer.unref()
   return () => clearInterval(timer)
  },
    listPushTokens: () => [...pushTokens.keys()],
    savePushToken(token) {
      pushTokens.set(token, true)
      return undefined
    },
    deletePushToken(token) {
      pushTokens.delete(token)
      return undefined
    },
    getProjectSetup(projectId) {
      const setup = projectSetup.get(projectId)
      return setup === undefined ? undefined : { version: setup.version }
    },
    setProjectSetupVersion(projectId, version) {
      if (projectSetup.get(projectId)?.version !== version) projectSetup.set(projectId, { version })
      return undefined
    },
    setupDone: (step) => setupSteps.get(step) === true,
    markSetupDone(step) {
      setupSteps.set(step, true)
      return undefined
    },
    loadNoteAges: (projectId) => noteAges.get(projectId) ?? {},
    saveNoteAges(projectId, ages) {
      if (JSON.stringify(noteAges.get(projectId) ?? {}) !== JSON.stringify(ages)) noteAges.set(projectId, ages)
      return undefined
    },
    listProjects: () => [...projects.values()],
    setHomeFolders(repoPaths) {
      homeFolders = [...repoPaths]
      return undefined
    },
    listChats: () => listedChats(),
    listChatsAndHandoffs: () => {
      const handoffs = [...workHandoffs.values()]
      return { chats: listedChats(handoffsByChat(() => handoffs)), workHandoffs: handoffs }
    },
    createProject: (name, repoPaths, icon, color, memoryScope, letters) => addProject(name, repoPaths, icon, color, memoryScope, letters),
    createChat: (draft) => addChat(draft),
    pairChatFor: (firstBotId, secondBotId) => addChat({ kind: 'pair', memberIds: [firstBotId, secondBotId] }),
    sideChatOf(parentChatId) {
      const row = stmtSideChat.get(parentChatId)
      return row === undefined ? undefined : JSON.parse(String(row.value)) as Chat
    },
    sideChatFor: (parentChatId) => addChat({ kind: 'side', parentChatId, title: SIDE_CHAT_TITLE }),
    createSubagentChat(parentChatId, title, subagent) {
      if (!chats.has(parentChatId))
        throw new Error(`unknown chat ${parentChatId}`)
      chatCounter += 1
      const createdAt = Date.now()
      const chat: Chat = {
        id: options.filename === ':memory:' ? `chat_${chatCounter}` : randomUUID(),
        projectId: null,
        kind: 'subagent',
        routineId: null,
        parentChatId,
        subagent: { ...subagent },
        sideModel: null,
        sideEffort: null,
        memberIds: [],
        lastMessagePreview: null,
        title,
        createdAt,
        lastMessageAt: createdAt,
        // Nothing to dismiss: the child is read through its parent, never from the inbox.
        settledAt: createdAt,
        archivedAt: null,
        botIds: [],
        checkout: CURRENT_CHECKOUT,
      }
      chats.set(chat.id, chat)
      events.create(chat.id)
      return chat
    },
    endSubagent(chatId, ending) {
      const chat = chats.get(chatId)
      if (chat?.subagent === undefined)
        return undefined
      if (chat.subagent.state !== 'running')
        return { ...chat }
      const subagent = {
        ...chat.subagent,
        state: ending.state,
        ...(ending.reason === undefined ? {} : { reason: ending.reason }),
        ...(ending.endedAt === undefined ? {} : { endedAt: ending.endedAt }),
      }
      chats.set(chatId, { ...chat, subagent })
      return { ...chat, subagent }
    },
    getSubagentPolicy() {
      const stored = subagentPolicy.get('current')
      // A record saved before the reviewers existed reads the default reviewers, and one
      // saved before No limit keeps its number as the limit.
      return stored === undefined ? DEFAULT_SUBAGENT_POLICY
        : { ...stored, reviewers: normalizeReviewers(stored.reviewers), noConcurrentLimit: stored.noConcurrentLimit === true }
    },
    saveSubagentPolicy(policy) {
      subagentPolicy.set('current', policy)
      return policy
    },
    getProfile: () => profile.get('current') ?? DEFAULT_USER_PROFILE,
    getHouseSettings() {
      // Parsed on read, so a key added after the save reads its default. A record that
      // no longer parses is left on disk for repair and the defaults stand in.
      const saved = HouseSettingsSchema.safeParse(houseSettings.get('house') ?? {})
      return saved.success ? saved.data : DEFAULT_HOUSE_SETTINGS
    },
    saveHouseSettings(next) {
      houseSettings.set('house', next)
      return next
    },
    saveProfile(next) {
      profile.set('current', next)
      return next
    },
    setSideRuntime(chatId, model, effort) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      chats.set(chatId, { ...chat, sideModel: model, sideEffort: effort })
      // The session goes with the pick: an id minted by one
      // CLI means nothing to the next.
      sideSessions.delete(chatId)
      return undefined
    },
    getSideSession(chatId) {
      const held = sideSessions.get(chatId)
      if (held === undefined)
        return undefined
      const chat = chats.get(chatId)
      // Derived rather than stored, and exact because changing the pick drops the
      // session in the same breath.
      const driver = driverForModel(chat?.sideModel ?? SIDE_CHAT_DEFAULTS.model)
      return { ...held, ...(driver === undefined ? {} : { driver }) }
    },
    setSideSession(chatId, sessionId, meta) {
      sideSessions.set(chatId, {
        sessionId,
        ...(meta?.contextEventId === undefined ? {} : { contextEventId: meta.contextEventId }),
        ...(meta?.seededThroughEventId === undefined
          ? {}
          : { seededThroughEventId: meta.seededThroughEventId }),
        ...(meta?.parentSeededThroughEventId === undefined
          ? {}
          : { parentSeededThroughEventId: meta.parentSeededThroughEventId }),
      })
      return undefined
    },
    clearSideSession(chatId) {
      sideSessions.delete(chatId)
      return undefined
    },
    getChat(chatId) {
      const chat = chats.get(chatId)
      return chat === undefined
        ? undefined
        : withCheckout({
          ...chat,
          botIds: isOpenRoom(chat) ? participantsOf(chat.id) : [...chat.memberIds],
          ...transcriptLine(chat.id),
        })
    },
    setChatMembers(chatId, memberIds) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      if (chat.kind !== 'group')
        throw new Error('only a group chat has an editable membership')
      chats.set(chatId, { ...chat, memberIds: checkGroupMembers(memberIds) })
      return undefined
    },
    deleteProject(projectId) {
      if (projectId === HOME_PROJECT_ID) throw new Error('the home room is built in and cannot be deleted')
      // The project's routines go too; dropping a routine drops its run chats
      // through the same ownership path.
      for (const routine of [...routines.values()]) {
        if (routine.projectId === projectId)
          dropRoutine(routine.id)
      }
      for (const chat of [...chats.values()]) {
        if (chat.projectId === projectId)
          dropChat(chat.id)
      }
      for (const [id, handoff] of workHandoffs) {
        if (handoff.projectId === projectId) workHandoffs.set(id, { ...handoff, state: 'deleted' })
      }
      projectSetup.delete(projectId)
      noteAges.delete(projectId)
      projects.delete(projectId)
      return undefined
    },
    updateProject(projectId, name, repoPaths, icon, color, memoryScope, mark) {
      const project = projects.get(projectId)
      // An update naming a project nobody holds is a no-op; the service refuses it
      // before it gets this far.
      if (project === undefined)
        return undefined
      projects.set(projectId, {
        id: project.id,
        name,
        icon: icon ?? project.icon,
        color: color ?? project.color,
        memoryScope: memoryScope ?? project.memoryScope,
        repoPaths: [...repoPaths],
        ...(project.threadChatId === undefined ? {} : { threadChatId: project.threadChatId }),
        ...(project.unlisted === undefined ? {} : { unlisted: project.unlisted }),
        ...(project.verifySkills === undefined ? {} : { verifySkills: project.verifySkills }),
        ...((mark === undefined ? project.letters === true : mark === 'letters') ? { letters: true as const } : {}),
        ...withRepoIcon(mark === undefined ? keptRepoIcon(project.repoIcon, repoPaths) : mark === 'letters' ? undefined : mark ?? undefined),
      })
      return undefined
    },
    setProjectThread(projectId, chatId) {
      const project = projects.get(projectId)
      if (project === undefined) throw new Error(`unknown project ${projectId}`)
      if (chatId !== null && chats.get(chatId)?.projectId !== projectId) throw new Error(`chat ${chatId} is not in project ${projectId}`)
      const { threadChatId: _thread, ...rest } = project
      projects.set(projectId, chatId === null ? rest : { ...rest, threadChatId: chatId })
      return undefined
    },
    setProjectUnlisted(projectId, unlisted) {
      const project = projects.get(projectId)
      if (project === undefined) throw new Error(`unknown project ${projectId}`)
      const { unlisted: _unlisted, ...rest } = project
      projects.set(projectId, unlisted ? { ...rest, unlisted: true } : rest)
      return undefined
    },
    setProjectVerifySkills(projectId, answer) {
      const project = projects.get(projectId)
      if (project === undefined) throw new Error(`unknown project ${projectId}`)
      // A no stays: a yes from another Session that finishes later does not reopen the offer.
      if (project.verifySkills !== 'declined') projects.set(projectId, { ...project, verifySkills: answer })
      return undefined
    },
    getProject(projectId) {
      return projectId === HOME_PROJECT_ID ? homeProject() : projects.get(projectId)
    },
    chatsForProject(projectId) {
      return stmtChatsForProject.all(projectId).map((row) => JSON.parse(String(row.value)) as Chat)
    },
    setChatTitle(chatId, title) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      chats.set(chatId, { ...chat, title })
      return undefined
    },
    setChatSettled(chatId, settled) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      if (settled && (chat.kind === 'dm' || chat.kind === 'group'))
        throw new Error('A DM or a group never settles.')
      const now = Date.now()
      // Picking a chat back up records when, so the sweep below can tell a rescue
      // from a chat nobody has touched.
      if (!settled)
        unsettledAt.set(chatId, now)
      chats.set(chatId, { ...chat, settledAt: settled ? now : null,
        ...(settled ? { legacySessionBotIds: undefined } : {}),
      })
      return undefined
    },
    chatReopenedAt(chatId) {
      return unsettledAt.get(chatId)
    },
    settleIdleChats(cutoff) {
      const now = Date.now()
      const moved: string[] = []
      const pendingWork = new Set([...workHandoffs.values()]
        .filter((handoff) => handoff.acceptedAt === null && handoff.state === 'active')
        .map((handoff) => handoff.workChatId))
      // A project thread is the project's standing room, never an inbox item to settle.
      for (const project of projects.values()) {
        if (project.threadChatId !== undefined) pendingWork.add(project.threadChatId)
      }
      // Nor is an open Track, or a Session it still counts: settling one by its age
      // would read as the user closing it.
      const openTracks = new Set([...tracks.values()].filter(isOpenTrack).map((track) => track.chatId))
      for (const chatId of openTracks) pendingWork.add(chatId)
      for (const handoff of workHandoffs.values()) {
        if (openTracks.has(handoff.sourceChatId)) pendingWork.add(handoff.workChatId)
      }
      for (const chat of [...chats.values()]) {
        // A dm and a group are endless threads, never an inbox item, so the sweep
        // never stamps one. Belt to the UI's braces: a stamp written before this
        // rule existed is ignored there rather than corrected here.
        if (chat.kind !== 'project' || pendingWork.has(chat.id))
          continue
        if (chat.settledAt !== null || chat.lastMessageAt >= cutoff)
          continue
        const rescued = unsettledAt.get(chat.id)
        if (rescued !== undefined && rescued >= cutoff)
          continue
        chats.set(chat.id, { ...chat, settledAt: now, legacySessionBotIds: undefined })
        moved.push(chat.id)
      }
      return moved
    },
    setChatArchived(chatId, archived) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      chats.set(chatId, { ...chat, archivedAt: archived ? Date.now() : null })
      return undefined
    },
    markChatShared(chatId) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      if (chat.shared === true) return false
      chats.set(chatId, { ...chat, shared: true })
      return true
    },
    deleteExpiredArchivedChats(cutoff) {
      const deleted: string[] = []
      // A hidden project keeps its thread archived until the user adds it back; that is not a Session to expire.
      const threads = new Set([...projects.values()].map((project) => project.threadChatId))
      for (const chat of [...chats.values()]) {
        if (chat.kind !== 'project' || chat.archivedAt === null || chat.archivedAt > cutoff || threads.has(chat.id))
          continue
        const side = [...chats.values()].find((candidate) => candidate.parentChatId === chat.id)
        deleted.push(chat.id, ...(side === undefined ? [] : [side.id]))
        dropChat(chat.id)
      }
      return deleted
    },
    deleteChat(chatId) {
      dropChat(chatId)
      return undefined
    },
    listTracks: () => [...tracks.values()],
    getTrack: (trackId) => tracks.get(trackId),
    trackForChat: (chatId) => [...tracks.values()].find((track) => track.chatId === chatId),
    createTrack(draft) {
      const track: Track = { ...draft, id: randomUUID(), createdAt: Date.now() }
      tracks.set(track.id, track)
      return track
    },
    updateTrack(trackId, change) {
      const held = tracks.get(trackId)
      const next = held === undefined ? undefined : change(held)
      if (next !== undefined) tracks.set(trackId, next)
      return next
    },
    listWorkHandoffs: () => [...workHandoffs.values()].map((row) => ({ ...row })),
    workHandoffsFrom: (sourceChatId) => stmtWorkHandoffsBySource.all(sourceChatId).map((row) => JSON.parse(String(row.value)) as WorkHandoff),
    blockedWorkHandoffs: () => stmtWorkHandoffsNamingBlocked.all()
      .map((row) => JSON.parse(String(row.value)) as WorkHandoff)
      .filter((handoff) => handoff.goalCompletion?.status === 'blocked' ||
        handoff.goalConfirmations?.some((round) => round.completion?.status === 'blocked') === true),
    getWorkHandoff: (handoffId) => workHandoffs.get(handoffId),
    workHandoffForSourceTurn(sourceChatId, sourceTurnId) {
      return [...workHandoffs.values()].find((row) => row.sourceChatId === sourceChatId && row.sourceTurnId === sourceTurnId && row.version > 0)
    },
    workHandoffForTarget(workChatId) {
      return handoffsForTarget(workChatId)[0]
    },
    reserveWorkHandoff(draft) {
      const existing = [...workHandoffs.values()].find((row) => row.sourceChatId === draft.sourceChatId && row.sourceTurnId === draft.sourceTurnId && (row.assignmentKey ?? 'default') === (draft.assignmentKey ?? 'default'))
      if (existing !== undefined)
        return { handoff: { ...existing }, created: false }
      const handoff: WorkHandoff = {
        id: options.filename === ':memory:' ? `handoff_${(handoffCounter += 1)}` : randomUUID(),
        sourceChatId: draft.sourceChatId,
        sourceTurnId: draft.sourceTurnId,
        assignmentKey: draft.assignmentKey ?? 'default',
        ...(draft.task === undefined ? {} : { task: draft.task }),
        ...(draft.summary === undefined ? {} : { summary: draft.summary }),
        ...(draft.kickoff === undefined ? {} : { kickoff: draft.kickoff }),
        ...(draft.authorBotId === undefined ? {} : { authorBotId: draft.authorBotId }),
        workChatId: null,
        projectId: draft.projectId,
        projectName: draft.projectName,
        title: draft.title,
        leadBotId: draft.leadBotId,
        leadBotName: draft.leadBotName,
        ...(draft.firstExecutor === undefined ? {} : { firstExecutor: draft.firstExecutor }),
        supportingBotIds: [...draft.supportingBotIds],
        supportingBotNames: [...draft.supportingBotNames],
        ...(draft.proposedRuntime === undefined ? {} : { proposedRuntime: draft.proposedRuntime }),
        ...(draft.attachments === undefined || draft.attachments.length === 0 ? {} : { attachments: [...draft.attachments] }),
        ...(draft.followUp === undefined ? {} : { followUp: { ...draft.followUp } }),
        ...(draft.fromSession === undefined ? {} : { fromSession: { ...draft.fromSession } }),
        state: 'active',
        result: null,
        resultAt: null,
        version: 0,
        ...(draft.revision === undefined || draft.revision <= 1 ? {} : { revision: draft.revision }),
        createdAt: Date.now(),
        acceptedAt: null,
      }
      workHandoffs.set(handoff.id, handoff)
      return { handoff: { ...handoff }, created: true }
    },
    removeWorkGoal(handoffId) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined) return undefined
      workHandoffs.set(handoffId, { ...handoff, state: 'deleted', workChatId: null, version: handoff.version + 1 })
      return undefined
    },
    finalizeWorkHandoff(handoffId, workChatId, note) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      if (handoff.version > 0)
        return { ...handoff }
      if (workChatId !== null && !chats.has(workChatId))
        throw new Error(`unknown chat ${workChatId}`)
      const sourceEvents = chats.has(handoff.sourceChatId) ? events.tail(handoff.sourceChatId) : undefined
      if (sourceEvents === undefined)
        throw new Error(`unknown chat ${handoff.sourceChatId}`)
      const saved = { ...handoff, workChatId, version: 1 }
      workHandoffs.set(handoffId, saved)
      const event = stampEvent({ ...note, workHandoffVersion: saved.version }, sourceEvents)
      events.append(handoff.sourceChatId, event)
      const source = chats.get(handoff.sourceChatId)
      if (source !== undefined)
        chats.set(source.id, { ...source, lastMessageAt: event.ts })
      return { ...saved }
    },
    transitionWorkHandoff(handoffId, transition, note) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      if (handoff.state === transition.state)
        return { ...handoff }
      const sourceEvents = chats.has(handoff.sourceChatId) ? events.tail(handoff.sourceChatId) : undefined
      if (sourceEvents === undefined)
        throw new Error(`unknown chat ${handoff.sourceChatId}`)
      const saved: WorkHandoff = { ...handoff, ...transition, version: handoff.version + 1 }
      workHandoffs.set(handoffId, saved)
      const event = stampEvent({ ...note, workHandoffVersion: saved.version }, sourceEvents)
      events.append(handoff.sourceChatId, event)
      const source = chats.get(handoff.sourceChatId)
      if (source !== undefined)
        chats.set(source.id, { ...source, lastMessageAt: event.ts })
      return { ...saved }
    },
    linkWorkHandoff(handoffId, link, note) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      const saved: WorkHandoff = { ...handoff, ...link, version: note === undefined ? handoff.version : handoff.version + 1 }
      if (note !== undefined) {
        const sourceEvents = chats.has(handoff.sourceChatId) ? events.tail(handoff.sourceChatId) : undefined
        if (sourceEvents === undefined)
          throw new Error(`unknown chat ${handoff.sourceChatId}`)
        workHandoffs.set(handoffId, saved)
        const event = stampEvent({ ...note, workHandoffVersion: saved.version }, sourceEvents)
        events.append(handoff.sourceChatId, event)
        const source = chats.get(handoff.sourceChatId)
        if (source !== undefined)
          chats.set(source.id, { ...source, lastMessageAt: event.ts })
      } else {
        workHandoffs.set(handoffId, saved)
      }
      return { ...saved }
    },
    transitionWorkLifecycle(chatId, handoffId, transition, note, landed) {
      const chat = chats.get(chatId)
      if (chat === undefined)
        throw new Error(`unknown chat ${chatId}`)
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      if (handoff.workChatId !== chatId)
        throw new Error(`Session handoff ${handoffId} does not target ${chatId}`)
      if (chat.archivedAt !== null)
        return { ...handoff }
      const held = handoff.goalCompletion
      if (landed !== undefined && (handoff.goalConfirmedAt !== landed.goalConfirmedAt || handoff.unsettledAt !== undefined ||
        held?.status !== 'complete' || (held.retries?.at(-1) ?? held.requestEventId) !== landed.attempt))
        return { ...handoff }
      const sourceEvents = chats.has(handoff.sourceChatId) ? events.tail(handoff.sourceChatId) : undefined
      if (sourceEvents === undefined)
        throw new Error(`unknown chat ${handoff.sourceChatId}`)
      const now = Date.now()
      const settled = transition.state === 'settled'
      if (!settled)
        unsettledAt.set(chatId, now)
      chats.set(chatId, { ...chat, settledAt: settled ? now : null,
        ...(settled ? { legacySessionBotIds: undefined } : {}),
      })
      // A confirmed result counts as settled by itself, so taking it out of Settled is
      // recorded on the handoff; settling it again drops the record.
      const { unsettledAt: priorUnsettle, ...settledHandoff } = handoff
      const next: WorkHandoff = settled ? settledHandoff
        : handoff.goalConfirmedAt === undefined ? handoff
        : { ...handoff, unsettledAt: priorUnsettle ?? now }
      if (handoff.state === transition.state) {
        workHandoffs.set(handoffId, next)
        return { ...next }
      }
      const saved: WorkHandoff = { ...next, ...transition, version: handoff.version + 1 }
      workHandoffs.set(handoffId, saved)
      const event = stampEvent({ ...note, workHandoffVersion: saved.version }, sourceEvents)
      events.append(handoff.sourceChatId, event)
      const source = chats.get(handoff.sourceChatId)
      if (source !== undefined)
        chats.set(source.id, { ...source, lastMessageAt: event.ts })
      return { ...saved }
    },
    recordWorkOutcome(handoffId, version, result, text) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined || handoff.version !== version || handoff.state !== 'settled' || handoff.result !== null)
        return undefined
      const saved: WorkHandoff = { ...handoff, result }
      workHandoffs.set(handoffId, saved)
      const note = chats.has(handoff.sourceChatId)
        ? [...events.get(handoff.sourceChatId)].reverse().find((event) =>
          event.type === 'system_note' && event.workHandoffId === handoffId && event.workHandoffVersion === version)
        : undefined
      if (note?.type === 'system_note') operations.replaceEvent(handoff.sourceChatId, { ...note, text })
      return { ...saved }
    },
    materializeWorkHandoff(handoffId, runtime, edit, attachments) {
      const held = workHandoffs.get(handoffId)
      if (held === undefined) throw new Error(`unknown Session handoff ${handoffId}`)
      const handoff = edit === undefined || held.workChatId !== null ? held : { ...held, task: edit }
      if (handoff.supersededById !== undefined) throw new Error(SUPERSEDED_PROPOSAL)
      if (handoff.state !== 'active') throw new Error('This session is no longer awaiting acceptance.')
      if (handoff.workChatId !== null) return handoff
      if (handoff.acceptedAt !== null) throw new Error('The accepted session no longer exists.')
      const task = handoff.task ?? handoff.kickoff
      if (!task) throw new Error('This session has no stored task.')
      if (runtime !== undefined && handoff.task === undefined) {
        throw new Error('This older proposal has a prewritten bot kickoff. Create a new session proposal to choose Single.')
      }
      const pin = runtime === undefined ? undefined : singleRuntime(runtime)
      const target = addChat({ kind: 'project', projectId: handoff.projectId, title: handoff.title,
        ...(pin === undefined ? {} : { mode: 'single' }),
      })
      if (pin !== undefined) operations.setChatOverride(target.id, SINGLE_CHAT_VOICE.id, pin)
      operations.appendEvent(target.id, {
        type: 'user_message', text: task, mentions: [], source: 'work_handoff',
        ...(pin === undefined ? {} : { instruction: `[Manor] Session accepted as Single with ${pin.model}. Complete the task below in this session.\n\n` }),
        ...attachmentFields(attachments),
        workHandoffId: handoff.id, workSourceChatId: handoff.sourceChatId,
        workAuthorBotId: handoff.authorBotId ?? handoff.leadBotId,
        workAuthorBotName: roster.get(handoff.authorBotId ?? handoff.leadBotId)?.name,
        ...(projects.get(handoff.projectId)?.threadChatId === handoff.sourceChatId ||
          [...tracks.values()].some((track) => track.chatId === handoff.sourceChatId && projects.has(handoff.projectId))
          ? { workProjectName: projects.get(handoff.projectId)!.name } : {}),
        ...(pin === undefined ? {
          ...(handoff.firstExecutor === undefined ? {} : { workFirstExecutorBotId: handoff.firstExecutor.botId }),
          workSupportingBotIds: handoff.supportingBotIds, workTargetLeadId: handoff.leadBotId,
        } : {}),
      })
      const saved = { ...handoff, workChatId: target.id }
      workHandoffs.set(handoffId, saved)
      return saved
    },
    resetWorkHandoffTarget(handoffId) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined || handoff.acceptedAt !== null || handoff.workChatId === null || !(handoff.task ?? handoff.kickoff)) return
      const chatId = handoff.workChatId
      const transcript = events.get(chatId)
      if (transcript.length !== 1 || transcript[0]?.type !== 'user_message' || transcript[0].workHandoffId !== handoffId) return
      if ((worktrees.get(chatId)?.length ?? 0) > 0) return
      workHandoffs.set(handoffId, { ...handoff, workChatId: null })
      dropChat(chatId)
    },
    acceptWorkHandoff(workChatId, startBranches) {
      const handoff = handoffsForTarget(workChatId)[0]
      if (handoff === undefined)
        throw new Error(`unknown Session handoff for ${workChatId}`)
      if (handoff.acceptedAt !== null)
        return { ...handoff }
      const saved: WorkHandoff = { ...handoff, acceptedAt: Date.now(), ...(startBranches === undefined || startBranches.length === 0 ? {} : { startBranches }) }
      workHandoffs.set(handoff.id, saved)
      return { ...saved }
    },
    reachWorkGoal(handoffId, note, evidence = [], changedFiles) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      if (handoff.workChatId === null)
        throw new Error(`Session handoff ${handoffId} has no Session chat`)
      if (handoff.goalReachedAt !== undefined)
        return undefined
      const { goalUnpublished: _unpublished, ...open } = handoff
      const saved: WorkHandoff = { ...open, goalReachedAt: Date.now(),
        ...(note.goalCompletion === undefined ? {} : { goalCompletion: note.goalCompletion }),
        ...(note.goalReport === undefined ? {} : {
          goalReport: note.goalReport, goalChangedFiles: changedFiles === undefined ? sessionChangedFiles(events.get(handoff.workChatId)) : [...changedFiles],
          version: handoff.version + 1,
        }),
      }
      workHandoffs.set(handoff.id, saved)
      if (note.goalReport !== undefined) {
        operations.appendEvent(handoff.sourceChatId, {
          type: 'system_note', kind: 'info', text: [note.goalReport.result, note.goalReport.limitations].filter(Boolean).join('\n'),
          workHandoffId: handoff.id, workHandoffVersion: saved.version,
        })
      }
      // No card draws the screenshots of a result this one replaces, and they are most of what a Session stores.
      events.dropReplacedEvidence(handoff.workChatId, new Set(handoffsForTarget(handoff.workChatId)
        .flatMap((held) => held.goalReport?.evidence?.map((shot) => shot.id) ?? [])))
      // The screenshots live in the Session's own store, written with its note.
      return operations.appendEvent(handoff.workChatId, {
        ...note, ...(note.goalReport === undefined ? {} : { workHandoffVersion: saved.version }),
      }, evidence)
    },
    reviseWorkGoal(handoffId, version, text, images = []) {
      const held = workHandoffs.get(handoffId)
      if (held === undefined || held.workChatId === null) throw new Error('This Session is no longer available.')
      if (held.goalConfirmedAt !== undefined) throw new Error('This result has already been confirmed. Start a new assignment for further changes.')
      if (held.version !== version || held.goalReachedAt === undefined) throw new Error('This result has changed. Read the current result before responding.')
      if (!awaitingFeedback(held)) throw new Error('This Session is no longer awaiting feedback.')
      const feedback = text.trim()
      if (!feedback || feedback.length > 40_000) throw new Error('Describe the requested change in at most 40,000 characters.')
      // The feedback lives only in the Session; the DM card reads the reopen note as Working.
      const { handoff, sourceEvent } = reopenGoal(held, `Changes requested for “${held.title}”.`)
      const lead = roster.get(held.leadBotId)?.name ?? held.leadBotName
      // A line of prose reads on with the mention. Anything longer, or a single line that
      // is itself a Markdown block, starts below it, or the mention turns its first line into prose.
      const block = feedback.includes('\n') || /^(?:[-*+] |\d+[.)] |#{1,6} |> ?|\|)/.test(feedback)
      const separator = block ? '\n\n' : ' '
      // A Single Session's one voice takes it unaddressed; a persona mention would reach nobody there.
      const single = chats.get(held.workChatId)?.mode === 'single'
      const event = operations.appendEvent(held.workChatId, {
        type: 'user_message', text: single ? feedback : `@${lead}${separator}${feedback}`, mentions: single ? [] : [held.leadBotId], dispatchState: 'pending',
        ...(images.length > 0 ? { images } : {}),
      })
      if (event.type !== 'user_message') throw new Error('Could not store the feedback.')
      return { handoff, event, sourceEvents: [sourceEvent] }
    },
    reopenWorkGoal(seen, note) {
      const held = workHandoffs.get(seen.id)
      const room = held?.workChatId == null ? undefined : chats.get(held.workChatId)
      if (held === undefined || room === undefined || room.archivedAt !== null || held.state === 'deleted' ||
        held.version !== seen.version || held.goalConfirmedAt !== seen.goalConfirmedAt) return undefined
      const settled = held.state === 'settled' || room.settledAt !== null
      if (held.goalReachedAt === undefined && !settled) return undefined
      if (settled) {
        unsettledAt.set(room.id, Date.now())
        chats.set(room.id, { ...room, settledAt: null })
      }
      const { handoff, sourceEvent } = reopenGoal({ ...held, state: 'active' }, `“${held.title}” reopened because files changed.`, true)
      return { handoff, sourceEvent, event: operations.appendEvent(room.id, { type: 'system_note', kind: 'info', text: note }) }
    },
    leaveWorkUnpublished(handoffId, version, why) {
      const held = workHandoffs.get(handoffId)
      // A goal set inside its own chat has no card elsewhere to say it on.
      if (held === undefined || held.version !== version || held.goalReachedAt !== undefined || !awaitingFeedback(held) ||
        held.sourceChatId === held.workChatId) return undefined
      workHandoffs.set(handoffId, { ...held, goalUnpublished: why })
      return held.goalUnpublished !== undefined ? undefined : operations.appendEvent(held.sourceChatId, {
        type: 'system_note', kind: 'info', text: workUnpublishedLine(why),
        workHandoffId: held.id, workHandoffVersion: held.version, workHandoffPhase: 'reopened',
      })
    },
    confirmWorkGoal(handoffId, version, completion, request, confirmRequest) {
      const handoff = workHandoffs.get(handoffId)
      if (handoff === undefined)
        throw new Error(`unknown Session handoff ${handoffId}`)
      if (handoff.goalReport !== undefined && handoff.version !== version)
        throw new Error('This result has changed. Read the current result before confirming it.')
      if (handoff.goalConfirmedAt !== undefined)
        return false
      if (handoff.goalReachedAt === undefined)
        throw new Error('Nobody has marked this goal reached yet.')
      if (request !== undefined && completion !== undefined && handoff.workChatId !== null) {
        // A Single Session's one voice takes it unaddressed; a persona mention would reach nobody there.
        const single = chats.get(handoff.workChatId)?.mode === 'single'
        // A request Manor runs itself is claimed from the start: no turn may pick it up,
        // and a restart mid-commit reads it as interrupted.
        const event = operations.appendEvent(handoff.workChatId, {
          type: 'user_message', text: '', instruction: request, mentions: single ? [] : [handoff.leadBotId],
          dispatchState: confirmRequest?.manor === true ? 'started' : 'pending',
          ...(confirmRequest === undefined ? {} : { confirmRequest }),
        })
        completion = { ...completion, requestEventId: event.id }
      }
      const { unsettledAt: _unsettled, ...current } = handoff
      workHandoffs.set(handoff.id, { ...current, goalConfirmedAt: Date.now(),
        ...(completion === undefined ? {} : { goalCompletion: completion }),
      })
      if (completion?.status === 'complete' && handoff.workChatId !== null) {
        const room = chats.get(handoff.workChatId)
        if (room !== undefined) chats.set(room.id, { ...room, legacySessionBotIds: undefined })
      }
      return true
    },
    updateWorkCompletion(handoffId, completion) {
      const handoff = workHandoffs.get(handoffId)
      const past = handoff?.goalConfirmations?.findIndex((round) => round.completion?.requestEventId === completion.requestEventId)
      if (handoff !== undefined && completion.requestEventId !== undefined && past !== undefined && past >= 0) {
        workHandoffs.set(handoffId, { ...handoff, goalConfirmations: handoff.goalConfirmations?.map((round, index) =>
          index === past ? { ...round, completion } : round) })
        return
      }
      if (handoff?.goalConfirmedAt === undefined || handoff.goalCompletion === undefined) throw new Error('No accepted result to finish.')
      if (handoff.goalCompletion.requestEventId !== completion.requestEventId) throw new Error('The accepted result changed.')
      workHandoffs.set(handoffId, { ...handoff, goalCompletion: completion })
      if (completion.status === 'complete' && handoff.workChatId !== null) {
        const room = chats.get(handoff.workChatId)
        if (room !== undefined) chats.set(room.id, { ...room, legacySessionBotIds: undefined })
      }
    },
    retryWorkCompletion(handoffId, requestEventId, request, confirmRequest, from = 'blocked') {
      const handoff = workHandoffs.get(handoffId)
      const held = handoff?.goalCompletion
      if (handoff === undefined || handoff.goalConfirmedAt === undefined || held === undefined || handoff.workChatId === null ||
        held.requestEventId !== requestEventId || held.status !== from) {
        throw new Error(from === 'blocked' ? 'This merge is no longer blocked.' : 'This commit is no longer Manor\'s to hand over.')
      }
      const single = chats.get(handoff.workChatId)?.mode === 'single'
      const event = operations.appendEvent(handoff.workChatId, {
        type: 'user_message', text: '', instruction: request, mentions: single ? [] : [handoff.leadBotId], dispatchState: 'pending', confirmRequest,
      })
      if (event.type !== 'user_message') throw new Error('Could not store the retry.')
      // Retry starts the commit afresh, and Manor's own merge after it with a new budget.
      const { retryRefused: _refused, message: _message, merge: _merge, ...rest } = held
      const saved = { ...handoff, goalCompletion: { ...rest, status: 'pending' as const, retries: [...held.retries ?? [], event.id] } }
      workHandoffs.set(handoffId, saved)
      return { handoff: { ...saved }, event }
    },
    // Read through `PERSONA_TOOLS` rather than as stored: a row saved under tool groups
    // may hold a narrower list, and no driver may keep honouring it.
    loadRoster: () => [...roster.values()].map((bot) => ({ ...bot, allowedTools: [...PERSONA_TOOLS] })),
    saveBot(draft: BotDraft) {
      const at = draft.id === undefined ? -1 : ([...roster.values()].findIndex((bot) => bot.id === draft.id))
      // An update naming an id nobody holds throws rather than quietly creating a
      // second persona.
      if (draft.id !== undefined && at === -1)
        throw new Error(`unknown bot ${draft.id}`)
      const id = draft.id ?? deriveBotId(draft.name, [...roster.values()].map((bot) => bot.id))
      const saved = toBot({ ...draft, placement: draft.placement ?? roster.get(id)?.placement }, id)
      // Cleared before the saved persona lands rather than after: a moment with no
      // chief of staff is a state Manor already handles, a moment with two is not.
      if (saved.isCos) {
        for (const [index, bot] of roster.entries()) {
          if (bot.id !== id && bot.isCos)
            roster.set(index, { ...bot, isCos: false })
        }
      }
      roster.set(id, saved)
      return saved
    },
    deleteBot(botId) {
      roster.delete(botId)
      // A deleted persona takes its CLI sessions with it; a resurrected name must
      // start fresh.
      dropBotRows(botId)
      for (const chat of [...chats.values()]) {
        if (chat.kind === 'pair' && chat.memberIds.includes(botId))
          dropChat(chat.id)
      }
      return undefined
    },
    listMcpServers: () => [...mcpServers.values()],
    saveMcpServer(draft, probed) {
      if (draft.id !== undefined && !mcpServers.has(draft.id)) throw new Error(`unknown MCP server ${draft.id}`)
      const id = draft.id ?? (options.filename === ':memory:' ? `mcp_${(mcpCounter += 1)}` : randomUUID())
      const server: McpServerConfig = {
        id,
        name: draft.name,
        command: draft.command,
        args: [...draft.args],
        envKeys: [...draft.envKeys],
        ...(draft.httpHeaders === undefined ? {} : { httpHeaders: draft.httpHeaders.map((header) => ({ ...header })) }),
        ...(draft.url !== undefined && draft.url.trim().length > 0 ? { url: draft.url.trim() } : {}),
        description: draft.description,
        writes: draft.writes,
        effectPolicy: draft.effectPolicy,
        tools: [...probed.tools],
        readOnlyTools: [...probed.readOnlyTools],
        schemaChars: probed.schemaChars,
      }
      mcpServers.set(id, server)
      return server
    },
    deleteMcpServer(serverId) {
      mcpServers.delete(serverId)
      detachEverywhere(serverId)
      return undefined
    },
    listSkills: () => [...skills.values()],
    saveSkill(skill, bundle = []) {
      const saved: SkillConfig = { ...skill, sources: [...skill.sources] }
      skills.set(saved.id, saved)
      skillBundles.set(saved.id, bundle.map((file) => ({ ...file, bytes: file.bytes.slice() })))
      return saved
    },
    loadSkillBundle(skillId) {
      return (skillBundles.get(skillId) ?? []).map((file) => ({ ...file, bytes: file.bytes.slice() }))
    },
    deleteSkill(skillId) {
      skills.delete(skillId)
      skillBundles.delete(skillId)
      detachSkillEverywhere(skillId)
      return undefined
    },
    loadEvents: (chatId) => events.get(chatId) ?? [],
    loadEvent: (chatId, eventId) => events.getEvent(chatId, eventId),
    loadNewestThread: (chatId, limit) => events.newest(chatId, limit),
    loadNewestStretch: (chatId, budget, maxBytes, activeTurnId) => events.newestStretch(chatId, budget, maxBytes, activeTurnId),
    loadBeforeStretch: (chatId, before, budget, maxBytes) => events.beforeStretch(chatId, before, budget, maxBytes),
    loadThreadContinuation: (chatId, request) => events.continuation(chatId, request),
    loadChatUsage: (chatId) => events.usage(chatId),
    loadUserImageRefs: (chatId) => events.userImageRefs(chatId),
    loadTurnEndings: (chatId) => events.turnEndings(chatId),
    lastEventId: (chatId) => events.lastEventId(chatId),
    loadEventsBefore: (chatId, before, limit) => events.before(chatId, before, limit),
    loadEventsAfter: (chatId, after) => events.after(chatId, after),
    hasStartedUserBefore: (chatId, before) => events.hasStartedUserBefore(chatId, before),
    turnSweepScope() {
      const mark = turnSweep.get('through')
      const chatIds = mark === undefined ? undefined : events.chatsAfter(mark)
      return { through: events.newestPosition(), ...(chatIds === undefined ? {} : { chatIds }) }
    },
    markTurnSweep(through) {
      if (through === undefined) turnSweep.delete('through')
      else turnSweep.set('through', through)
      return undefined
    },
    saveUsageContinuation(continuation) {
      usageContinuations.set(continuationKey(continuation.chatId, continuation.botId), continuation)
      return undefined
    },
    listUsageContinuations: () => [...usageContinuations.values()],
    claimDueUsageContinuations(now) {
      const due = [...usageContinuations.entries()].filter(([, continuation]) => continuation.continueAt <= now)
      for (const [key] of due) usageContinuations.delete(key)
      return due.map(([, continuation]) => continuation)
    },
    cancelUsageContinuations(chatId, botId) {
      const gone = [...usageContinuations.entries()].filter(([, continuation]) =>
        continuation.chatId === chatId && (botId === undefined || continuation.botId === botId))
      for (const [key] of gone) usageContinuations.delete(key)
      return gone.map(([, continuation]) => continuation)
    },
    loadThread(chatId, since) {
      // Read first: it is `get` that notices a write from outside and starts a new epoch.
      const thread = events.get(chatId) ?? []
      const rewritten = since === undefined ? undefined : events.rewrittenSince(chatId, since)
      return { events: thread, sync: events.sync(chatId), ...(rewritten === undefined ? {} : { rewritten }) }
    },
    loadDocument: (chatId, documentId) => events.loadDocument(chatId, documentId),
    documentIds: (chatId) => events.documentIds(chatId),
    scratchMentions: (chatId, folder) => events.scratchMentions(chatId, folder),
    recordTriggerEvents: (drafts) => triggers.record(drafts),
    listTriggerEvents: (source, options) => triggers.list(source, options?.open === true),
    holdTriggerEvents: (source) => triggers.hold(source),
    claimTriggerEvents: (source, now, staleBefore) => triggers.claim(source, now, staleBefore),
    settleTriggerEvent: (id, outcome) => triggers.settle(id, outcome),
    getTriggerCursor: (source) => triggers.cursor(source),
    setTriggerCursor: (source, value) => triggers.setCursor(source, value),
    listCanvasDesigns: (chatId) => canvas.list(chatId),
    listAllCanvasDesigns: () => canvas.listAll(),
    loadCanvasDesign: (designId) => canvas.load(designId),
    saveCanvasDesign(design, by, place) {
      // A turn can outlive its chat; a save that lands after the delete would leave rows nothing removes.
      if (place?.chatId != null && !chats.has(place.chatId)) throw new Error(`unknown chat ${place.chatId}`)
      canvas.save(design, by, place)
      return undefined
    },
    removeCanvasDesign: (designId) => canvas.remove(designId),
    stepCanvasDesign: (designId, direction) => canvas.step(designId, direction),
    renameCanvasDesign: (designId, title) => canvas.rename(designId, title),
    moveCanvasDesign: (designId, folderId) => canvas.move(designId, folderId),
    listCanvasFolders: () => canvas.listFolders(),
    canvasFolderOfProject: (projectId) => canvas.projectFolder(projectId),
    createCanvasFolder: (name) => canvas.createFolder(name),
    renameCanvasFolder: (folderId, name) => canvas.renameFolder(folderId, name),
    removeCanvasFolder: (folderId) => canvas.removeFolder(folderId),
    listUnresolvedOutboundSubmissions() {
      return events.unresolved()
    },
    getOutboundThreadDecision(key) {
      const held = outboundThreadDecisions.get(`${key.channel}\0${key.route}\0${key.threadId}`)
      return held === undefined ? undefined : { ...held }
    },
    saveOutboundThreadDecision(key, decision) {
      outboundThreadDecisions.set(`${key.channel}\0${key.route}\0${key.threadId}`, { ...decision })
      return undefined
    },
    deleteOutboundThreadDecision(key) {
      outboundThreadDecisions.delete(`${key.channel}\0${key.route}\0${key.threadId}`)
      return undefined
    },
    appendEvent(chatId, draft: DraftEvent, originals = []) {
      const existing = chats.has(chatId) ? events.tail(chatId) : undefined
      if (existing === undefined)
        throw new Error(`unknown chat ${chatId}`)
      for (const original of originals) events.saveDocument(chatId, original.id, original.bytes)
      const event = stampEvent(draft, existing)
      events.append(chatId, event)
      const chat = chats.get(chatId)
      // Confirm's and Retry's own commit requests carry `confirmRequest`; they are the approval at work, not new work.
      // Manor's message about its own merge belongs to the confirmation it serves too.
      if (event.type === 'user_message' && event.source === undefined && event.confirmRequest === undefined && event.mergeTrouble === undefined && chat?.settledAt === null && chat.archivedAt === null) {
        const held = operations.workHandoffForTarget(chatId)
        if (held?.state === 'active' && held.goalConfirmedAt !== undefined) reopenConfirmedGoal(held)
      }
      if (chat !== undefined)
        chats.set(chatId, { ...chat, lastMessageAt: event.ts })
      return event
    },
    replaceEvent(chatId, event) {
      if (!chats.has(chatId))
        throw new Error(`unknown chat ${chatId}`)
      events.replace(chatId, scrubPersistedEvent(event))
      return undefined
    },
    patchEvent(chatId, eventId, change) {
      if (!chats.has(chatId))
        throw new Error(`unknown chat ${chatId}`)
      const stored = events.getEvent(chatId, eventId)
      const next = stored === undefined ? undefined : change(stored)
      if (next === undefined) return undefined
      if (next.id !== eventId) throw new Error('a patch keeps the event id')
      const scrubbed = scrubPersistedEvent(next)
      events.replace(chatId, scrubbed)
      return scrubbed
    },
    getChatSummary(chatId) {
      const held = summaries.get(chatId)
      return held === undefined ? undefined : { ...held }
    },
    setChatSummary(chatId, summary, throughEventId) {
      if (!chats.has(chatId))
        throw new Error(`unknown chat ${chatId}`)
      assertEventId(throughEventId)
      const held = summaries.get(chatId)
      if (held !== undefined && !isLaterEventId(throughEventId, held.throughEventId)) {
        return undefined
      }
      summaries.set(chatId, { summary, throughEventId, updatedAt: Date.now() })
      return undefined
    },
    getSessions(chatId, botId) {
      // One indexed point read per provider, unknown provenance last, rather than a
      // scan of every session in the house on every turn.
      return [...DriverSchema.options, undefined].flatMap((driver) => {
        const held = sessions.get(sessionKey(chatId, botId, driver))
        if (held === undefined)
          return []
        return [{
          sessionId: held.sessionId,
          ...(held.driver === undefined ? {} : { driver: held.driver }),
          ...(held.seededThroughEventId === undefined
            ? {}
            : { seededThroughEventId: held.seededThroughEventId }),
        }]
      })
    },
    setSession(chatId, botId, sessionId, meta) {
      if (!chats.has(chatId)) throw new Error(`unknown chat ${chatId}`)
      const single = chats.get(chatId)?.mode === 'single'
      if (single ? botId !== SINGLE_CHAT_VOICE.id : !roster.has(botId)) throw new Error(`unknown bot ${botId}`)
      // The provider is not carried forward from the last write: an absent one means
      // the caller has none, and inheriting would claim a session belongs to a CLI
      // that never saw it.
      sessions.set(sessionKey(chatId, botId, meta?.driver), {
        sessionId,
        ...(meta?.driver === undefined ? {} : { driver: meta.driver }),
        ...(meta?.seededThroughEventId === undefined
          ? {}
          : { seededThroughEventId: meta.seededThroughEventId }),
      })
      return undefined
    },
    clearSession(chatId, botId, driver) {
      if (driver !== undefined) {
        sessions.delete(sessionKey(chatId, botId, driver))
        return undefined
      }
      for (const key of [...sessions.keys()]) {
        if (key.startsWith(`${pairKey(chatId, botId)}::`))
          sessions.delete(key)
      }
      return undefined
    },
    clearSessions(chatIds) {
      // Prefixes rather than a split, the same way `dropChat` drops one chat's
      // sessions. One way to do one thing.
      for (const chatId of chatIds) {
        for (const key of [...sessions.keys()]) {
          if (key.startsWith(`${chatId}::`))
            sessions.delete(key)
        }
      }
      return undefined
    },
    loadChatOverrides(chatId) {
      const forChat: Record<string, ChatOverride> = {}
      for (const [key, pin] of pins) {
        const [inChat, botId] = key.split('::')
        if (inChat !== chatId || botId === undefined)
          continue
        forChat[botId] = { ...pin }
      }
      return forChat
    },
    loadChatWorktrees(chatId) {
      return (worktrees.get(chatId) ?? []).map((row) => ({ ...row }))
    },
    replaceChatWorktrees(chatId, rows) {
      if (!chats.has(chatId))
        throw new Error(`unknown chat ${chatId}`)
      if (rows.length === 0)
        worktrees.delete(chatId)
      else
        worktrees.set(chatId, rows.map((row) => ({ ...row })))
      return undefined
    },
    setChatOverride(chatId, botId, override) {
      // A pin on a chat that is gone, or on a persona who is, is
      // refused rather than stored.
      if (!chats.has(chatId))
        throw new Error(`unknown chat ${chatId}`)
      const single = chats.get(chatId)?.mode === 'single'
      if (override.auto === true && ['side', 'pair', 'run'].includes(chats.get(chatId)!.kind)) {
        throw new Error('Auto mode is available for conversations with bots only')
      }
      if (single) {
        if (botId !== SINGLE_CHAT_VOICE.id) throw new Error('single sessions take no bot pins')
        if (singleRuntimeRequired(override)) singleRuntime(override)
      } else if (botId === SINGLE_CHAT_VOICE.id || !roster.has(botId)) {
        throw new Error(`unknown bot ${botId}`)
      }
      const key = pairKey(chatId, botId)
      const pin: ChatOverride = {
        ...(override.driver === undefined ? {} : { driver: override.driver }),
        ...(override.model === undefined ? {} : { model: override.model }),
        ...(override.effort === undefined ? {} : { effort: override.effort }),
        ...(override.speed === undefined ? {} : { speed: override.speed }),
        // Both values are stored, because absent now means Auto is on: dropping a
        // `false` would turn one chat's opt-out back into the default on next read.
        ...(override.auto === undefined ? {} : { auto: override.auto }),
        // A DM is the exception: Auto never claims it, and an empty pin there is the
        // user handing the chat back to its bot's own Model, so nothing is kept.
        ...(override.autoResolved === true || (chats.get(chatId)!.kind !== 'dm' && pins.get(key)?.autoResolved === true) ? { autoResolved: true } : {}),
        ...(override.lastOn === undefined ? {} : { lastOn: override.lastOn }),
      }
      // Nothing left in it deletes the pin.
      if (pin.driver === undefined &&
        pin.model === undefined &&
        pin.effort === undefined &&
        pin.speed === undefined &&
        pin.auto === undefined &&
        pin.autoResolved === undefined &&
        pin.lastOn === undefined)
        pins.delete(key)
      else
        pins.set(key, pin)
      return undefined
    },
    usageRuns: () => events.usageRuns(),
    searchMessages: (query, options) => events.searchMessages(query, options),
    findInChat: (chatId, query, limit) => events.findInChat(chatId, query, limit),
    // Newest first.
    listRoutines: () => [...routines.values()].sort((a, b) => b.createdAt - a.createdAt).map((routine) => ({ ...routine })),
    saveRoutine(draft, checkScript) {
      const checked = checkRoutineDraft(draft, Date.now(), draft.id === undefined ? undefined : routines.get(draft.id))
      // Both possible targets, plus the persona: a schedule pointing
      // into something gone is refused rather than saved to fail later.
      if (checked.projectId !== null && !knownRoom(checked.projectId)) {
        throw new Error(`unknown project ${checked.projectId}`)
      }
      if (checked.chatId !== null && !chats.has(checked.chatId)) {
        throw new Error(`unknown chat ${checked.chatId}`)
      }
      if (checked.botId !== SINGLE_CHAT_VOICE.id && ![...roster.values()].some((bot) => bot.id === checked.botId)) {
        throw new Error(`unknown bot ${checked.botId}`)
      }
      const existing = checked.id === undefined ? undefined : routines.get(checked.id)
      // An update naming an id nobody holds throws the way "no row matched" does,
      // rather than quietly creating a second routine on the same schedule.
      if (checked.id !== undefined && existing === undefined) {
        throw new Error(`unknown routine ${checked.id}`)
      }
      // A one-time fire in flight ends its row when it finishes, so a new moment
      // written under it would be ended by the run it was meant to replace. Held for
      // as long as any lease is on the row, not only a live one: a stalled run can
      // still land its completion until recovery ends it and clears the lease.
      if (existing !== undefined && existing.runAt !== null && checked.runAt !== existing.runAt &&
        existing.runningSince !== null) {
        throw new Error(RUNNING_ONE_TIME)
      }
      // The script speaks for one bot in one DM. Moved to another, or turned into a
      // reminder, it has no owner left whose access it runs with.
      const kept = existing !== undefined && existing.chatId === checked.chatId && existing.botId === checked.botId
        ? existing.checkScript : null
      const script = checked.chatId === null || checked.action === 'remind' ? null
        : checkScript === undefined ? kept : checkScript
      const saved: Routine = {
        id: existing?.id ?? (options.filename === ':memory:' ? `routine_${(routineCounter += 1)}` : randomUUID()),
        projectId: checked.projectId,
        chatId: checked.chatId,
        botId: checked.botId,
        name: checked.name,
        description: checked.description,
        prompt: checked.prompt,
        cron: checked.cron,
        timezone: checked.timezone,
        enabled: checked.enabled,
        notify: checked.notify,
        model: checked.model,
        effort: checked.effort,
        nextRunAt: checked.nextRunAt,
        runAt: checked.runAt,
        lateUntil: checked.lateUntil,
        action: checked.action,
        checkScript: script,
        lastCheck: script === null ? null : existing?.lastCheck ?? null,
        endState: checked.endState,
        endedAt: checked.endedAt,
        lastRunAt: existing?.lastRunAt ?? null,
        lastSkippedAt: existing?.lastSkippedAt ?? null,
        // A save is an edit, not a verdict on the runs that came before it: the
        // failure count survives so a routine two failures deep is not reset by a
        // typo fix, and Manor's own reason survives with it.
        consecutiveFailures: existing?.consecutiveFailures ?? 0,
        disabledReason: existing?.disabledReason ?? null,
        // An edit does not end the run that is in flight, so it does not release
        // the lease either; the run that holds it is the only thing that may.
        runningSince: existing?.runningSince ?? null,
        lastContextTokens: existing?.lastContextTokens ?? null,
        // DM fire ids name messages in the DM the routine spoke in; moved elsewhere,
        // that history is no longer shown, so its unread runs could never be read.
        unreadRunIds: existing !== undefined && existing.chatId === checked.chatId ? existing.unreadRunIds : [],
        createdAt: existing?.createdAt ?? Date.now(),
      }
      routines.set(saved.id, saved)
      return { ...saved }
    },
    deleteRoutine(routineId) {
      dropRoutine(routineId)
      return undefined
    },
    purgeEndedRoutines(endedBefore) {
      const withRuns = new Set([...chats.values()].map((chat) => chat.routineId))
      const stale = [...routines.values()].filter((routine) =>
        routine.chatId !== null && routine.endedAt !== null && routine.endedAt <= endedBefore && !withRuns.has(routine.id),
      )
      for (const routine of stale) dropRoutine(routine.id)
      return stale.length
    },
    listRuns(routineId) {
      return [...chats.values()]
        .filter((chat) => chat.routineId === routineId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((chat) => withCheckout(chat))
    },
    setRoutineEnabled(routineId, enabled) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return undefined
      if (enabled && routine.endState !== null)
        throw new Error(ENDED_ROUTINE)
      const saved: Routine = {
        ...routine,
        enabled,
        // A paused one-time routine comes back on its own moment, even a passed one:
        // the scheduler then treats it as late, which is the honest reading.
        nextRunAt: !enabled ? null : routine.runAt ?? nextRunAfter(routine.cron, routine.timezone, Date.now()),
        // Off by hand needs no explanation, and Manor's own reason for turning it
        // off stops being true the moment the routine is back on.
        disabledReason: null,
        // Turning a self-disabled routine back on is the user saying the thing that
        // broke it is fixed. Keeping the count would leave it one failure from a
        // limit it can no longer reach, which is a routine that never self-disables
        // again rather than one that starts over.
        consecutiveFailures: enabled ? 0 : routine.consecutiveFailures,
      }
      routines.set(routineId, saved)
      return { ...saved }
    },
    claimDueRoutine(now) {
      const due = [...routines.values()]
        .filter((routine) => routine.enabled &&
        routine.nextRunAt !== null &&
        routine.nextRunAt <= now &&
        // Excluded from the candidates rather than only refused by the claim:
        // a routine whose run outlives
        // its next slot must not be the one row that starves the others.
        free(routine, now))
        .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))[0]
      if (due === undefined)
        return undefined
      return claim(due, now)
    },
    claimRoutine(routineId, now) {
      const routine = routines.get(routineId)
      // A disabled routine has no `nextRunAt` to compare on, so there is nothing
      // here that could be claimed exclusively; the service refuses the hand run
      // before it gets this far.
      if (routine === undefined || !routine.enabled || routine.nextRunAt === null)
        return undefined
      return claim(routine, now)
    },
    leaseRoutine(routineId, now) {
      const routine = routines.get(routineId)
      if (routine === undefined || !routine.enabled || routine.endState !== null || !free(routine, now))
        return undefined
      routines.set(routineId, { ...routine, runningSince: now })
      return { routine: { ...routine, runningSince: now }, dueAt: now, lease: now }
    },
    recordRoutineRun(routineId, record: RoutineRunRecord) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return undefined
      // The fence: this run only gets to write while the row still carries the lease
      // it was claimed under. A worker that stalled past the lease and came back to a
      // row somebody else now holds writes nothing and is told so.
      if (routine.runningSince !== record.lease)
        return undefined
      const saved: Routine = {
        ...routine,
        ...(record.lastRunAt === undefined ? {} : { lastRunAt: record.lastRunAt }),
        consecutiveFailures: record.consecutiveFailures,
        disabledReason: record.disabledReason,
        // The run is over, so it hands the lease back rather than leaving the next
        // caller to wait it out.
        runningSince: null,
        lastContextTokens: record.contextTokens,
        // Only ever downwards, so a routine switched off mid-run stays off. The
        // constraint rides along: a routine Manor just turned off must not keep a
        // fire time the claim could still take.
        ...(record.disabled || record.ended !== undefined ? { enabled: false, nextRunAt: null } : {}),
        ...(record.ended === undefined ? {} : { endState: record.ended.state, endedAt: record.ended.at }),
        unreadRunIds: withUnreadRun(routine.unreadRunIds, record.unreadRunId),
      }
      routines.set(routineId, saved)
      return { ...saved }
    },
    markRoutineRunsRead(routineId, runIds) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return false
      const read = new Set(runIds)
      const unreadRunIds = routine.unreadRunIds.filter((id) => !read.has(id))
      if (unreadRunIds.length === routine.unreadRunIds.length)
        return false
      routines.set(routineId, { ...routine, unreadRunIds })
      return true
    },
    markAllRoutineRunsRead() {
      let changed = false
      for (const routine of [...routines.values()]) {
        if (routine.unreadRunIds.length === 0)
          continue
        routines.set(routine.id, { ...routine, unreadRunIds: [] })
        changed = true
      }
      return changed
    },
    recordRoutineSkip(routineId, skippedAt, lease) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return undefined
      if (routine.runningSince !== lease)
        return undefined
      // A skip claimed the row and never ran it, so it releases the lease too.
      const saved: Routine = { ...routine, lastSkippedAt: skippedAt, runningSince: null }
      routines.set(routineId, saved)
      return { ...saved }
    },
    recordRoutineCheck(routineId, { check, runAt, lease }) {
      const routine = routines.get(routineId)
      if (routine === undefined || routine.runningSince !== lease)
        return undefined
      const moved = routine.runAt !== runAt
      const over = check.result === 'nothing' || !routine.enabled || moved
      const saved: Routine = {
        ...routine,
        // Removed while it ran: the row no longer has a check to speak about.
        lastCheck: routine.checkScript === null ? null : check,
        ...(over ? { runningSince: null } : {}),
        // A one-time check that found nothing had its one fire.
        ...(check.result === 'nothing' && runAt !== null && !moved
          ? { enabled: false, nextRunAt: null, endState: 'done' as const, endedAt: check.at }
          : {}),
      }
      routines.set(routineId, saved)
      return { ...saved }
    },
    removeRoutineCheck(routineId) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return undefined
      const saved: Routine = { ...routine, checkScript: null, lastCheck: null }
      routines.set(routineId, saved)
      return { ...saved }
    },
    cancelRoutine(routineId, now) {
      const routine = routines.get(routineId)
      if (routine === undefined)
        return undefined
      if (routine.runAt === null)
        throw new Error('Only a one-time routine can be cancelled; turn a recurring one off instead.')
      if (routine.endState !== null)
        throw new Error(ENDED_ROUTINE)
      // The same hold as a reschedule: a stalled run could still end it `done`.
      if (routine.runningSince !== null)
        throw new Error(RUNNING_ONE_TIME)
      const saved: Routine = { ...routine, enabled: false, nextRunAt: null, endState: 'cancelled', endedAt: now }
      routines.set(routineId, saved)
      return { ...saved }
    },
  }
  /**
  * Takes a due row, rolls it forward and marks it running. The caller owns the
  * BEGIN IMMEDIATE transaction the store wrapper opens and this runs synchronously
  * inside it, so the read and the replace happen under one write lock: a second
  * scheduler on another connection waits for the commit and then sees the lease.
  */
  function claim(routine: Routine, now: number): ClaimedRoutine | undefined {
    const dueAt = routine.nextRunAt
    if (dueAt === null)
      return undefined
    // The lease, and the only reason a claim on a routine that is due can fail: a
    // rolled `nextRunAt` is a value the second caller would happily claim in turn.
    if (!free(routine, now))
      return undefined
    const claimed: Routine = {
      ...routine,
      // A one-time routine has no next slot. Clearing it here, in the claim, is what
      // makes its single fire at most once: nothing can claim it again, not a second
      // server, not a restart after a crash mid-run.
      nextRunAt: routine.runAt === null ? nextRunAfter(routine.cron, routine.timezone, now) : null,
      runningSince: now,
    }
    routines.set(routine.id, claimed)
    return { routine: claimed, dueAt, lease: now }
  }
  /** Nothing holds this row: never claimed, or claimed by a process long gone. */
  function free(routine: Routine, now: number): boolean {
    return routine.runningSince === null || now - routine.runningSince >= ROUTINE_LEASE_MS
  }
  // Repair confirmations left current by older servers. A manual Settle remains authoritative.
  transaction(db, () => {
    for (const held of workHandoffs.values()) {
      const room = held.workChatId === null ? undefined : chats.get(held.workChatId)
      const confirmedAt = held.goalConfirmedAt
      if (confirmedAt === undefined || held.state !== 'active' || room?.settledAt !== null || room.archivedAt !== null) continue
      const history = events.get(room.id)
      let reached = -1
      history.forEach((event, index) => { if (event.type === 'system_note' && event.workGoalHandoffId === held.id) reached = index })
      if (history.slice(reached + 1).some((event) => event.type === 'user_message' && event.source === undefined && event.mergeTrouble === undefined &&
        event.id !== held.goalCompletion?.requestEventId && event.confirmRequest === undefined && event.ts >= confirmedAt &&
        // Legacy Confirm wrote no request id; its server-generated prefix is the surviving provenance.
        !(held.goalReport === undefined && held.goalCompletion?.requestEventId === undefined &&
          CONFIRM_REQUEST_PREFIX.test(modelTextOf(event))))) reopenConfirmedGoal(held)
    }
  })
  // The project folders of the Design door follow the projects, from the first start on.
  transaction(db, () => canvas.syncFolders([...projects.values()]))
  const store = Object.fromEntries(Object.entries(operations).map(([key, operation]) => [key,
    key === 'subscribeHouseholdChanges' ? operation : (...args: unknown[]) => {
      const run = READS.has(key as keyof SyncStore) ? readTransaction : transaction
      try {
        const result: unknown = run(db, () => {
          const done: unknown = Reflect.apply(operation, operations, args)
          if (PROJECT_CHANGES.has(key)) canvas.syncFolders([...projects.values()])
          return done
        })
        return Promise.resolve(result)
      } catch (error) {
        events.clearCache()
        return Promise.reject(error)
      }
    },
  ])) as unknown as Store
  return { ...store, db, close: () => db.close() }
}

/** The writes that can make, rename or remove a project or give it a thread, after which its design folder follows. */
const PROJECT_CHANGES = new Set<string>(['createProject', 'updateProject', 'deleteProject', 'setProjectThread'])

type SyncStore = { [K in keyof Store]: (...args: Parameters<Store[K]>) => Awaited<ReturnType<Store[K]>> }

/**
* Operations that only read. They run in a deferred snapshot, so another connection
* holding the write lock cannot stall the event loop on them. Every operation not
* named here, including the routine claims, takes BEGIN IMMEDIATE. A write added to
* one of these fails under `query_only` rather than quietly upgrading the lock.
*/
const READS = new Set<keyof SyncStore>([
  'listPushTokens', 'listProjects', 'listChats', 'sideChatOf', 'getSideSession', 'getChat',
  'getProject', 'chatsForProject', 'listTracks', 'getTrack', 'trackForChat', 'listWorkHandoffs', 'workHandoffsFrom', 'listChatsAndHandoffs', 'blockedWorkHandoffs', 'getWorkHandoff', 'workHandoffForSourceTurn',
  'workHandoffForTarget', 'loadRoster', 'listMcpServers', 'listSkills', 'loadSkillBundle', 'loadEvents', 'loadEvent', 'loadNewestThread', 'loadNewestStretch', 'loadBeforeStretch', 'loadThreadContinuation', 'loadChatUsage', 'loadUserImageRefs', 'loadTurnEndings', 'lastEventId', 'loadEventsBefore', 'loadEventsAfter', 'hasStartedUserBefore', 'turnSweepScope', 'loadThread', 'loadDocument', 'documentIds', 'scratchMentions',
  'listCanvasDesigns', 'listAllCanvasDesigns', 'loadCanvasDesign', 'listCanvasFolders', 'canvasFolderOfProject',
  'listUnresolvedOutboundSubmissions', 'getOutboundThreadDecision', 'getChatSummary', 'getSessions',
  'loadChatOverrides', 'loadChatWorktrees', 'usageRuns', 'searchMessages', 'findInChat', 'listRoutines', 'listRuns', 'getSubagentPolicy',
  'getProfile', 'getHouseSettings', 'getProjectSetup', 'setupDone', 'loadNoteAges', 'chatReopenedAt',
  'listTriggerEvents', 'getTriggerCursor', 'listUsageContinuations',
])

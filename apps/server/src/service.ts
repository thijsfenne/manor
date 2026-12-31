import type { IncomingMessage, ServerResponse } from 'node:http'
import { stat } from 'node:fs/promises'
import {
  type DeliveredViewport,
  type DriverName,
  type GoalClaim,
  type GoalReport,
  type LiveSessionEvent,
  AutoRulesSchema,
  DEFAULT_SUBAGENT_POLICY,
  DEFAULT_USER_PROFILE,
  DEFAULT_HOUSE_SETTINGS,
  HouseSettingsSchema,
  everyModelOff,
  daysToMs,
  type HouseSettings,
  SubagentPolicySchema,
  UserProfileSchema,
  SINGLE_CHAT_VOICE,
  subagentChoices,
  subagentConcurrentCap,
  type SubagentPolicy,
  type SystemInfo,
  type UserProfile,
  type BotConfig,
  type WorkflowSuggestion,
  type AttachedMcpServer,
  type Chat,
  type ClientMessage,
  type ThreadEvent,
  type McpServerConfig,
  type McpServerDraft,
  type ProviderUsage,
  type Routine,
  type SecretLoginAnswer,
  type ServerMessage,
  type SkillConfig,
  type UserInputAnswers,
  type UserInputQuestion,
  type PreferenceSource,
  type ProjectRepoIcon,
  MAIL_FILTER_WRITE_FILE,
} from '@manor/contracts'
import { BotModule } from './botModule.js'
import { BotNotesWriter, type BotNotesInput } from './botNotes.js'
import { interviewInstruction } from './botInterview.js'
import { ChatModule } from './chatModule.js'
import type { GuestMessage } from './deviceScope.js'
import { quickAskMark, type QuickAskRecord } from './quickAsk.js'
import type { ReplyPredictions } from './replyPredictions.js'
import type { LinkTitles } from './linkTitles.js'
import type { GenerateChatTitle } from './chatTitle.js'
import type { AdvanceChatSummary } from './chatSummary.js'
import { ConnectionModule } from './connectionModule.js'
import { createContextFile, readContextFiles, saveContextFile } from './contextFiles.js'
import type { ExternalFileOpener } from './externalFiles.js'
import type { ConnectCards } from './connectCards.js'
import type { ComposioMarketplace } from './composioMarketplace.js'
import { AppConnections, type AppConnectionPorts } from './appConnections.js'
import { readAboutYou, writeAboutYou, type AboutYou } from './aboutYou.js'
import type { ComposioKey } from './composioKey.js'
import type { DriverResolver, DriverSet } from './drivers/index.js'
import { memoryRoot, type MemoryTarget } from './memoryTarget.js'
import type { GenerateMemoryTrace } from './memoryTrace.js'
import type { WriteDailyLog } from './memoryWriter.js'
import type { UsageContinuation } from './usageContinuation.js'
import type { MemoryRowRanker } from './structuredMemory.js'
import type { RouteGroupTurn } from './groupTurnRouter.js'
import type { SelectAutoRuntime } from './drivers/typesafeRuntime.js'
import { createAutoRulesFile, type AutoRulesFile } from './autoRules.js'
import { HostModule } from './hostModule.js'
import type { EditNote } from './noteEdit.js'
import { Orchestrator, type OrchestratorOptions, type RevocableSkillMcp } from './orchestrator.js'
import { ReactionRefusal } from './reactions.js'
import type { OutboundDraftPort } from './outboundDrafts.js'
import { ProjectModule } from './projectModule.js'
import type { CheckOutcome } from './routineCheck.js'
import { RoutineModule } from './routineModule.js'
import { announceCanvasFolders, canvasDesignFor, canvasDesignsFor, canvasOverviewFor, changeCanvasPlaces, changedDesignId, createHandDesign, removeHandDesign, saveHandEdit, stepCanvasDesign, useCanvasTool, type CanvasAnnounce, type CanvasPictureOf, type CanvasToolContext, type CanvasToolName } from './canvasTool.js'
import type {
  RoutineToolContext,
  RoutineToolName,
  RoutineToolInput,
} from './routineTool.js'
import type { HouseholdChange, Store } from './store.js'
import type { RecoveryInputs } from './turnSweep.js'
import type { DiscoveredSkill } from './skills/discovery.js'
import type { SkillUsage } from './skills/usage.js'
import type { Vault } from './vault.js'
import { SearchModule } from './searchModule.js'
import type { MyMindClient } from './mymind.js'
import { MyMindModule } from './mymindModule.js'
import type { RemindersSource } from './reminders.js'
import type { OpenLoopsSync } from './openLoopsSync.js'
import { RemindersModule } from './remindersModule.js'
import { MailModule } from './mailModule.js'
import { MAIL_WATCH_ROUTINE_ID, MailWatch } from './mailWatch.js'
import { MailFilterWriter } from './mailFilterTool.js'
import type { MailBotRuntime } from './mailDraft.js'
import type { MailSource } from './mailSource.js'
import type { MailToolHost } from './mailTriage.js'
import type { OutboundSendPort } from './outboundSend.js'
import { TrackLander } from './trackLanding.js'
import { checksRefusal } from './trackMerge.js'
import { MergeTargetMoved, WorkModule } from './workModule.js'
import { ProjectThreads, type FileWriteInput } from './projectThreads.js'
import { PROJECT_THREAD_WRITER } from './projectFiles.js'
import type { GenerateWorkOutcome } from './workOutcome.js'
import { SessionModule } from './sessionModule.js'
import type { WriteCommitMessage } from './commitMessage.js'
import { Tracks } from './tracks.js'
import { DROP_TOOL_NAME, ORDER_TOOL_NAME, PLAN_TOOL_NAME, type WorkToolCall, type WorkToolContext, type WorkToolRoom } from './workTool.js'
import type { RelayTurnContext } from './botRelay.js'
import type { Subagents } from './subagents.js'
import type { SubagentToolCatalog } from './mcp/interactionServer.js'
import type { UserInputContext } from './interactionCapability.js'
import type { OpenQuestions } from './interactionBroker.js'
import { FileDeliveryError, readDeliverable, readEvidenceImage } from './fileDelivery.js'
import { usableTimeZone, usageReportFromRuns } from './usageReport.js'
import { newestEvents } from './chatTail.js'
import { replyLanguageNote, startsTurn } from './replyLanguage.js'
import type { RateSnapshot } from './usageRates.js'

export interface ManorServiceOptions {
  diagnostics?: import('./runtimeDiagnostics.js').RuntimeDiagnostics
  store: Store
  /**
   * The household as it stands right now. A function rather than a list because
   * personas are edited while the server runs: the orchestrator and the drivers
   * read this same cell, so a saved persona is live on the next turn.
   */
  bots: () => readonly BotConfig[]
  /** True while a phone limited to this bot is paired, so someone else writes in its DM too. */
  sharesDm?: (botId: string) => boolean
  /** Installs a reloaded roster into that cell. Called after every bot write. */
  setBots: (bots: readonly BotConfig[]) => void
  /** The MCP registry as it stands right now; same live-cell pattern as the roster. */
  mcpServers: () => readonly McpServerConfig[]
  /** Server-owned MCP capability attached per chat, outside the editable registry. */
  builtInMcp?: (
    chatId: string,
    bot: BotConfig,
    turnId: string,
    canApprove: boolean,
    /** The broker session the tools drive; the chat id except in a browser session. */
    browserSession: string,
    /** Whether the turn may ask the user to fill a saved login: attended and not a background wake. */
    canFillLogin: boolean,
  ) => AttachedMcpServer
  /** Live context for an explicit @browser target, through the existing desktop broker. */
  browserTargetContext?: (chatId: string, bot: BotConfig) => Promise<string>
  computerTargetReady?: (turnId: string) => void
  /** Tab titles and URLs for an ordinary browser session turn; never throws. */
  browserTabsNote?: (sessionId: string, bot: BotConfig) => Promise<string>
  /** The Ledger's latest limit readings, for a project thread's turn. */
  providerUsage?: () => readonly ProviderUsage[]
  /** See `OrchestratorOptions.usageLimitResetAt`: set where unattended work runs. */
  usageLimitResetAt?: OrchestratorOptions['usageLimitResetAt']
  /** Providers that cannot run work now, for a project thread's turn. */
  unavailableProviders?: () => readonly DriverName[]
  /** Wraps registry connectors in the server-owned pre-effect gate for this turn. */
  guardMcp?: (
    attached: readonly AttachedMcpServer[],
    context: { chatId: string; botId: string; turnId: string; cwd: string; canApprove: boolean; readOnly: boolean },
  ) => AttachedMcpServer[]
  /** Server-owned ask-user tool, scoped to the active turn. */
  interactionMcp?: (
    chatId: string,
    bot: BotConfig,
    turnId: string,
    allowAsk: boolean,
    permissions?: {
      /** The provider this turn runs on; a chat pin can set it apart from `bot.driver`. */
      driver: BotConfig['driver']
      allowDraft: boolean
      allowRelay: boolean
      allowSubagents: boolean
      allowDeliver: boolean
      /** A DM turn: `react`, which only the turn the user's own message started may use. */
      allowReact?: boolean
      /** A DM turn the user's own message started: only it may change the mail filter. */
      mayEditMailFilter?: boolean
      /** A turn with the user present; absent means off. */
      allowSecret?: boolean
      /** Where a secret command runs; absent where this turn has no shell. */
      commandCwd?: string
      /** The goal owner's turn in a goal Session; absent means off. */
      allowGoal?: boolean
      /** Argus's turn in a goal Session: `review_passed`; absent means off. */
      allowReview?: boolean
      allowProjectFiles?: boolean
      allowNotes?: boolean
      allowSessionAnswer?: boolean
      allowSessionForward?: boolean
      mayAnswer?: boolean
      mayForward?: boolean
      allowProjectReport?: boolean
      allowSessionStatus?: boolean
      /** A new bot's interview turn: `write_instructions`. */
      allowInstructions?: boolean
      /** A memory-off persona's attended turn: `offer_instructions_line`. */
      allowInstructionsOffer?: boolean
      canApprove: boolean
      relay?: RelayTurnContext
    },
  ) => AttachedMcpServer
  /** Manor's tools for a child's turn: `ask_user`, and subagent tools if it may delegate. */
  subagentMcp?: (chatId: string, bot: BotConfig, turnId: string, personaId: string, tools: { ask: boolean; delegate: boolean }) => AttachedMcpServer
  /** Server-owned routine writer, scoped to an ordinary turn in that persona's DM. */
  routineMcp?: (chatId: string, bot: BotConfig, turnId: string) => AttachedMcpServer
  /** Server-owned canvas tools, scoped to an attended turn in a Session or a direct message. */
  canvasMcp?: (chatId: string, bot: BotConfig, turnId: string) => AttachedMcpServer
  /** Draws a frame in an open web window for `view_frame`; without it the tool says no window is open. */
  canvasPicture?: CanvasPictureOf
  /** Server-owned Chat → Work handoff, scoped to one turn. */
  workMcp?: (chatId: string, bot: BotConfig, turnId: string, mayPropose?: boolean, fromSession?: boolean, room?: WorkToolRoom) => AttachedMcpServer
  /** Server-owned read-only mymind tools, scoped to the active turn. */
  artifactMcp?: (chatId: string, bot: BotConfig, turnId: string) => AttachedMcpServer
  /** See `OrchestratorOptions.openQuestions`. */
  openQuestions?: OpenQuestions
  /** Resolves one blocked ask-user MCP call after its answer is durable. */
  answerUserInput?: (
    chatId: string,
    requestId: string,
    answers: UserInputAnswers,
    fromPreference?: PreferenceSource,
  ) => Promise<boolean>
  /** Takes a secret card's one answer; no value declines. False when the card is gone. */
  answerSecretRequest?: (chatId: string, requestId: string, value?: string, login?: SecretLoginAnswer) => boolean
  outboundDrafts?: OutboundDraftPort
  /** Live ask-user waits, keyed by chat id: the questions a project thread may still take up. */
  awaitingInput?: () => Record<string, string[]>
  /** Installs a reloaded registry into that cell. Called after every registry write. */
  setMcpServers: (servers: readonly McpServerConfig[]) => void
  /** The imported skill registry as it stands right now. */
  skills?: () => readonly SkillConfig[]
  /** Server-owned reader scoped to the stored skill bundles attached to one turn. */
  skillMcp?: (
    skillIds: readonly string[],
    onSkillRead: (skillId: string) => void,
  ) => RevocableSkillMcp
  /** Installs a reloaded skill registry into that cell. */
  setSkills?: (skills: readonly SkillConfig[]) => void
  /** Host-local Manor telemetry. Null means this host has no readable sidecar. */
  skillUsage?: () => Promise<ReadonlyMap<string, SkillUsage> | null>
  /** Re-scans provider-owned skill folders. Injected so tests never read a real home. */
  discoverSkills?: () => Promise<DiscoveredSkill[]>
  /** Reads the memory folder's proposal ledger on demand. Null means this host has no checkout. */
  workflowSuggestions?: () => Promise<WorkflowSuggestion[] | null>
  /** Manor-owned local cache for complete skill bundles. */
  skillCacheDir?: string
  /** Best-effort host telemetry after a provider turn with selected skills starts. */
  onSkillsUsed?: (skillIds: readonly string[], driver: BotConfig['driver']) => void
  /**
   * Starts a server once and reports its tools, so a registry row can never describe
   * something that does not run here. Injected rather than imported so tests do not
   * spawn processes.
   */
  probeMcpServer?: (draft: McpServerDraft) => Promise<{
    tools: string[]
    readOnlyTools: string[]
    schemaChars: number
    verifiedBy?: string
  }>
  /** Host-specific capability state; injected in tests so no real process env leaks in. */
  hostEnv?: NodeJS.ProcessEnv
  resolveDriver: DriverResolver
  /** Provider processes personas keep past a turn while background work runs. */
  liveSessions?: DriverSet['liveSessions']
  ensureScratchDir: (chatId: string) => Promise<string>
  /** Goes to every connected client. Chats run whether or not anyone is looking. */
  broadcast: (message: ServerMessage) => void
  /** Announces one whole exchange after every directly addressed persona is done. */
  onChatFinished?: (chatId: string, startedAt: number, notice?: { alert?: boolean }) => void | Promise<void>
  /** Names a default chat once its first user message has made the subject clear. */
  generateTitle?: GenerateChatTitle
  replyPredictions?: ReplyPredictions
  /** Page titles for the web links a client shows; absent, every link keeps its short address. */
  linkTitles?: LinkTitles
  /** Title generation is auxiliary and reports errors here instead of breaking chat. */
  onTitleError?: (error: unknown) => void
  /** Manor-owned summary advance, scheduled after settled turns. */
  advanceChatSummary?: AdvanceChatSummary
  /** Disposable low-effort report written back when linked Work is manually settled. */
  generateWorkOutcome?: GenerateWorkOutcome
  /** Writes a Commit's message from its diff when the user leaves the field empty. */
  writeCommitMessage?: WriteCommitMessage
  /** Cheap post-turn interpretation of the mechanically observed memory reads. */
  generateMemoryTrace?: GenerateMemoryTrace
  writeDailyLog?: WriteDailyLog
  /** Invisible responder selection for un-mentioned group messages only. */
  routeGroupTurn?: RouteGroupTurn
  selectAutoRuntime?: SelectAutoRuntime
  /** The home room's folders, told to clients; the store answers for the room itself. */
  homeFolders?: readonly string[]
  /** The Auto mode rule file; defaults to the real one, tests point it at a temp copy. */
  autoRules?: AutoRulesFile
  /** Absolute host paths that define the memory folder and the vault. */
  memoryRoots?: readonly string[]
  /** Local `<memory dir>/memory/structured`, absent on a host without the checkout. */
  structuredMemoryRoot?: string
  rankStructuredMemory?: MemoryRowRanker
  /** Delegated turns one user message may cost; the orchestrator default when unset. */
  delegationCap?: number
  /** Wakes per chat since the user last spoke; the orchestrator default when unset. */
  wakeCap?: number
  relayCap?: number
  relayDepth?: number
  /** Which branch of the user's daily-log rule the personas are told to follow. */
  memoryTarget?: MemoryTarget
  /** Every whole thread a snapshot was built from; see `ChatMedia.noteThread`. */
  noteThread?: (chatId: string, events: readonly ThreadEvent[]) => void
  /** Lightweight user-image index for partial newest-first snapshots. */
  noteUserImageRefs?: (chatId: string, refs: readonly { eventId: string; count: number }[]) => void
  /**
   * Root for per-chat git worktrees. Absent means isolation is unavailable, which
   * tests that do not care about checkout can skip.
   */
  worktreesRoot?: string
  /** The browser this host can open for a user-clicked website link. */
  externalBrowser?: 'dia'
  externalFiles?: ExternalFileOpener
  /** Connect cards: Open in browser and Retry land here. */
  connectCards?: Pick<ConnectCards, 'open' | 'settleLogin'>
  /** The Connectors page's Composio catalogue, connects and disconnects. */
  composioMarketplace?: Pick<ComposioMarketplace, 'handle'>
  /** How the apps Manor connects itself are signed in to; absent where none can be. */
  appPorts?: AppConnectionPorts
  /** The Composio key the Connectors page saves and removes. Only a client socket reaches it. */
  composioKey?: Pick<ComposioKey, 'handle'>
  /** Opens that link on this host. Absent on the VPS and every non-Mac runtime. */
  openExternalUrl?: (url: string) => Promise<void>
  /** Tears down ephemeral browser sessions when their durable chat disappears. */
  onChatsDeleted?: (chatIds: readonly string[]) => void
  /**
   * The user's Obsidian vault, when this machine has one. Absent is the ordinary state
   * anywhere else, and the client answers it by hiding the Knowledge tab rather than
   * showing one that cannot work.
   */
  vault?: Vault
  /** Where Knowledge deletes go, `trash/knowledge` in the data folder. */
  vaultTrash?: string
  /** The signed link of one vault picture, so the Knowledge listing can carry them. */
  imageSrc?: (path: string) => string
  /** The signed link of one project's repo icon, for the icon picker's offer. */
  repoIconSrc?: (projectId: string, icon: ProjectRepoIcon) => string
  /** The one-shot helper job behind a note's AI comments and composer. */
  editNote?: EditNote
  /** Read-only mymind library. Absent means no Artifacts row on this host. */
  mymind?: MyMindClient
  /** Safe configuration error for the managed connector row, never a credential value. */
  mymindProblem?: string
  /** Apple Reminders on this Mac. Absent anywhere else, and the door is hidden there. */
  reminders?: RemindersSource
  /** The memory folder's open-loops ledger and its Reminders list kept in step, where both are local. */
  openLoops?: OpenLoopsSync
  /** The Mail door's mailbox. Absent means no mailbox is configured and the door stays hidden. */
  mailSource?: MailSource
  /** The Mail door's disposable cache file; in memory when absent. */
  mailCacheFile?: string
  /** The port the Mail door's Send goes through; absent refuses every send. */
  mailSend?: OutboundSendPort
  /** Serves the mail triage run's one tool; absent leaves the run unavailable. */
  mailToolHost?: MailToolHost
  /** The user's calendar as text for a reply draft; absent drafts without one. */
  mailCalendar?: MailBotRuntime['calendar']
  /** What Settings shows about this Mac, and the log files `reveal_log` may open. */
  systemInfo?: () => Promise<SystemInfo>
  /** Model list prices for the Usage view. Absent, only provider-reported cost is counted. */
  usageRates?: () => Promise<RateSnapshot>
}

const BLOCKED_RECHECK_MS = 2_000

/**
 * The protocol, minus the socket. Every client message is handled here, which is
 * what makes create/delete and turn-taking testable without standing up a server;
 * `main.ts` only does transport.
 */
export class ManorService {
  private readonly orchestrator: Orchestrator
  /** Read at boot and replaced on save; every delegate call checks against it. */
  private subagentPolicy: SubagentPolicy = DEFAULT_SUBAGENT_POLICY
  /** Read at boot and replaced on save, like the policy. */
  private userProfile: UserProfile = DEFAULT_USER_PROFILE
  /** Turn id to the line its memory-off persona offered for its instructions; taken by the turn's result. */
  private readonly instructionsOffers = new Map<string, string>()
  /** Read at boot and replaced on save; the lifecycle sweeps read it on every pass. */
  private settings: HouseSettings = DEFAULT_HOUSE_SETTINGS
  private readonly apps: AppConnections | undefined
  private readonly routineModule: RoutineModule
  private readonly myMindModule: MyMindModule
  private readonly remindersModule: RemindersModule
  private readonly mailModule: MailModule
  private readonly mailWatch: MailWatch | undefined
  private readonly connectionModule: ConnectionModule
  private readonly projectModule: ProjectModule
  private readonly botModule: BotModule
  private readonly hostModule: HostModule
  private readonly searchModule: SearchModule
  private readonly chatModule: ChatModule
  private readonly workModule: WorkModule
  private readonly sessionModule: SessionModule
  /** The project thread: its files, its sessions' questions and the briefs it turns into sessions. */
  readonly projectThreads: ProjectThreads
  /** Resumed Sessions that wait for what Stop ended to leave their queue. */
  private readonly continuing = new Set<string>()
  readonly tracks: Tracks
  /** `update_notes`: a bot's own notes, one line at a time. */
  readonly botNotes: BotNotesWriter
  /** `update_mail_filter`: the mail filter's description, for the bot that reports new mail. */
  readonly mailFilter: MailFilterWriter
  /** Undo requests in flight by write id, so a second click cannot apply the same reverse twice. */
  private readonly undoingWrites = new Set<string>()
  private blockedRecheckedAt = 0

  /**
   * Reads Git again for blocked Sessions, at most once per `BLOCKED_RECHECK_MS`: a quick
   * run through several chats must not queue a Git process behind each open.
   */
  private recheckBlockedSoon(): void {
    const now = Date.now()
    if (now - this.blockedRecheckedAt < BLOCKED_RECHECK_MS) return
    this.blockedRecheckedAt = now
    void this.workModule.recheckBlocked().catch(() => undefined)
  }

  stopActiveTurns(): number {
    return this.orchestrator.stopActiveTurns()
  }

  /** How many chats have work running now; keep awake and the desktop's quit question read it. */
  activeWork(): number {
    return this.orchestrator.activeWork()
  }

  /**
   * True while this chat has a turn in flight, or a subagent it started still runs: a
   * child works in its parent's folder and may outlive the turn that delegated it.
   */
  turnRunning(chatId: string): boolean {
    return this.orchestrator.activeTurn(chatId) !== undefined || this.orchestrator.subagents.runsUnder(chatId)
  }

  /** The desktop host's (re)connect answer: running Browser-session turns, whether or not their chat is open. */
  async browserSessionTurns(): Promise<ServerMessage> {
    const running = this.orchestrator.activeChatIds().flatMap((chatId) => {
      const turnId = this.orchestrator.activeTurn(chatId)?.turnId
      return turnId === undefined ? [] : [{ chatId, turnId }]
    })
    const kinds = await Promise.all(running.map(async (turn) => (await this.options.store.getChat(turn.chatId))?.kind))
    return { type: 'browser_session_turns', turnIds: running.flatMap((turn, index) => kinds[index] === 'browser' ? [turn.turnId] : []) }
  }

  constructor(private readonly options: ManorServiceOptions) {
    this.orchestrator = new Orchestrator({
      // The placeholder profile of an install nobody has named yet is not a name.
      userName: () => this.knownUserName(),
      ...(options.diagnostics === undefined ? {} : { diagnostics: options.diagnostics }),
      ...(options.openQuestions === undefined ? {} : { openQuestions: options.openQuestions }),
      bots: options.bots,
      mcpServers: options.mcpServers,
      ...(options.builtInMcp === undefined ? {} : { builtInMcp: options.builtInMcp }),
      ...(options.browserTargetContext === undefined ? {} : { browserTargetContext: options.browserTargetContext }),
      ...(options.computerTargetReady === undefined ? {} : { computerTargetReady: options.computerTargetReady }),
      ...(options.browserTabsNote === undefined ? {} : { browserTabsNote: options.browserTabsNote }),
      ...(options.providerUsage === undefined ? {} : { providerUsage: options.providerUsage }),
      ...(options.usageLimitResetAt === undefined ? {} : { usageLimitResetAt: options.usageLimitResetAt }),
      ...(options.unavailableProviders === undefined ? {} : { unavailableProviders: options.unavailableProviders }),
      ...(options.guardMcp === undefined ? {} : { guardMcp: options.guardMcp }),
      ...(options.interactionMcp === undefined ? {} : { interactionMcp: options.interactionMcp }),
      interviewKickoff: (botId, messageId) => this.botModule.interviews.isKickoff(botId, messageId),
      takeNotesWrites: (turnId) => this.botNotes.takeTurnWrites(turnId),
      takeInstructionsOffer: (turnId) => {
        const line = this.instructionsOffers.get(turnId)
        this.instructionsOffers.delete(turnId)
        return line
      },
      subagentPolicy: () => this.subagentPolicy,
      ...(options.autoRules === undefined ? {} : { modelRules: () => options.autoRules!.read() }),
      offModels: () => this.settings.disabledModels,
      ...(options.subagentMcp === undefined ? {} : { subagentMcp: options.subagentMcp }),
      ...(options.routineMcp === undefined ? {} : { routineMcp: options.routineMcp }),
      ...(options.canvasMcp === undefined ? {} : { canvasMcp: options.canvasMcp }),
      ...(options.workMcp === undefined ? {} : { workMcp: options.workMcp }),
      ...(options.artifactMcp === undefined ? {} : { artifactMcp: options.artifactMcp }),
      skills: () => options.skills?.() ?? [],
      ...(options.skillMcp === undefined ? {} : { skillMcp: options.skillMcp }),
      ...(options.skillCacheDir === undefined ? {} : { skillCacheDir: options.skillCacheDir }),
      ...(options.onSkillsUsed === undefined ? {} : { onSkillsUsed: options.onSkillsUsed }),
      store: options.store,
      resolveDriver: options.resolveDriver,
      ...(options.liveSessions === undefined ? {} : { liveSessions: options.liveSessions }),
      ensureScratchDir: options.ensureScratchDir,
      emit: options.broadcast,
      broadcastDirectory: () => this.projectModule.broadcast(),
      onUserMessageStored: (chatId, text) => {
        this.chatModule.onUserMessageStored(chatId, text)
        void this.tracks.userWrote(chatId).catch((error: unknown) => console.warn('[manor] a Track missed a message', error))
      },
      onExchangeFinished: async (chatId) => {
        await this.workModule.reconcileCompletion(chatId)
        // Any exchange may have moved main under another Session's blocked card.
        void this.workModule.recheckBlocked().catch(() => undefined)
      },
      // A commit or merge-trouble turn that ended counts only once its dispatch settled.
      onStoredMessageSettled: (chatId) => this.workModule.reconcileCompletion(chatId),
      ...(options.advanceChatSummary === undefined
        ? {}
        : { advanceChatSummary: (chatId: string) => this.chatModule.startSummary(chatId) }),
      ...(options.generateMemoryTrace === undefined ? {} : { generateMemoryTrace: options.generateMemoryTrace }),
      ...(options.writeDailyLog === undefined ? {} : { writeDailyLog: options.writeDailyLog }),
      ...(options.routeGroupTurn === undefined ? {} : { routeGroupTurn: options.routeGroupTurn }),
      ...(options.selectAutoRuntime === undefined ? {} : { selectAutoRuntime: options.selectAutoRuntime }),
      ...(options.memoryRoots === undefined ? {} : { memoryRoots: options.memoryRoots }),
      ...(options.structuredMemoryRoot === undefined ? {} : { structuredMemoryRoot: options.structuredMemoryRoot }),
      ...(options.rankStructuredMemory === undefined ? {} : { rankStructuredMemory: options.rankStructuredMemory }),
      ...(options.delegationCap === undefined ? {} : { delegationCap: options.delegationCap }),
      ...(options.wakeCap === undefined ? {} : { wakeCap: options.wakeCap }),
      ...(options.relayCap === undefined ? {} : { relayCap: options.relayCap }),
      ...(options.relayDepth === undefined ? {} : { relayDepth: options.relayDepth }),
      ...(options.memoryTarget === undefined ? {} : { memoryTarget: options.memoryTarget }),
      onChatIdle: (chatId) => {
        void this.workModule.resettleWhenQuiet(chatId).catch((error: unknown) => console.warn('[manor] could not settle a quiet Session again', error))
        // A finished Session merges into its Track once nothing runs there any more.
        void this.tracks.tick()
      },
      onGoalReached: (handoffId) => {
        void this.projectThreads.goalReached(handoffId).catch((error: unknown) => console.warn('[manor] project thread could not take the learnings', error))
      },
      projectThreadTurns: {
        started: (turnId) => this.projectThreads.turnStarted(turnId),
        ended: (turn) => this.projectThreads.turnEnded(turn),
        queued: (threadChatId, questions) => this.projectThreads.takeQueued(threadChatId, { questions, alongside: true }),
      },
    })
    this.chatModule = new ChatModule({
      store: options.store,
      bots: options.bots,
      orchestrator: this.orchestrator,
      broadcast: options.broadcast,
      broadcastDirectory: () => this.projectModule.broadcast(),
      ownerSender: (botId) => {
        if (options.sharesDm?.(botId) !== true) return undefined
        // A first name is all a bubble has room for.
        const name = this.knownUserName()?.trim().split(/\s+/)[0]
        return name === undefined || name === '' ? undefined : { name }
      },
      ...(options.answerUserInput === undefined ? {} : { answerUserInput: options.answerUserInput }),
      ...(options.answerSecretRequest === undefined ? {} : { answerSecretRequest: options.answerSecretRequest }),
      ...(options.outboundDrafts === undefined ? {} : { outboundDrafts: options.outboundDrafts }),
      ...(options.onChatFinished === undefined ? {} : { onChatFinished: options.onChatFinished }),
      ...(options.generateTitle === undefined ? {} : { generateTitle: options.generateTitle }),
      ...(options.onTitleError === undefined ? {} : { onTitleError: options.onTitleError }),
      ...(options.advanceChatSummary === undefined ? {} : { advanceChatSummary: options.advanceChatSummary }),
      ...(options.memoryTarget === undefined ? {} : { memoryTarget: options.memoryTarget }),
      ...(options.noteThread === undefined ? {} : { noteThread: options.noteThread }),
      ...(options.noteUserImageRefs === undefined ? {} : { noteUserImageRefs: options.noteUserImageRefs }),
    })
    this.workModule = new WorkModule({
      store: options.store,
      bots: options.bots,
      orchestrator: this.orchestrator,
      broadcast: options.broadcast,
      prepareCheckout: (chatId, checkout, accept) => this.projectModule.prepareWorkCheckout(chatId, checkout, accept),
      releaseWorktrees: (chatId) => this.projectModule.releaseMergedWorktrees(chatId),
      broadcastDirectory: () => this.projectModule.broadcast(),
      offModels: () => this.settings.disabledModels,
      awaitingInput: () => options.awaitingInput?.() ?? {},
      ...(options.writeCommitMessage === undefined ? {} : { writeCommitMessage: options.writeCommitMessage }),
      ...(options.generateWorkOutcome === undefined ? {} : { generateOutcome: options.generateWorkOutcome }),
      projectThreads: {
        forwardBrief: (handoff, accept, task) => this.projectThreads.forwardBrief(handoff, accept, task),
        proposed: (handoff) => this.projectThreads.proposed(handoff),
        noteProposal: (handoff) => this.projectThreads.noteProposal(handoff),
        completeSessionStatus: (chatId) => this.projectThreads.completeSessionStatus(chatId),
        assertSessionStatusWritable: (chatId) => this.projectThreads.assertSessionStatusWritable(chatId),
        followUpTarget: (projectId, reference) => this.projectThreads.followUpTarget(projectId, reference),
        sendFollowUp: (handoff, text, attachments) => this.projectThreads.sendFollowUp(handoff, text, attachments),
      },
    })
    this.projectThreads = new ProjectThreads({
      store: options.store,
      offModels: () => this.settings.disabledModels,
      structuredRoot: options.structuredMemoryRoot,
      botName: (botId) => botId === SINGLE_CHAT_VOICE.id
        ? PROJECT_THREAD_WRITER
        : options.bots().find((bot) => bot.id === botId)?.name ?? botId,
      emit: options.broadcast,
      broadcastDirectory: () => this.projectModule.broadcast(),
      wake: (chatId, origin, compose) => {
        void this.orchestrator.wakeProjectThread(chatId, origin, compose).catch(async (error: unknown) => {
          const event = await options.store.appendEvent(chatId, {
            type: 'system_note', kind: 'error',
            text: `The project thread could not take this up: ${error instanceof Error ? error.message : String(error)}`,
          }).catch(() => undefined)
          if (event !== undefined) options.broadcast({ type: 'event', chatId, event })
        })
      },
      answerQuestion: (chatId, requestId, answers, fromPreference) => options.answerUserInput?.(chatId, requestId, answers, fromPreference) ?? Promise.resolve(false),
      awaitingInput: () => options.awaitingInput?.() ?? {},
      isActiveTurn: (chatId, botId, turnId) => this.orchestrator.isActiveTurn(chatId, botId, turnId),
      acceptHandoff: (handoffId, accept) => this.workModule.accept(handoffId, accept),
      acceptInSession: async (sessionChatId, message) => {
        const startedAt = Date.now()
        let reopened = false
        // What the user does in a settled Session: Unsettle, then their message. Read while the
        // chat holds the message, so a quiet re-settle cannot stamp it in between.
        const { finished } = await this.orchestrator.forwardUserMessage(sessionChatId, message, async () => {
          if ((await options.store.getChat(sessionChatId))?.settledAt == null) return
          await this.workModule.setSettled(sessionChatId, false)
          reopened = true
        })
        // The done notice a message typed there gets, once its errand ends.
        void finished.then(() => this.chatModule.announceFinished(sessionChatId, startedAt), () => undefined)
        return reopened
      },
    })
    this.tracks = new Tracks({
      store: options.store,
      bots: options.bots,
      offModels: () => this.settings.disabledModels,
      ...(options.providerUsage === undefined ? {} : { usage: options.providerUsage }),
      isActiveTurn: (chatId, botId, turnId) => this.orchestrator.isActiveTurn(chatId, botId, turnId),
      startSession: (start) => this.workModule.startApproved(start),
      stopChat: (chatId) => this.orchestrator.stopChat(chatId, 'Stopped with its Track.'),
      closeSession: (chatId) => this.workModule.setSettled(chatId, true),
      // One an earlier Stop still holds is not done: the next Resume has to let it go on.
      isIdle: (chatId) => this.orchestrator.isIdle(chatId) && !this.orchestrator.isHalted(chatId),
      continueSession: async (chatId, threadId) => {
        // Not held any more and at work: the user picked it up themselves.
        if (!this.orchestrator.isHalted(chatId) && !this.orchestrator.isIdle(chatId)) return
        void this.continueStopped(chatId, threadId).catch((error: unknown) => console.warn('[manor] a resumed Session failed', error))
      },
      startKickoff: (chatId) => this.workModule.startKickoff(chatId),
      openBranch: (chatId) => this.projectModule.openTrackBranch(chatId),
      mergeResult: (handoffId, branch, version) => this.workModule.confirmGoal(handoffId, branch, version),
      landing: new TrackLander({
        store: options.store,
        queue: (id, folders, run) => this.workModule.queueThreadStep(id, folders, run),
        repair: (chatId, compose) => this.orchestrator.wakeProjectThread(chatId, { source: 'project_thread', reason: 'result' }, async () => {
          const instruction = await compose()
          return instruction === undefined ? undefined : { instruction, delivered: [] }
        }),
        dirtyOwners: (source, files) => this.workModule.dirtyOwners(source, files),
        changed: () => this.projectModule.broadcast(),
        now: Date.now,
      }),
      wake: (chatId, compose) => {
        void this.orchestrator.wakeProjectThread(chatId, { source: 'project_thread', reason: 'result' }, compose)
          .catch((error: unknown) => console.warn('[manor] a Track could not take up its news', error))
      },
      emit: options.broadcast,
      broadcastDirectory: () => this.projectModule.broadcast(),
    })
    this.botNotes = new BotNotesWriter({
      store: options.store,
      memoryTarget: options.memoryTarget,
      bots: options.bots,
      emit: options.broadcast,
      isActiveTurn: (chatId, botId, turnId) => this.orchestrator.isActiveTurn(chatId, botId, turnId),
    })
    this.mailFilter = new MailFilterWriter({
      store: options.store,
      settings: () => this.settings,
      saved: (settings) => {
        this.settings = settings
        this.options.broadcast(this.houseSettings())
      },
      bots: options.bots,
      emit: options.broadcast,
      isActiveTurn: (chatId, botId, turnId) => this.orchestrator.isActiveTurn(chatId, botId, turnId),
    })
    this.sessionModule = new SessionModule({
      store: options.store,
      orchestrator: this.orchestrator,
      broadcast: options.broadcast,
      ...(options.writeCommitMessage === undefined ? {} : { writeCommitMessage: options.writeCommitMessage }),
      ...(options.externalFiles === undefined ? {} : { externalFiles: options.externalFiles }),
      onCommitted: () => void this.workModule.recheckBlocked().catch(() => undefined),
    })
    this.projectModule = new ProjectModule({
      offModels: () => this.settings.disabledModels,
      ...(options.externalFiles === undefined ? {} : { externalFiles: options.externalFiles }),
      ...(options.structuredMemoryRoot === undefined ? {} : { structuredMemoryRoot: options.structuredMemoryRoot }),
      store: options.store,
      bots: options.bots,
      orchestrator: this.orchestrator,
      ...(options.worktreesRoot === undefined ? {} : { worktreesRoot: options.worktreesRoot }),
      broadcast: (message) => {
        options.broadcast(message)
        // Whatever moved a Session moved the directory, so this is where a Track looks again.
        if (message.type === 'directory') void this.tracks.tick()
      },
      isStartingHandoff: (handoffId) => this.workModule.isStarting(handoffId),
      ...(options.repoIconSrc === undefined ? {} : { repoIconSrc: options.repoIconSrc }),
      // Creating a project in the sidebar is what gives it a thread and its setup.
      setupProject: async (projectId, threadRuntime) => {
        await this.projectThreads.create(projectId, { seed: false, broadcast: false, ...(threadRuntime === undefined ? {} : { runtime: threadRuntime }) })
      },
      welcomeProject: (projectId) => { void this.projectThreads.welcome(projectId) },
      removeProjectThread: (projectId) => this.projectThreads.remove(projectId),
      sendOpeningMessage: (chatId, opening) => this.chatModule.sendOpeningMessage(chatId, opening),
      reloadRoster: () => this.reloadRoster(),
      broadcastRoutines: () => this.broadcastRoutines(),
      ...(options.onChatsDeleted === undefined ? {} : { onChatsDeleted: options.onChatsDeleted }),
    })
    this.routineModule = new RoutineModule({
      store: options.store,
      bots: options.bots,
      orchestrator: this.orchestrator,
      knownChats: () => this.projectModule.knownChatSnapshot(),
      broadcast: options.broadcast,
      broadcastDirectory: () => this.projectModule.broadcast(),
      replaceDirectory: () => this.projectModule.replaceDocument(),
      announceFinished: (chatId, startedAt, alert) => this.chatModule.announceFinished(chatId, startedAt, alert),
      ensureScratchDir: options.ensureScratchDir,
      ...(options.onChatsDeleted === undefined ? {} : { onChatsDeleted: options.onChatsDeleted }),
    })
    this.myMindModule = new MyMindModule({
      ...(options.mymind === undefined ? {} : { client: options.mymind }),
      ...(options.mymindProblem === undefined ? {} : { problem: options.mymindProblem }),
      ...(options.hostEnv === undefined ? {} : { hostEnv: options.hostEnv }),
      broadcast: options.broadcast,
    })
    this.remindersModule = new RemindersModule({
      ...(options.reminders === undefined ? {} : { source: options.reminders }),
      ...(options.openLoops === undefined ? {} : { openLoops: options.openLoops }),
      broadcast: options.broadcast,
    })
    this.mailModule = new MailModule({
      ...(options.mailSource === undefined ? {} : { source: options.mailSource }),
      cacheFile: options.mailCacheFile ?? ':memory:',
      projectIds: async () => (await options.store.listProjects()).map((project) => project.id),
      broadcast: options.broadcast,
      runtime: {
        bots: options.bots,
        resolveDriver: options.resolveDriver,
        ensureScratchDir: options.ensureScratchDir,
        ...(options.mailCalendar === undefined ? {} : { calendar: options.mailCalendar }),
        ...(options.memoryTarget === undefined ? {} : { memoryTarget: options.memoryTarget }),
        draftModel: () => ({ model: this.settings.mailDraftModel, effort: this.settings.mailDraftEffort, disabledModels: this.settings.disabledModels }),
      },
      ...(options.mailSend === undefined ? {} : { send: options.mailSend }),
      ...(options.mailToolHost === undefined ? {} : { toolHost: options.mailToolHost }),
      important: () => (this.settings.mailWatch.on ? this.settings.mailWatch.description : ''),
      screen: () => this.mailWatch?.screenForTriage() ?? Promise.resolve(),
    })
    // Handed the mail door's labels, triage and drafts, never its Send or Archive.
    this.mailWatch = options.mailSource === undefined ? undefined : new MailWatch({
      store: options.store,
      source: options.mailSource,
      mail: this.mailModule,
      settings: () => this.settings.mailWatch,
      report: (botId, text) => this.reportMail(botId, text),
    })
    this.hostModule = new HostModule({
      reminders: options.reminders !== undefined,
      auto: options.selectAutoRuntime !== undefined,
      ...(options.homeFolders === undefined ? {} : { homeFolders: options.homeFolders }),
      ...(options.externalFiles === undefined ? {} : { externalFiles: options.externalFiles }),
      ...(options.externalBrowser === undefined ? {} : { externalBrowser: options.externalBrowser }),
      ...(options.openExternalUrl === undefined ? {} : { openExternalUrl: options.openExternalUrl }),
      ...(options.vault === undefined ? {} : { vault: options.vault }),
      ...(options.vaultTrash === undefined ? {} : { vaultTrash: options.vaultTrash }),
      ...(options.imageSrc === undefined ? {} : { imageSrc: options.imageSrc }),
      ...(options.editNote === undefined ? {} : { editNote: options.editNote }),
      noteAi: () => ({ model: this.settings.noteAiModel, effort: this.settings.noteAiEffort }),
      broadcast: options.broadcast,
    })
    this.searchModule = new SearchModule({
      store: options.store,
      ...(options.vault === undefined ? {} : { vault: options.vault }),
    })
    this.botModule = new BotModule({
      store: options.store,
      bots: options.bots,
      setBots: options.setBots,
      ...(options.skills === undefined ? {} : { skills: options.skills }),
      broadcast: options.broadcast,
      discardRoutineWork: (botId) => this.routineModule.discardBotWork(botId),
      broadcastRoutines: () => this.routineModule.broadcast(),
      broadcastDirectory: () => this.projectModule.broadcast(),
      startInterview: (bot) => this.startInterview(bot),
      onRoster: (bots) => this.keepRailPins(bots),
      ...(options.onChatsDeleted === undefined ? {} : { onChatsDeleted: options.onChatsDeleted }),
    })
    this.connectionModule = new ConnectionModule({
      store: options.store,
      bots: options.bots,
      mcpServers: options.mcpServers,
      setMcpServers: options.setMcpServers,
      ...(options.skills === undefined ? {} : { skills: options.skills }),
      ...(options.setSkills === undefined ? {} : { setSkills: options.setSkills }),
      onLogin: (serverId, result) => void options.connectCards?.settleLogin(serverId, result),
      ...(options.probeMcpServer === undefined ? {} : { probeMcpServer: options.probeMcpServer }),
      ...(options.hostEnv === undefined ? {} : { hostEnv: options.hostEnv }),
      ...(options.skillUsage === undefined ? {} : { skillUsage: options.skillUsage }),
      ...(options.discoverSkills === undefined ? {} : { discoverSkills: options.discoverSkills }),
      ...(options.workflowSuggestions === undefined ? {} : { workflowSuggestions: options.workflowSuggestions }),
      broadcast: (message) => {
        options.broadcast(message)
        // A server added, removed or tested in the settings is a connected app less or more.
        if (message.type === 'mcp_servers' && this.apps !== undefined) options.broadcast(this.apps.document())
      },
      reloadRoster: () => this.reloadRoster(),
    })
    this.apps = options.appPorts === undefined ? undefined : new AppConnections({
      ports: options.appPorts,
      servers: options.mcpServers,
      bots: options.bots,
      register: (draft, probed) => this.connectionModule.register(draft, probed),
      saveBot: async (bot) => {
        await options.store.saveBot(bot)
        await this.reloadRoster()
      },
      broadcast: options.broadcast,
    })
  }

  /** The sidebar: sent on connect and re-sent after every create or delete. */
  async directory(): Promise<ServerMessage> {
    return this.projectModule.document()
  }

  /** Broadcasts current rows, adding them to the cleanup snapshot without pruning it. */
  async broadcastDirectory(): Promise<void> {
    await this.projectModule.broadcast()
  }

  async recoverWaitingMessages(browserReady?: Promise<void>, bootInputs?: RecoveryInputs): Promise<void> {
    await this.orchestrator.recoverWaitingMessages(browserReady, bootInputs)
  }

  /**
   * Permanently removes project chats whose restore window, set in Settings, has
   * elapsed. The store performs the age check in the delete itself so a concurrent
   * restore wins; only ids the store actually removed reach runtime and host cleanup.
   */
  async purgeExpiredArchivedChats(now = Date.now()): Promise<string[]> {
    return this.projectModule.purgeExpiredArchivedChats(now, daysToMs(this.settings.archiveRetentionDays))
  }

  /** Hourly clean-orphan sweep, next to `sweepScratch`. */
  async sweepChatWorktrees(
    chats: readonly Pick<Chat, 'id' | 'projectId' | 'settledAt' | 'archivedAt'>[],
  ): Promise<{ directoriesRemoved: number; buildFoldersRemoved: number; worktreesReleased: number }> {
    return this.projectModule.sweepChatWorktrees(chats)
  }

  /** Hourly, after the worktrees: work folders of Sessions settled longer than `quietMs` ago. */
  async sweepSettledScratch(chats: readonly Pick<Chat, 'id'>[], scratchRoot: string, quietMs: number): Promise<{ foldersCleaned: number; bytesRemoved: number }> {
    return this.projectModule.sweepSettledScratch(chats, scratchRoot, quietMs)
  }

  /** Scratch resources the hourly lifecycle sweep must leave alone. */
  activeScratchThreadIds(): string[] {
    return [...this.chatModule.activeScratchThreadIds(), ...this.hostModule.activeScratchThreadIds(), ...(this.options.replyPredictions?.active ?? [])]
  }

  recordUserInputRequest(
    chatId: string,
    botId: string,
    turnId: string,
    requestId: string,
    questions: UserInputQuestion[],
  ): Promise<boolean> {
    return this.orchestrator.recordUserInputRequest(chatId, botId, turnId, requestId, questions).then((recorded) => {
      // A session the project thread started asks there instead (2026-10-10).
      if (recorded) void this.projectThreads.forwardQuestion(chatId, botId, requestId, questions).catch(() => undefined)
      return recorded
    })
  }

  recordUserInputResponse(
    chatId: string,
    botId: string,
    turnId: string,
    requestId: string,
    answers: UserInputAnswers,
    fromPreference?: PreferenceSource,
  ): Promise<boolean> {
    return this.orchestrator.recordUserInputResponse(chatId, botId, turnId, requestId, answers, fromPreference).then((recorded) => {
      if (recorded) void this.projectThreads.recordAnswer(chatId, requestId, answers, fromPreference).catch(() => undefined)
      return recorded
    })
  }

  /** Turn-scoped interaction tool entry; identity and origin come from its capability. */
  messageBot(context: UserInputContext, to: string, text: string, post = false): Promise<string> {
    return this.orchestrator.messageBot(context, to, text, post)
  }

  recordConnectRequest(...args: Parameters<Orchestrator['recordConnectRequest']>): Promise<boolean> {
    return this.orchestrator.recordConnectRequest(...args)
  }

  recordConnectStatus(...args: Parameters<Orchestrator['recordConnectStatus']>): Promise<void> {
    return this.orchestrator.recordConnectStatus(...args)
  }

  /**
   * One memory line from a running turn, the internal endpoint's `write`: a project thread
   * writes a file of its project (`update_project_file`), any other turn its own notes (`update_notes`).
   */
  async writeMemory(context: UserInputContext, input: Omit<FileWriteInput, 'file'> & { file?: string }): Promise<string> {
    if (await this.projectThreads.threadProject(context.chatId) !== undefined) {
      if (input.file === undefined) throw new Error('update_project_file needs `file`: preferences.md, notes.md or a card.')
      return this.projectThreads.writeFile(context, { ...input, file: input.file })
    }
    if (input.action === 'create') throw new Error('Your notes take add, replace or remove.')
    const notes: BotNotesInput = { action: input.action, ...(input.line === undefined ? {} : { line: input.line }), ...(input.old === undefined ? {} : { old: input.old }) }
    return this.botNotes.write(context, notes)
  }

  /**
   * Undo on one memory tool write, from its footnote line. The reverse change lands only
   * while the line still reads as written; the event is then marked undone for every client.
   */
  private async undoMemoryWrite(message: Extract<ClientMessage, { type: 'undo_memory_write' }>, reply: (message: ServerMessage) => void, ack: () => void): Promise<void> {
    if (this.undoingWrites.has(message.writeId)) return
    this.undoingWrites.add(message.writeId)
    try {
      const event = (await this.options.store.loadEvents(message.chatId)).find((candidate) =>
        candidate.type === 'system_note' && candidate.projectFileWrite?.writeId === message.writeId)
      const write = event?.type === 'system_note' ? event.projectFileWrite : undefined
      if (event?.type !== 'system_note' || write === undefined || write.undone === true) {
        reply({ type: 'notice', kind: 'error', text: 'There is no memory write to undo here.' })
        return
      }
      const refusal = write.file === MAIL_FILTER_WRITE_FILE
        ? await this.mailFilter.undoWrite(write)
        : write.botId === undefined
          ? await this.projectThreads.undoWrite(message.chatId, write)
          : await this.botNotes.undoWrite(write)
      if (refusal !== undefined) {
        reply({ type: 'notice', kind: 'info', text: refusal })
        return
      }
      const undone = { ...event, projectFileWrite: { ...write, undone: true as const } }
      await this.options.store.replaceEvent(message.chatId, undone)
      this.options.broadcast({ type: 'event', chatId: message.chatId, event: undone })
      ack()
    } finally {
      this.undoingWrites.delete(message.writeId)
    }
  }

  /** The `react` tool's broker call; a `ReactionRefusal` goes back to the model. */
  react(context: UserInputContext, emoji: string): Promise<void> {
    return this.orchestrator.recordBotReaction(context, emoji)
  }

  /** Checks and stores a file from `deliver_file`; the returned note goes back to the persona. */
  async deliverFile(context: UserInputContext, filePath: string, name?: string, viewport?: DeliveredViewport): Promise<string> {
    const { file, bytes } = await readDeliverable(filePath, name, undefined, viewport)
    const delivery = await this.orchestrator.recordFileDelivery(context, file, bytes, filePath)
    if (delivery === 'ended') {
      throw new FileDeliveryError('This turn has already ended, so the file was not added.')
    }
    const shown = file.mime === 'text/html' ? 'drawn live in the chat' : 'as a card they can open and save'
    const note = await this.replyLanguage(context)
    const said = delivery === 'held'
      ? `Manor holds ${file.name} until this routine ends. It then appears under your reply ${shown} when the outcome is publish or incomplete; in a DM a quiet outcome discards it. Do not deliver it again and do not repeat its path.`
      : `Delivered ${file.name}. It appears under your reply ${shown}; do not repeat its path.`
    return note === undefined ? said : `${said}\n${note}`
  }

  /**
   * Reads the screenshots first, from the Session's own worktrees too, so a missing or
   * private one fails the call before anything is held; a refusal throws `FileDeliveryError`.
   */
  async recordGoalClaims(context: UserInputContext, claims: GoalClaim[], report?: GoalReport, screenshotPaths: readonly string[] = [], notVisible?: string): Promise<{ note: string } | { error: string }> {
    const worktrees = screenshotPaths.length === 0 ? [] : (await this.options.store.loadChatWorktrees(context.chatId)).map((mapping) => mapping.worktreePath)
    const screenshots = []
    for (const screenshot of screenshotPaths) {
      screenshots.push({ ...await readEvidenceImage(screenshot, worktrees), takenAt: (await stat(screenshot)).mtimeMs })
    }
    const refused = await checksRefusal(this.options.store, context.chatId, report)
    if (refused !== undefined) return { error: refused }
    return this.orchestrator.recordGoalClaims(context, claims, report, screenshots, notVisible)
  }

  /**
   * Opens a new bot's DM on its interview: a model-only kickoff, run on the ordinary
   * stored-message queue. The write path stays open until that turn ends.
   */
  private async startInterview(bot: BotConfig): Promise<void> {
    const { store } = this.options
    const chat = await store.createChat({ kind: 'dm', memberIds: [bot.id] })
    const event = await store.appendEvent(chat.id, {
      type: 'user_message', text: '', instruction: interviewInstruction(bot, this.knownUserName(), this.apps?.namesFor(bot)), mentions: [], dispatchState: 'pending',
    })
    if (event.type !== 'user_message') throw new Error('Could not store the interview kickoff.')
    const { interviews } = this.botModule
    interviews.begin(bot.id, event.id)
    await this.projectModule.broadcast()
    void this.orchestrator.runStoredUserMessage(chat.id, event)
      .catch((error: unknown) => console.warn('[manor] the interview turn failed', error))
      .finally(() => interviews.end(bot.id, event.id))
  }

  /** The apps the onboarding and the Connectors page can connect; undefined where none can be. */
  appConnections(): ServerMessage | undefined {
    return this.apps?.document()
  }

  /** What the onboarding was told about the user so far. */
  private aboutYou(): AboutYou {
    const { work = '', language = '' } = this.settings.onboarding ?? {}
    return { name: this.knownUserName() ?? '', work, language }
  }

  private async saveOnboarding(onboarding: HouseSettings['onboarding']): Promise<void> {
    // Once finished it stays finished, also for a second window that was still on a step.
    if (this.settings.onboarded) return
    this.settings = await this.options.store.saveHouseSettings({ ...this.settings, onboarding, onboarded: onboarding === null })
    this.options.broadcast(this.houseSettings())
  }

  /** The name from the user's profile, undefined while it is still the placeholder. */
  private knownUserName(): string | undefined {
    return this.userProfile.name === DEFAULT_USER_PROFILE.name ? undefined : this.userProfile.name
  }

  /** A memory-off persona's `offer_instructions_line`; its turn's result shows the latest one. Writes nothing. */
  offerInstructionsLine(context: UserInputContext, line: string): void {
    this.instructionsOffers.set(context.turnId, line)
  }

  /** The interview's `write_instructions`; refused once written or outside that turn. */
  writeInstructions(context: UserInputContext, instructions: string): Promise<void> {
    return this.botModule.writeInstructions(context.botId, instructions)
  }

  /** A persona's live session reported something between its turns. */
  onLiveSession(event: LiveSessionEvent): void {
    this.orchestrator.onLiveSession(event)
  }

  /** The delegate tools' broker: one entry for start, collect, cancel and capabilities. */
  subagents(): Subagents {
    return this.orchestrator.subagents
  }

  /** What one persona may delegate to right now, as the tool schema states it. `lead` is the provider its turn runs on. */
  subagentCatalog(botId: string, lead: DriverName): SubagentToolCatalog {
    const policy = this.subagentPolicy
    const cap = subagentConcurrentCap(policy)
    return {
      models: subagentChoices(policy, botId, this.settings.disabledModels).map(({ driver, model, label, efforts }) => ({ model, label, provider: driver, efforts })),
      ...(cap === undefined ? {} : { maxConcurrent: cap }),
      lead,
    }
  }

  /** Boot: read the saved settings and end children the last process left running. */
  async recoverSubagents(): Promise<number> {
    this.subagentPolicy = await this.options.store.getSubagentPolicy()
    this.userProfile = await this.options.store.getProfile()
    this.settings = await this.options.store.getHouseSettings()
    // A house from before the onboarding, or before this flag, has nothing to be shown.
    if (!this.settings.onboarded && this.settings.onboarding === null && this.options.bots().length > 0) await this.saveOnboarding(null)
    await this.projectThreads.prime().catch(() => undefined)
    void this.projectThreads.recoverBriefs().catch((error: unknown) => console.warn('[manor] could not recover forwarded briefs', error))
    const ended = await this.orchestrator.subagents.recover()
    // Last: a start it finishes needs the saved settings and the recovered Sessions.
    this.tracks.start()
    return ended
  }

  /** A provider's limits were read again, so a Session that waits for them may start. */
  providerUsageRead(): void {
    void this.tracks.tick()
  }

  /** Carries on with a Session that Stop on its Track interrupted. */
  private async continueStopped(chatId: string, trackId: string): Promise<void> {
    if (this.continuing.has(chatId)) return
    this.continuing.add(chatId)
    try {
      // What Stop ended leaves the chat's queue first, so a brief it held back is not sent twice.
      await this.orchestrator.runExclusive(chatId, async () => undefined)
      // Stopped again meanwhile: the next Resume carries on with it.
      if ((await this.options.store.getTrack(trackId))?.stoppedAt !== undefined) return
    } finally {
      this.continuing.delete(chatId)
    }
    this.orchestrator.resumeChat(chatId)
    if (await this.workModule.startKickoff(chatId)) return
    const event = await this.options.store.appendEvent(chatId, {
      type: 'user_message', text: '', instruction: '[Manor] The user stopped this Session with its Track and has now resumed it. Carry on where you left off.',
      mentions: [], dispatchState: 'pending',
    })
    if (event.type !== 'user_message') throw new Error('Could not store the resume.')
    await this.orchestrator.runStoredUserMessage(chatId, event)
  }

  /** Stop in a Track ends what it started too, whichever Stop the user pressed there. */
  private async stopTrackOf(chatId: string | undefined): Promise<void> {
    const track = chatId === undefined ? undefined : await this.options.store.trackForChat(chatId)
    if (track !== undefined) await this.tracks.setStopped(track.id, true)
  }

  /** Project setup errors must not skip unrelated startup recovery. */
  async reconcileProjectSetup(): Promise<void> {
    const setup = await this.projectThreads.reconcileSetup()
    for (const project of setup) {
      if (project.error !== undefined) console.error('[manor] Project setup failed', project.project, project.error)
      else if (project.files.length > 0) console.info('[manor] Project setup', JSON.stringify(project))
    }
  }

  async recoverWorkCompletions(): Promise<void> {
    await this.workModule.reconcileCompletion()
    await this.workModule.resettleQuietSessions()
  }

  closeBotRelayTurn(turnId: string): void {
    this.orchestrator.closeBotRelayTurn(turnId)
  }

  /**
   * The household: sent on connect beside the directory, and re-sent after every
   * bot change. Deliberately not part of `snapshot`, because Manor has one roster
   * shared by every chat and two copies of one list is how a stale label reaches the
   * screen.
   */
  roster(): ServerMessage {
    return this.botModule.document()
  }

  /** How the app shows the user: sent on connect beside the roster and broadcast after a save. */
  profile(): ServerMessage {
    return { type: 'profile', profile: this.userProfile }
  }

  /** The household settings: sent on connect beside the profile and broadcast after a save. */
  houseSettings(): ServerMessage {
    return { type: 'house_settings', settings: this.settings }
  }

  /**
   * Keeps the saved order of the rail's bots to the ones pinned now, so a bot pinned
   * again lands at the end like any new pin. Without a saved order there is nothing to keep.
   */
  private async keepRailPins(bots: readonly BotConfig[]): Promise<void> {
    const { rail } = this.settings
    if (rail.pins.length === 0) return
    const pinned = bots.filter((bot) => bot.railPinned === true && bot.placement !== 'session').map((bot) => bot.id)
    const pins = [...new Set([...rail.pins.filter((id) => pinned.includes(id)), ...pinned])]
    if (pins.join('\n') === rail.pins.join('\n')) return
    this.settings = await this.options.store.saveHouseSettings({ ...this.settings, rail: { ...rail, pins } })
    this.options.broadcast(this.houseSettings())
  }

  /** What the lifecycle sweeps in `main.ts` act on, as last saved. */
  currentSettings(): HouseSettings {
    return this.settings
  }

  /**
   * The MCP registry: sent on connect beside the roster, and re-sent after every
   * registry change. One list for the household, for the same reason the roster is.
   */
  registry(): ServerMessage {
    return this.connectionModule.registry()
  }

  /** Registers, renews or marks unavailable the composio row after its key changed. */
  reconcileComposio(): Promise<void> {
    return this.connectionModule.reconcileComposio()
  }

  /** Machine-local MCP facts. Kept out of the shared registry because two hosts can disagree. */
  mcpHostStatuses(): ServerMessage {
    return this.connectionModule.hostStatuses()
  }

  /** The imported, provider-neutral skill registry shared by the household. */
  async skillRegistry(skills = this.options.skills?.() ?? []): Promise<ServerMessage> {
    return this.connectionModule.skillRegistry(skills)
  }

  /**
   * Whether this machine has a vault, sent on connect beside the roster. A capability
   * rather than content: the listing is asked for when the tab is opened, so a client
   * that never goes near Knowledge pays nothing for it.
   */
  vaultStatus(): ServerMessage {
    return this.hostModule.vaultStatus()
  }

  /** The Session commits still running, sent on connect so a reconnected window never shows a stale spinner. */
  sessionCommits(): ServerMessage {
    return this.sessionModule.commits()
  }

  /** Capability only. Content is fetched on demand when Artifacts opens. */
  mymindStatus(): ServerMessage {
    return this.myMindModule.status()
  }

  /**
   * Every routine in the house: sent on connect beside the roster, and re-sent after
   * every mutation. Household state rather than chat state, so it deliberately does
   * not ride along in `snapshot` — a routine outlives the chat that happens to be
   * open, and two copies of one list is how a stale row reaches the screen.
   */
  async routines(): Promise<ServerMessage> {
    return this.routineModule.document()
  }

  /** The Mail door's cached state, sent on connect; `status: 'off'` tells the client to hide the door. */
  mailState(): Promise<ServerMessage> {
    return this.mailModule.state()
  }

  /** Serves an attachment link the Mail reader got with its thread; false when the request is not one. */
  handleMailHttp(request: IncomingMessage, response: ServerResponse): boolean {
    return this.mailModule.handleHttp(request, response)
  }

  /** The Mail door's daily triage, on the server that runs routines; runs only when today's is owed. */
  tickMailTriage(): Promise<void> {
    return this.mailModule.tickTriage()
  }

  /** The mail watch's check, every minute on the server that runs routines; nothing while it is off. */
  tickMailWatch(): Promise<void> {
    return this.mailWatch?.tick() ?? Promise.resolve()
  }

  /**
   * The mail watch's report: one unattended turn of the picked bot in its own DM,
   * through the routine seam, so it runs with a DM routine's limits (no questions, no
   * approvals, a one-way hand-off to another bot) and a push once it has spoken.
   */
  private async reportMail(botId: string, text: string): Promise<void> {
    const bot = this.options.bots().find((candidate) => candidate.id === botId)
    if (bot === undefined) throw new Error('The bot picked to report new mail no longer exists.')
    const dm = await this.options.store.createChat({ kind: 'dm', memberIds: [bot.id], title: bot.name })
    await this.broadcastDirectory()
    const startedAt = Date.now()
    await this.orchestrator.submitUserMessage(dm.id, text, [], {
      source: 'routine',
      routineId: MAIL_WATCH_ROUTINE_ID,
      routineName: 'New mail',
      targetBotId: bot.id,
      previousRunAt: null,
      notice: 'alert',
      readOnly: true,
    })
    this.chatModule.announceFinished(dm.id, startedAt, true)
  }

  /** What the quick ask window's microphone needs from Settings. */
  dictationChoice() {
    const { dictationModel: model, dictationLanguage: language, dictationMicrophone: microphone } = this.settings
    return { model, language, microphone }
  }

  /** Continue in Manor: the quick ask conversation as part of the bot's DM. Answers the chat's id. */
  async saveQuickAsk(record: QuickAskRecord): Promise<string> {
    const dm = await this.options.store.createChat({ kind: 'dm', memberIds: [record.bot.id], title: record.bot.name })
    await this.broadcastDirectory()
    await this.orchestrator.addQuickAsk(dm.id, quickAskMark(record), record)
    return dm.id
  }

  /** `socket` is the reply function the socket's messages were handled with; its mail draft stops. */
  mailSocketClosed(socket: object): void {
    this.mailModule.closeSocket(socket)
  }

  /** One open-loops sync, for the poll that catches ticks made outside Manor. */
  syncOpenLoops(): Promise<void> {
    return this.remindersModule.syncOpenLoops()
  }

  /** Baseline the change watch's refreshes compare against to find rows deleted outside Manor. */
  async primeHouseholdState(): Promise<void> {
    await Promise.all([
      this.routineModule.prime(),
      this.projectModule.prime(),
    ])
  }

  /**
   * Reconciles a row changed outside Manor's own request path. Internal writes have
   * already refreshed these documents, so an unchanged snapshot is a no-op.
   */
  async refreshHousehold(change: HouseholdChange): Promise<void> {
    if (change.resource === 'bots') {
      await this.botModule.refresh()
      return
    }
    await this.routineModule.refresh(change)
  }

  /**
   * The one write seam behind the DM's built-in routine tools.
   *
   * Destination and persona are capability facts, never model input. Updating is
   * partial so "make it hourly" preserves the instruction the bot wrote one turn
   * earlier; creating still requires the three fields that make a routine concrete.
   */
  async useRoutineTool(
    context: RoutineToolContext,
    tool: RoutineToolName,
    input?: RoutineToolInput,
  ): Promise<unknown> {
    return this.withReplyLanguage(context, await this.routineModule.useTool(context, tool, input))
  }

  /** The broker seam behind the canvas tools; chat, persona and turn come from the capability. */
  async useCanvasTool(context: CanvasToolContext, tool: CanvasToolName, input: unknown): Promise<unknown> {
    const picture = this.options.canvasPicture
    const result = await useCanvasTool(this.options.store, context, tool, input, { announce: this.canvasAnnounce, ...(picture === undefined ? {} : { picture }) })
    const designId = changedDesignId(tool, result)
    // The design is saved by now, so a card that cannot be noted never fails the call.
    if (designId !== null) await this.orchestrator.recordDesignChange(context, designId).catch(() => undefined)
    return this.withReplyLanguage(context, result)
  }

  /**
   * Every client hears the designs of the chat a changed design was made in, after a canvas
   * tool call or a change made by hand, and the Design door's designs and folders after it.
   */
  private readonly canvasAnnounce: CanvasAnnounce = ({ chatId, designs, first, overview }) => {
    if (chatId !== null) this.options.broadcast({ type: 'canvas_designs', chatId, designs, ...(first ? { first: true as const } : {}) })
    this.options.broadcast({ type: 'canvas_overview', ...overview })
  }

  /** The only broker seam for a Chat persona's bounded Work write. */
  async useWorkTool(context: WorkToolContext, call: WorkToolCall): Promise<unknown> {
    const run = async (): Promise<unknown> => {
      if (call.tool === PLAN_TOOL_NAME) return this.tracks.plan(context, call.input)
      if (call.tool === DROP_TOOL_NAME) return this.tracks.drop(context, call.input)
      if (call.tool === ORDER_TOOL_NAME) return this.tracks.order(context, call.input)
      // One level only: from a Track or one of its Sessions it joins that Track's list.
      return await this.tracks.joins(context) === undefined ? this.workModule.useTool(context, call.input) : this.tracks.add(context, call.input)
    }
    return this.withReplyLanguage(context, await run())
  }

  /** A Manor tool's result with the `reply` reminder from `replyLanguageNote`, when it has one. */
  private async withReplyLanguage(turn: { chatId: string; turnId: string }, result: unknown): Promise<unknown> {
    if (typeof result !== 'object' || result === null || Array.isArray(result)) return result
    const note = await this.replyLanguage(turn)
    return note === undefined ? result : { ...result, reply: note }
  }

  /** Runs after the tool's write, so a failed read drops the reminder and keeps the result. */
  private async replyLanguage({ chatId, turnId }: { chatId: string; turnId: string }): Promise<string | undefined> {
    try {
      return replyLanguageNote(await newestEvents(this.options.store, chatId, (newest) => newest.some(startsTurn)), turnId)
    } catch {
      return undefined
    }
  }

  /**
   * Injects one routine's prompt as an ordinary user message addressed to its
   * persona. The single seam a routine runs through, shared by the scheduler in
   * `main.ts` and by `run_routine_now`: a second execution path would drift from
   * this one and every guard in `driveTurn` would have to be built twice.
   */
  runRoutineTurn(routine: Routine, chatId: string, continuation = false, checkNote?: string): Promise<void> {
    return this.routineModule.run(routine, chatId, continuation, checkNote)
  }

  /** Runs a due routine's check script, before any turn exists. */
  runRoutineCheck(routine: Routine): Promise<CheckOutcome> {
    return this.routineModule.check(routine)
  }

  /** The turns that wait out a usage limit, read back once at boot. */
  loadLimitPauses(): Promise<void> {
    return this.orchestrator.loadLimitPauses()
  }

  /** A chat turn whose usage limit has reset continues; false when it cannot start now. */
  continueAfterUsageLimit(continuation: UsageContinuation): Promise<boolean> {
    return this.orchestrator.continueAfterUsageLimit(continuation)
  }

  /** Whether a claimed continuation still waits, or the user cancelled it since. */
  limitPauseHeld(continuation: UsageContinuation): boolean {
    return this.orchestrator.limitPauseHeld(continuation)
  }

  /** A routine's paused turn was taken over by the scheduler, or dropped. */
  noteLimitResume(continuation: UsageContinuation): void {
    this.orchestrator.noteLimitResume(continuation)
  }

  /** A routine's standing line with no turn behind it, e.g. a one-time routine that expired. */
  postRoutineNote(chatId: string, text: string): Promise<void> {
    return this.orchestrator.appendNote(chatId, text)
  }

  /** Host-only ergonomics, announced so another machine never sends a dead action. */
  hostCapabilities(): ServerMessage {
    return this.hostModule.capabilities()
  }

  /**
   * Handles one validated client message. `reply` answers the socket that asked (its
   * snapshot, its directory listing, or the notice saying its request went nowhere);
   * everything durable goes out to all of them.
   */
  /** `guest` comes only from the server: what it adds to a limited device's message. */
  async handle(message: ClientMessage, sendReply: (message: ServerMessage) => void, guest?: GuestMessage): Promise<void> {
    const { store, autoRules = createAutoRulesFile() } = this.options
    const requestId = 'requestId' in message ? message.requestId : undefined
    const reply = (response: ServerMessage) => {
      sendReply(
        response.type === 'notice' && requestId !== undefined && response.requestId === undefined
          ? { ...response, requestId }
          : response,
      )
    }
    const ack = () => {
      if (requestId !== undefined) sendReply({ type: 'ack', requestId })
    }
    switch (message.type) {
      case 'register_push_token':
        await store.savePushToken(message.token)
        ack()
        return
      case 'unregister_push_token':
        await store.deletePushToken(message.token)
        ack()
        return
      case 'stop_subagent':
        if (!this.orchestrator.subagents.stop(message.chatId, message.toolCallId)) {
          reply({ type: 'notice', kind: 'error', text: 'That subagent is no longer running.' })
        }
        return
      case 'get_subagent_policy':
        reply({ type: 'subagent_policy', policy: this.subagentPolicy, ...(requestId === undefined ? {} : { requestId }) })
        return
      case 'save_subagent_policy': {
        const checked = SubagentPolicySchema.safeParse({
          ...message.policy,
          reviewers: message.policy.reviewers ?? this.subagentPolicy.reviewers,
          noConcurrentLimit: message.policy.noConcurrentLimit ?? this.subagentPolicy.noConcurrentLimit,
        })
        if (!checked.success) {
          const issue = checked.error.issues[0]
          reply({ type: 'notice', kind: 'error', text: issue?.message ?? 'invalid subagent settings' })
          return
        }
        this.subagentPolicy = await store.saveSubagentPolicy(checked.data)
        this.options.broadcast({ type: 'subagent_policy', policy: this.subagentPolicy })
        ack()
        return
      }
      case 'save_profile': {
        const checked = UserProfileSchema.safeParse(message.profile)
        if (!checked.success) {
          reply({ type: 'notice', kind: 'error', text: checked.error.issues[0]?.message ?? 'invalid profile' })
          return
        }
        this.userProfile = await store.saveProfile(checked.data)
        this.options.broadcast(this.profile())
        ack()
        return
      }
      case 'save_house_settings': {
        // Strict, so an app built after this server gets refused rather than told it saved a
        // setting the server dropped. That happens while a running server outlives an update.
        const checked = HouseSettingsSchema.strict().safeParse(message.settings)
        if (!checked.success) {
          const text = checked.error.issues.some((issue) => issue.code === 'unrecognized_keys')
            ? 'Restart Manor to save this setting. The running server does not know it yet.'
            : checked.error.issues[0]?.message ?? 'invalid settings'
          reply({ type: 'notice', kind: 'error', text })
          return
        }
        if (everyModelOff(checked.data.disabledModels)) {
          reply({ type: 'notice', kind: 'error', text: 'At least one model stays on.' })
          return
        }
        // Finishing the onboarding is final, also for a client that still sends the settings from before it.
        this.settings = await store.saveHouseSettings(this.settings.onboarded ? { ...checked.data, onboarding: null, onboarded: true } : checked.data)
        this.options.broadcast(this.houseSettings())
        ack()
        return
      }
      case 'get_about_you': {
        const { memory, files } = await readAboutYou(this.memoryDir(), this.aboutYou())
        reply({ type: 'about_you', memory, files })
        return
      }
      case 'save_about_you': {
        const checked = UserProfileSchema.safeParse({ ...this.userProfile, name: message.name })
        if (!checked.success) {
          reply({ type: 'notice', kind: 'error', text: checked.error.issues[0]?.message ?? 'invalid name' })
          return
        }
        const { work, language } = message
        // The file first: it is recognised as Manor's own by the answers saved last time.
        await writeAboutYou(this.memoryDir(), this.aboutYou(), { name: checked.data.name, work, language })
        this.userProfile = await store.saveProfile(checked.data)
        this.options.broadcast(this.profile())
        await this.saveOnboarding({ ...this.settings.onboarding, step: 'subscriptions', work, language })
        ack()
        return
      }
      case 'begin_first_chat': {
        const bot = this.options.bots().find((candidate) => candidate.id === message.botId)
        if (bot === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'That bot is gone. Create it again.' })
          return
        }
        // Over before anything is awaited: a second click must not introduce the bot twice.
        const { onboarding } = this.settings
        if (onboarding !== null) {
          this.settings = { ...this.settings, onboarding: null }
          try {
            await this.startInterview(bot)
          } catch (error: unknown) {
            this.settings = { ...this.settings, onboarding }
            throw error
          }
          await this.saveOnboarding(null)
        }
        ack()
        return
      }
      case 'list_app_connections':
        await this.apps?.refresh()
        return
      case 'connect_app':
        if (this.apps === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'This Manor cannot connect apps.' })
          return
        }
        try {
          await this.apps.connect(message.app, message.botId, message.client)
        } catch (error: unknown) {
          // An address that cannot be one, or a missing key: the reason stands under the field.
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'That app could not be connected.' })
          return
        }
        ack()
        return
      case 'cancel_app':
        this.apps?.cancel(message.app)
        return
      case 'get_context_files':
        reply({ type: 'context_files', ...await readContextFiles(this.memoryDir()), ...(requestId === undefined ? {} : { requestId }) })
        return
      case 'save_context_file': {
        // Reply-only: the editor polls while open, so other tabs catch up on their own.
        const root = this.memoryDir()
        const saved = await saveContextFile(root, message.name, message.content, message.baseHash)
        if (saved.ok) {
          reply({ type: 'context_files', ...await readContextFiles(root) })
          ack()
          return
        }
        if (saved.reason === 'stale') {
          // The new hash first, so the refusal lands on an editor that can already load it.
          reply({ type: 'context_files', ...await readContextFiles(root) })
        }
        reply({
          type: 'notice',
          kind: 'error',
          text: saved.reason === 'unavailable'
            ? 'This server has no memory folder to keep context files in.'
            : saved.reason === 'missing'
              ? `${message.name} is not on disk.`
              : `${message.name} changed on disk since you opened it. Your text is still here; load the new version or overwrite it.`,
        })
        return
      }
      case 'create_context_file': {
        const root = this.memoryDir()
        const created = await createContextFile(root, message.name)
        if (created.ok) {
          reply({ type: 'context_files', ...await readContextFiles(root) })
          ack()
          return
        }
        reply({
          type: 'notice',
          kind: 'error',
          text: created.reason === 'unavailable'
            ? 'This server has no memory folder to keep context files in.'
            : created.reason === 'exists'
              ? `${message.name} is already on disk.`
              : 'Manor does not keep that file.',
        })
        return
      }
      case 'get_system_info': {
        if (this.options.systemInfo === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'This server does not report what it runs.' })
          return
        }
        reply({ type: 'system_info', info: await this.options.systemInfo(), ...(requestId === undefined ? {} : { requestId }) })
        return
      }
      case 'reveal_log': {
        const logs = (await this.options.systemInfo?.())?.logs ?? []
        const finder = this.options.externalFiles
        if (finder === undefined || !logs.some((log) => log.path === message.path)) {
          reply({ type: 'notice', kind: 'error', text: 'That log is not one Manor lists.' })
          return
        }
        await finder.open('finder', message.path)
        ack()
        return
      }
      case 'reveal_folder': {
        const info = await this.options.systemInfo?.()
        const target = message.folder === 'memory' ? info?.memory.path : info?.vault.path
        const finder = this.options.externalFiles
        if (finder === undefined || target == null) {
          reply({ type: 'notice', kind: 'error', text: 'That folder cannot be shown from here.' })
          return
        }
        await finder.open('finder', target)
        ack()
        return
      }
      case 'open_chat':
        await this.chatModule.handle(message, reply, ack)
        // Opening a chat shows its Session cards; a blocked one reads Git again, after the thread went out.
        this.recheckBlockedSoon()
        return
      case 'load_older':
        await this.chatModule.handle(message, reply, ack)
        return
      case 'change_session_answer':
        try {
          await this.projectThreads.changeAnswer(message.chatId, message.requestId, message.answers)
          ack()
        } catch (error: unknown) {
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'That answer could not be changed.' })
        }
        return
      // A chat Manor does not know has no designs; the panel shows that without a notice.
      case 'get_canvas_designs':
        reply({ type: 'canvas_designs', chatId: message.chatId, designs: await canvasDesignsFor(store, message.chatId), ...(requestId === undefined ? {} : { requestId }) })
        return
      case 'get_canvas_design':
        reply({ type: 'canvas_design', designId: message.designId, design: await canvasDesignFor(store, message.designId), ...(requestId === undefined ? {} : { requestId }) })
        return
      case 'get_canvas_overview':
        reply({ type: 'canvas_overview', ...await canvasOverviewFor(store), ...(requestId === undefined ? {} : { requestId }) })
        return
      // The answer goes ahead of the lists, so the view that asked knows which design to open.
      case 'create_canvas_design':
        try {
          await createHandDesign(store, message.chatId, message.folderId, {
            announce: this.canvasAnnounce,
            created: (designId) => reply({ type: 'canvas_design_created', designId, ...(requestId === undefined ? {} : { requestId }) }),
          })
        } catch (error: unknown) {
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'The design could not be made.' })
        }
        return
      // A design that was already gone is acknowledged too: the lists say so either way.
      case 'remove_canvas_design':
        await removeHandDesign(store, message.designId, this.canvasAnnounce)
        ack()
        return
      // A step that moved nothing is acknowledged and not announced: it changed nothing for the clients to learn.
      case 'step_canvas_design':
        await stepCanvasDesign(store, message.designId, message.direction, this.canvasAnnounce)
        ack()
        return
      case 'rename_canvas_design':
      case 'move_canvas_design':
      case 'create_canvas_folder':
      case 'rename_canvas_folder':
      case 'remove_canvas_folder':
        try {
          await changeCanvasPlaces(store, message.type === 'rename_canvas_design' ? { kind: 'rename_design', designId: message.designId, title: message.title }
            : message.type === 'move_canvas_design' ? { kind: 'move_design', designId: message.designId, folderId: message.folderId }
              : message.type === 'create_canvas_folder' ? { kind: 'create_folder', name: message.name }
                : message.type === 'rename_canvas_folder' ? { kind: 'rename_folder', folderId: message.folderId, name: message.name }
                  : { kind: 'remove_folder', folderId: message.folderId }, this.canvasAnnounce)
          ack()
        } catch (error: unknown) {
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'That change to the designs was not made.' })
        }
        return
      // The answer goes ahead of the list, so the editor knows the listed revision is its own.
      case 'save_canvas_design':
        try {
          const { designId, editId, baseRevision, frames, background } = message
          await saveHandEdit(store, { designId, editId, baseRevision, frames, background }, {
            announce: this.canvasAnnounce,
            saved: (revision) => reply({ type: 'canvas_design_saved', designId, revision, ...(requestId === undefined ? {} : { requestId }) }),
          })
        } catch (error: unknown) {
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'The edited design was not saved.' })
        }
        return
      case 'stop':
      case 'stop_background':
        await this.stopTrackOf(message.type === 'stop_background' ? message.chatId
          : this.orchestrator.activeChatIds().find((chatId) => this.orchestrator.activeTurn(chatId)?.turnId === message.turnId))
        await this.chatModule.handle(message, reply, ack, guest)
        return
      case 'get_chat_summary':
      case 'get_bot_notes':
      case 'get_dm_files':
      case 'send_message':
      case 'answer_user_input':
      case 'answer_secret_request':
      case 'submit_outbound_draft':
      case 'discard_outbound_draft':
      case 'snooze_outbound_draft':
      case 'ignore_outbound_draft':
      case 'restore_outbound_draft':
      case 'outbound_thread_read':
      case 'set_chat_override':
        await this.chatModule.handle(message, reply, ack, guest)
        return
      case 'list_composio_apps':
      case 'connect_composio_app':
      case 'disconnect_composio_app':
        if (this.options.composioMarketplace === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'This Manor has no Composio marketplace.' })
          return
        }
        await this.options.composioMarketplace.handle(message, reply, ack)
        return
      case 'set_composio_key':
      case 'remove_composio_key':
        if (this.options.composioKey === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'This Manor cannot keep a Composio key.' })
          return
        }
        await this.options.composioKey.handle(message, reply, ack)
        return
      case 'open_connect_card':
        if (this.options.connectCards === undefined || !(await this.options.connectCards.open(message.chatId, message.connectId))) {
          reply({ type: 'notice', kind: 'error', text: 'That connect card is no longer available.' })
          return
        }
        ack()
        return
      case 'get_routine_runs':
      case 'mark_routine_runs_read':
      case 'mark_all_routine_runs_read':
        await this.routineModule.handle(message, reply, ack)
        return
      case 'open_external_url':
      case 'list_dirs':
      case 'rename_vault_file':
      case 'create_vault_folder':
      case 'list_vault':
      case 'read_vault_file':
      case 'write_vault_file':
      case 'save_vault_image':
      case 'edit_vault_note':
      case 'cancel_vault_note_edit':
      case 'delete_vault_entry':
      case 'move_vault_entry':
        await this.hostModule.handle(message, reply)
        return
      case 'get_usage_report': {
        // Reply-only, and never pushed. It is the whole house's history in one
        // document, so broadcasting it after every turn would send a report to tabs
        // that are looking at a chat, and the view that wants it asks when it opens.
        const rates: RateSnapshot = await this.options.usageRates?.() ?? { table: new Map(), status: 'unavailable' }
        const runs = await store.usageRuns()
        const send = (priced: RateSnapshot) => reply({
          type: 'usage_report',
          report: usageReportFromRuns(runs, {
            windowDays: message.windowDays,
            timeZone: usableTimeZone(message.timeZone),
            now: Date.now(),
            rates: priced,
          }),
        })
        send(rates)
        // Answered from an older price table: the same report follows with the refreshed one. It
        // reads nothing first, so it cannot land after the answer to a later request.
        void rates.refreshed?.then(send)
        return
      }
      case 'get_auto_rules': {
        const rules = await autoRules.read()
        if (rules === undefined) {
          reply({ type: 'notice', kind: 'error', text: 'The model rules file is missing or invalid on disk.' })
          return
        }
        reply({ type: 'auto_rules', rules, ...(requestId === undefined ? {} : { requestId }) })
        return
      }
      case 'save_auto_rules': {
        // Semantic check here, not at the wire: a dropped frame tells the dialog nothing.
        const checked = AutoRulesSchema.safeParse(message.rules)
        if (!checked.success) {
          const issue = checked.error.issues[0]
          const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
          // A bad rule key comes wrapped; its own issue says what is wrong with it.
          const reason = issue?.code === 'invalid_key' ? issue.issues[0]?.message ?? issue.message : issue?.message
          reply({ type: 'notice', kind: 'error', text: `${where}${reason ?? 'invalid rules'}` })
          return
        }
        const saved = await autoRules.write(checked.data)
        this.options.broadcast({ type: 'auto_rules', rules: saved })
        ack()
        return
      }
      case 'undo_memory_write':
        await this.undoMemoryWrite(message, reply, ack)
        return
      case 'set_reaction':
        try {
          await this.orchestrator.reactions.setUserReaction(message.chatId, message.eventId, message.emoji)
        } catch (error) {
          if (!(error instanceof ReactionRefusal)) throw error
          reply({ type: 'notice', kind: 'info', text: error.message })
          return
        }
        ack()
        return
      case 'get_project_memory':
      case 'list_repo_files':
      case 'read_repo_file':
      case 'write_repo_file':
      case 'open_repo_file':
        await this.projectModule.handle(message, {
          ...(requestId === undefined ? {} : { requestId }),
          send: sendReply,
          reply,
          ack,
        })
        return
      case 'list_mymind_objects':
      case 'load_more_mymind_objects':
        await this.myMindModule.handle(message, reply)
        return
      case 'create_project':
      case 'add_folder':
      case 'remove_folder':
      case 'create_chat':
      case 'delete_project':
      case 'open_side_chat':
      case 'set_side_runtime':
      case 'delete_chat':
      case 'set_chat_checkout':
      case 'discard_chat_worktree':
      case 'checkout_status':
      case 'set_chat_archived':
      case 'set_chat_members':
      case 'update_project':
      case 'find_repo_icon':
      {
        // A project's design folder follows its name and outlives it; a deleted chat's designs leave or stay in their folder.
        const touchesDesigns = message.type === 'create_project' || message.type === 'update_project' || message.type === 'delete_project' || message.type === 'delete_chat'
        const before = touchesDesigns ? JSON.stringify(await canvasOverviewFor(store)) : undefined
        await this.projectModule.handle(message, {
          ...(requestId === undefined ? {} : { requestId }),
          send: sendReply,
          reply,
          ack,
        })
        if (before !== undefined && JSON.stringify(await canvasOverviewFor(store)) !== before) await announceCanvasFolders(store, this.canvasAnnounce)
        return
      }
      case 'session_repo':
      case 'session_diff':
      case 'commit_session':
      case 'push_session':
      case 'open_session_folder':
        await this.sessionModule.handle(message, { reply, ack })
        return
      case 'set_chat_settled': {
        // A dm and a group are endless threads; a stamp on one silences its pushes and wakes.
        // Read on Unsettle too, so a Settle and an Unsettle reach the lifecycle in the order sent.
        const kind = (await this.options.store.getChat(message.chatId))?.kind
        if (message.settled && (kind === 'dm' || kind === 'group')) {
          reply({ type: 'notice', kind: 'error', text: 'A DM or a group never settles.' })
          return
        }
        const theme = await this.options.store.trackForChat(message.chatId)
        if (theme !== undefined) await (message.settled ? this.tracks.settle(theme.id) : this.tracks.reopen(theme.id))
        else await this.workModule.setSettled(message.chatId, message.settled)
        // A merged Session's folder leaves disk on settle and comes back on reopen.
        if (message.settled) {
          await this.projectModule.releaseMergedWorktrees(message.chatId)
        } else {
          await this.projectModule.restoreChatWorktrees(message.chatId).catch((error: unknown) => {
            reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : String(error) })
          })
        }
        return
      }
      case 'create_project_thread':
      case 'remove_project_thread':
        try {
          if (message.type === 'create_project_thread') {
            const workChatId = await this.projectThreads.create(message.projectId)
            if (requestId !== undefined) sendReply({ type: 'ack', requestId, workChatId })
            // A thread is what gives a project its design folder.
            await announceCanvasFolders(store, this.canvasAnnounce)
          } else {
            await this.projectThreads.remove(message.projectId)
            if (requestId !== undefined) sendReply({ type: 'ack', requestId })
          }
        } catch (error: unknown) {
          reply({ type: 'notice', kind: 'error', text: error instanceof Error ? error.message : 'The project thread could not be changed.' })
        }
        return
      case 'accept_work_handoff': {
        const reference = message.handoffId ?? message.chatId
        if (reference === undefined) throw new Error('A session proposal id is required.')
        const workChatId = await this.workModule.accept(reference, message)
        if (requestId !== undefined) sendReply({ type: 'ack', requestId, workChatId })
        return
      }
      case 'reject_work_handoff':
        await this.workModule.reject(message.handoffId)
        ack()
        return
      case 'accept_track': {
        const workChatId = await this.tracks.accept(message.trackId, message.revision, message.runtime, message.sessionRuntimes)
        if (requestId !== undefined) sendReply({ type: 'ack', requestId, workChatId })
        return
      }
      case 'reject_track':
        await this.tracks.reject(message.trackId, message.revision)
        ack()
        return
      case 'set_track_stopped':
        await this.tracks.setStopped(message.trackId, message.stopped)
        ack()
        return
      case 'settle_track':
        await this.tracks.settle(message.trackId, message.unmerged)
        // Its folders go only once main holds everything on them.
        await this.projectModule.releaseMergedWorktrees((await store.getTrack(message.trackId))!.chatId)
        ack()
        return
      case 'land_track':
        await this.tracks.land(message.trackId, message.sessions)
        ack()
        return
      case 'confirm_work_goal':
        try {
          await this.workModule.confirmGoal(message.handoffId, message.mergeInto, message.version)
        } catch (error) {
          // The button named a branch the linked folders left, or none yet; the fresh status relabels it before the retry.
          if (error instanceof MergeTargetMoved) {
            await this.projectModule.handle({ type: 'checkout_status', chatId: error.chatId }, { send: sendReply, reply, ack: () => undefined })
          }
          throw error
        }
        ack()
        return
      case 'retry_work_completion':
        await this.workModule.retryCompletion(message.handoffId)
        ack()
        return
      case 'approve_merge_fix':
        await this.workModule.approveMergeFix(message.handoffId, message.tip)
        ack()
        return
      case 'revise_work_goal':
        await this.workModule.reviseGoal(message.handoffId, message.version, message.text, message.images ?? [])
        ack()
        return
      case 'save_bot':
        await this.botModule.handle(message, reply, ack)
        return
      case 'verify_mymind':
        await this.myMindModule.handle(message, reply)
        return
      case 'search':
        await this.searchModule.handle(message, reply)
        return
      case 'get_link_titles': {
        const titles = await this.options.linkTitles?.titles(message.urls) ?? message.urls.map((url) => ({ url, title: null }))
        reply({ type: 'link_titles', titles })
        return
      }
      case 'predict_reply': {
        const { chatId, turnId, requestId } = message
        const busy = () => this.orchestrator.activeTurn(chatId) !== undefined
        const suggestion = guest || busy() ? null : await this.options.replyPredictions?.get(chatId, turnId).catch(() => null)
        reply({ type: 'reply_prediction', requestId, suggestion: busy() ? null : suggestion ?? null })
        return
      }
      case 'find_in_chat':
        await this.searchModule.find(message, reply)
        return
      case 'reminders_load':
      case 'reminders_load_completed':
      case 'reminders_write':
        await this.remindersModule.handle(message, reply, ack)
        return
      case 'mail_load':
      case 'mail_open':
      case 'mail_set_label':
      case 'mail_link_sender':
      case 'mail_archive':
      case 'mail_unarchive':
      case 'mail_triage_run':
      case 'mail_draft_start':
      case 'mail_draft_stop':
      case 'mail_send':
        // `sendReply` is the same object for every message of one socket, so it names the socket.
        await this.mailModule.handle(message, reply, sendReply)
        return
      case 'save_mcp_server':
      case 'verify_mcp_server':
      case 'delete_mcp_server':
      case 'list_skill_candidates':
      case 'list_workflow_suggestions':
      case 'import_skill':
      case 'delete_skill':
        await this.connectionModule.handle(message, reply, ack)
        return
      case 'delete_bot':
        await this.botModule.handle(message, reply, ack)
        return
      case 'save_routine':
      case 'delete_routine':
      case 'set_routine_enabled':
      case 'remove_routine_check':
      case 'run_routine_now':
        await this.routineModule.handle(message, reply, ack)
        return
    }
    await this.broadcastDirectory()
    ack()
  }

  /**
   * Re-reads the household after a bot write and pushes it to every client. The
   * store is the source rather than the draft that was just saved: it is what settles
   * a derived id, and the chief-of-staff flag the same write cleared on somebody else.
   */
  private async reloadRoster(): Promise<void> {
    await this.botModule.reload()
  }

  /** The memory folder the context files live in; null where the service was given none. */
  private memoryDir(): string | null {
    const target = this.options.memoryTarget
    return target === undefined ? null : memoryRoot(target) ?? null
  }

  /** Re-reads the routines after a write and pushes the whole list to every client. */
  async broadcastRoutines(): Promise<void> {
    await this.routineModule.broadcast()
  }

}

// First, on purpose: it reads the settings files before any other module looks at the environment.
import { DATA_ENV_FILE, ENV_FILE, ENV_FILES, envOrigin } from './envFiles.js'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod/v4'
import {
  BrowserToolNameSchema,
  ClientMessageSchema,
  moveCursorRuntimes,
  type ClientMessage,
  DELIVERED_VIEWPORTS,
  GOAL_COMMIT_BODY_MAX,
  GOAL_COMMIT_SUBJECT_MAX,
  GOAL_LIMITATIONS_MAX,
  GOAL_RESULT_MAX,
  GoalClaimsSchema,
  GoalReportSchema,
  MAX_GOAL_CHOICES,
  GOAL_CHOICE_QUESTION_MAX,
  MAX_GOAL_POINTS,
  GOAL_POINT_MAX,
  MAX_GOAL_EVIDENCE,
  PROJECT_CARD_FILE,
  SESSION_STATUS_MAX,
  QUICK_ASK_PATH,
  QuickAskClientMessageSchema,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_IMAGES,
  ProjectThreadFileSchema,
  UserInputAnswersSchema,
  OutboundDraftContentSchema,
  type OutboundChannel,
  UserInputQuestionsSchema,
  daysToMs,
  defaultModel,
  type BotConfig,
  type Driver,
  type ServerMessage,
  type ThreadEvent,
} from '@manor/contracts'
import { WebSocket, WebSocketServer } from 'ws'
import { createSocketPings } from './socketPings.js'
import { sendSocketPayload, socketKind } from './socketSend.js'
import { gitBinary } from './gitBinary.js'
import { createDirectoryChannel } from './directoryChannel.js'
import { stopAllCliChildren } from './drivers/childTermination.js'
import { RuntimeDiagnostics, handleDiagnostics } from './runtimeDiagnostics.js'
import { watchPrepRegression } from './prepRegression.js'
import { PairedDevices, handlePairingRequest, handlesPairingRequest, type DeviceScope } from './pairedDevices.js'
import { createPhoneAccess, refusesForwarded } from './phoneAccess.js'
import { guestMessage, macOnlyRefusal, ownerOnlyRefusal, SCOPE_REFUSAL, scopeOutbound, scopeRefusal, type ScopedSocket } from './deviceScope.js'
import { createTailscaleRunner, createTailscaleServe } from './tailscale.js'
import { ensureLocalAccessToken, isLocalAccessToken } from './localAccess.js'
import { createGate, createUpgradeGuard, rejectUpgrade } from './auth.js'
import { ArtifactBroker, ARTIFACT_TOOL_NAMES, type ArtifactToolName } from './artifactBroker.js'
import { ArtifactCapabilities, InvalidArtifactCapabilityError } from './artifactCapability.js'
import { BrowserBroker } from './browserBroker.js'
import { browserTabsNote, browserTargetContext } from './browserTarget.js'
import { executeBrowserAction, executeBrowserRun } from './browserRun.js'
import { BrowserCapabilities, InvalidBrowserCapabilityError } from './browserCapability.js'
import { InteractionBroker, askedByModel, preferenceAnswerText } from './interactionBroker.js'
import { turnsAway } from './olderClients.js'
import { OutboundDrafts } from './outboundDrafts.js'
import { readMailThread } from './mcp/mailMcp.js'
import { createMockOutboundSendPort, createOutboundSendPort } from './outboundSend.js'
import { readMailCalendar } from './mailDraft.js'
import { MailFixtureSource } from './mailFixtureSource.js'
import { MAIL_WATCH_INTERVAL_MS } from './mailWatch.js'
import { MailFilterRequestSchema } from './mailFilterTool.js'
import { mailImapSourceFromEnv } from './mailImapSource.js'
import { InvalidUserInputCapabilityError, UserInputCapabilities } from './interactionCapability.js'
import { closeTerminalTurn } from './botRelayLifecycle.js'
import { EffectBroker } from './effectBroker.js'
import { createEffectReviewer, EFFECT_REVIEW_RUNTIMES } from './effectReviewer.js'
import { EffectCapabilities, InvalidEffectCapabilityError } from './effectCapability.js'
import { ConnectCards, type ConnectRequest } from './connectCards.js'
import { liveConnectCardPorts, mockConnectCardPorts } from './connectCardPorts.js'
import { liveAppConnectionPorts, mockAppConnectionPorts } from './appConnectionPorts.js'
import { ComposioMarketplace } from './composioMarketplace.js'
import { liveComposioMarketplacePorts, liveComposioOutbound, mockComposio } from './composioMarketplacePorts.js'
import { isComposioConnectUrl } from './mcp/connectLinks.js'
import type { McpServerConfig } from '@manor/contracts'
import { DesktopLease } from './desktopLease.js'
import { BROWSER_FILL_LOGIN_TOOL } from './effectPolicy.js'
import { fillSavedLogin, secretPasswordPage } from './browserLoginFill.js'
import { SecretRequestInputSchema, SecretRequests } from './secretRequests.js'
import { InvalidRoutineCapabilityError, RoutineCapabilities } from './routineCapability.js'
import { CanvasCapabilities, InvalidCanvasCapabilityError } from './canvasCapability.js'
import { CanvasPictures } from './canvasPictures.js'
import { CANVAS_TOOL_NAMES, type CanvasToolName } from './canvasTool.js'
import { InvalidWorkCapabilityError, WorkCapabilities } from './workCapability.js'
import {
  ROUTINE_TOOL_NAMES,
  RoutineToolCancelInputSchema,
  RoutineToolSaveInputSchema,
  type RoutineToolName,
} from './routineTool.js'
import {
  InvalidSkillCapabilityError,
  readableSkillBundleLoader,
  SkillCapabilities,
} from './skillCapability.js'
import {
  CHAT_TITLE_FALLBACK_MODEL,
  chatTitleAttempts,
  createChatTitleGenerator,
  generateFallbackChatTitle,
} from './chatTitle.js'
import {
  CHAT_SUMMARY_FALLBACK_MODEL,
  CHAT_SUMMARY_MODEL,
  ChatSummaryTooLong,
  createChatSummaryGenerator,
  createChatSummaryUpdater,
  generateFallbackChatSummary,
} from './chatSummary.js'
import {
  resolveEffectMode,
  resolveAllowedOrigins,
  resolveAuthConfig,
  resolveDelegationCap,
  resolveWakeCap,
  resolveListenHost,
  resolveMyMindConfig,
  resolveRelayLimits,
  resolveRoutinesMode,
  resolveStoreConfig,
  resolveUnauthenticatedBind,
  resolveRemindersMode,
  resolveVaultDir,
  vaultDirPinned,
} from './config.js'
import { ROUTINE_TICK_INTERVAL_MS, tickRoutines, recoverFinishedRoutines, purgeEndedRoutines, resumeRoutine } from './routineScheduler.js'
import { tickUsageContinuations, type UsageLimitDriver } from './usageContinuation.js'
import { createNoteEditor } from './noteEdit.js'
import { ScratchLifecycle } from './scratch.js'
import {
  createEffectReviewDriver,
  createChatSummaryDriver,
  createChatTitleDriver,
  createChatTitleFallbackDriver,
  createMemoryWriterDriver,
  createDrivers,
  createGroupTurnRouterDriver,
} from './drivers/index.js'
import { rekeyAcross } from './capabilityRekey.js'
import { TurnIdleGate } from './drivers/turnTimers.js'
import { createTypesafeRuntimeSelector } from './drivers/typesafeRuntime.js'
import { createAutoRulesFile } from './autoRules.js'
import { createTypesafeMemoryRanker } from './drivers/typesafeMemory.js'
import { createExternalLinkOpener } from './externalLinks.js'
import { createExternalFileOpener } from './externalFiles.js'
import { ARTIFACT_BROKER_CAPABILITY_ENV, artifactMcpAttachment } from './mcp/artifactAttachment.js'
import { artifactMcpServer } from './mcp/artifactServer.js'
import { reconcileComposioServer, retryComposioInBackground } from './mcp/composioRegistration.js'
import { COMPOSIO_API_KEY_ENV, COMPOSIO_MCP_NAME, COMPOSIO_RECOVERY_DESCRIPTION, composioApiKeyEnv } from './mcp/composioAttachment.js'
import { fetchComposioCatalog } from './mcp/composioCatalog.js'
import { ComposioKey } from './composioKey.js'
import { probeMcpServer } from './mcp/probe.js'
import { BROWSER_BROKER_CAPABILITY_ENV, browserMcpAttachment } from './mcp/browserAttachment.js'
import { browserMcpServer } from './mcp/browserServer.js'
import { effectCapabilityEnvKey, effectProxyAttachment, effectProxyUpstream, needsProxyProcess, proxySecretEnv } from './mcp/effectProxyAttachment.js'
import { StdioPool, sharesStdioProcess, stdioConnectorEndpoint, turnConnectorEndpoint } from './mcp/stdioPool.js'
import { HttpConnector } from './mcp/httpConnector.js'
import { McpHttpHost, connectorEndpoint, type McpEndpoint } from './mcp/httpHost.js'
import { RowListings } from './mcp/listings.js'
import { USER_INPUT_CAPABILITY_ENV, askModeFor, interactionMcpAttachment } from './mcp/interactionAttachment.js'
import { interactionMcpServer } from './mcp/interactionServer.js'
import { answerInstructionsCall, answerInstructionsOffer } from './botInterview.js'
import { FileDeliveryError } from './fileDelivery.js'
import { ReactionRefusal } from './reactions.js'
import { ROUTINE_BROKER_CAPABILITY_ENV, routineMcpAttachment } from './mcp/routineAttachment.js'
import { routineMcpServer } from './mcp/routineServer.js'
import { CANVAS_BROKER_CAPABILITY_ENV, canvasMcpAttachment } from './mcp/canvasAttachment.js'
import { canvasMcpServer } from './mcp/canvasServer.js'
import { WORK_BROKER_CAPABILITY_ENV, workMcpAttachment } from './mcp/workAttachment.js'
import { workMcpServer } from './mcp/workServer.js'
import { SKILL_READER_CAPABILITY_ENV, skillMcpAttachment } from './mcp/skillAttachment.js'
import { skillMcpServer } from './mcp/skillServer.js'
import { reconcileFigmaServer } from './mcp/figmaRegistration.js'
import { reconcileMailServers } from './mcp/mailRegistration.js'
import { reconcileCalendarServer } from './mcp/calendarRegistration.js'
import { reconcileRemindersServer } from './mcp/remindersRegistration.js'
import { reconcileCodexComputerServer } from './mcp/codexComputerRegistration.js'
import { CODEX_COMPUTER_MCP_NAME } from './computerPolicy.js'
import { addEmbeddedComputer, embeddedComputerDraft, embeddedComputerLaunch } from './mcp/computerAttachment.js'
import { PAPER_MCP_NAME, isPaperDesktop } from './mcp/paperAttachment.js'
import { createPaperListing, createPaperWaker, paperEndpoint, paperListening, startPaper } from './mcp/paperOnDemand.js'
import { probePaperRow, reconcilePaperServer } from './mcp/paperRegistration.js'
import { memoryRoot, memoryDirPinned, memoryTargetNotice, resolveMemoryTarget } from './memoryTarget.js'
import { ensureMemoryFolder } from './memoryScaffold.js'
import { validateRepoPath } from './repo.js'
import { createMemoryWriter, MEMORY_WRITER_FALLBACK_MODEL, MEMORY_WRITER_MODEL } from './memoryWriter.js'
import { REPLY_PREDICTION_MODEL } from './composerPrediction.js'
import { QuickAsks, thisMacOnly } from './quickAsk.js'
import { ReplyPredictions } from './replyPredictions.js'
import { createLinkTitles } from './linkTitles.js'
import { liveAttempts, type SideAttempt } from './sideAttempts.js'
import { checkoutServerDir, hasCheckoutServerDir, readBuildInfo, SERVER_ROOT, serverFile } from './serverRoot.js'
import { createMemoryCompressor, MEMORY_COMPRESS_INTERVAL_MS } from './memoryCompress.js'
import {
  MEMORY_TRACE_FALLBACK_MODEL,
  MEMORY_TRACE_MODEL,
  createMemoryTraceGenerator,
  generateFallbackMemoryTrace,
} from './memoryTrace.js'
import {
  GROUP_TURN_ROUTER_FALLBACK_MODEL,
  GROUP_TURN_ROUTER_MODEL,
  createGroupTurnRouter,
  fallbackGroupTurnRoute,
  type RouteGroupTurn,
} from './groupTurnRouter.js'
import { readWorkflowSuggestions } from './workflowSuggestions.js'
import { createMyMindClient, MYMIND_THUMBNAIL_PREFIX, type MyMindClient } from './mymind.js'
import { dataPaths } from './paths.js'
import { ProviderUsageService } from './providerUsage.js'
import { createRateLoader } from './usageRates.js'
import { createMockDriver, mockAntigravityUsage, mockProviderUsage } from './drivers/mockDriver.js'
import { ProviderUpdateService } from './providerUpdates.js'
import { connectedUsage } from '@manor/client-runtime/usage'
import { mockProviders } from './mockProviders.js'
import { ProviderConnectionService } from './providerConnections.js'
import { createListedModels } from './listedModels.js'
import { ProviderUsageHistory } from './providerUsageHistory.js'
import { createDesktopPresence } from './desktopPresence.js'
import { createPushNotifier } from './pushNotifications.js'
import { ManorService } from './service.js'
import { SETTLE_SWEEP_INTERVAL_MS, sweepIdleChats } from './settleSweep.js'
import { SPIKE_SWEEP_INTERVAL_MS, stopUnregisteredSpikes, sweepSpikes } from './spikeSweep.js'
import { defaultSkillRoots, discoverSkills } from './skills/discovery.js'
import { readSkillUsage, recordSkillUsage } from './skills/usage.js'
import { createChatMedia } from './chatMedia.js'
import { createRemoteImages } from './remoteImages.js'
import { createStaticHandler } from './static.js'
import { createStore } from './stores/index.js'
import { claimDatabaseOwner } from './stores/sqliteDatabase.js'
import { sweepUnterminatedTurns } from './turnSweep.js'
import { SubagentRefusal } from './subagents.js'
import { openVault, type Vault } from './vault.js'
import { createVaultMedia } from './vaultMedia.js'
import { createRepoIconMedia } from './repoIcons.js'
import { createSystemInfo, folderStates } from './systemInfo.js'
import { createKeepAwake } from './keepAwake.js'
import { createAppIcons } from './appIcons.js'
import { createMachineBreakdown } from './machineBreakdown.js'
import { createMachineLoad, machineReadings } from './machineLoad.js'
import { createSimulatorHost, liveSimulatorDeps, type SimulatorHost } from './simulator.js'
import { createSimulatorProxy } from './simulatorProxy.js'
import { RemindersSource, remindersBinaries } from './reminders.js'
import { OPEN_LOOPS_LIST, OPEN_LOOPS_POLL_MS, OpenLoopsSync } from './openLoopsSync.js'
import { WORK_TOOL_INPUTS, WORK_TOOL_NAME, isWorkToolName, type WorkToolCall } from './workTool.js'
import {
  createWorkOutcomeGenerator,
  generateFallbackWorkOutcome,
  WORK_OUTCOME_FALLBACK_MODEL,
  WORK_OUTCOME_MODEL,
} from './workOutcome.js'
import { COMMIT_MESSAGE_FALLBACK_MODEL, COMMIT_MESSAGE_MODEL, createCommitMessageWriter } from './commitMessage.js'
import { isNonArrayRecord } from './isRecord.js'

const PORT = Number(process.env.MANOR_PORT ?? 8787)
const WS_PATH = '/ws'
/** Protocol ping. A connection that misses one whole round is hung up on. */
const PING_INTERVAL_MS = 30_000
/** App-level proof of life, so the client can measure silence rather than trust TCP. */
const HEARTBEAT_INTERVAL_MS = 20_000

let databaseOwner: ReturnType<typeof claimDatabaseOwner> | undefined

async function main(): Promise<void> {
  // Until startup finishes, retain immediate termination after recording the signal.
  let shutdown: (signal: 'SIGTERM' | 'SIGINT') => void | Promise<void> = (signal) => {
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  let shuttingDown = false
  const stop = (signal: 'SIGTERM' | 'SIGINT') => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[manor] ${new Date().toISOString()} stopping pid=${process.pid} signal=${signal} uptime=${process.uptime().toFixed(3)}s`)
    void shutdown(signal)
  }
  process.once('SIGTERM', () => { stop('SIGTERM') })
  process.once('SIGINT', () => { stop('SIGINT') })
  const built = readBuildInfo()
  let commit = built?.commit ?? 'unknown'
  const mode = built === undefined ? 'source' : 'built'
  if (commit === 'unknown') try {
    commit = execFileSync(gitBinary(), ['rev-parse', 'HEAD'], {
      cwd: path.resolve(SERVER_ROOT, '..', '..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1_000,
    }).trim()
  } catch {
    // A packaged server may have no git checkout or git executable.
  }
  console.log(`[manor] ${new Date().toISOString()} starting pid=${process.pid} ppid=${process.ppid} commit=${commit} mode=${mode}`)
  if (built !== undefined && built.commit !== 'unknown' && hasCheckoutServerDir()) {
    try {
      const head = execFileSync(gitBinary(), ['rev-parse', 'HEAD'], {
        cwd: path.resolve(checkoutServerDir(), '..', '..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1_000,
      }).trim()
      if (head !== '' && head !== built.commit) {
        console.warn(`[manor] server bundle commit ${built.commit.slice(0, 7)} differs from checkout HEAD ${head.slice(0, 7)}; rebuild with pnpm stable:restart`)
      }
    } catch {
      // Git unavailable; startup continues without a freshness check.
    }
  }
  const resolved = resolveStoreConfig(process.env)
  if (!resolved.ok) {
    console.error(`[manor] ${resolved.message}`)
    process.exit(1)
  }

  const auth = resolveAuthConfig(process.env, resolved.config)
  if (!auth.ok) {
    console.error(`[manor] ${auth.message}`)
    process.exit(1)
  }

  const host = resolveListenHost(process.env)
  const bind = resolveUnauthenticatedBind(process.env, auth.config, host)
  if (!bind.ok) {
    console.error(`[manor] ${bind.message}`)
    process.exit(1)
  }

  const delegation = resolveDelegationCap(process.env)
  if (!delegation.ok) {
    console.error(`[manor] ${delegation.message}`)
    process.exit(1)
  }

  const wakes = resolveWakeCap(process.env)
  if (!wakes.ok) {
    console.error(`[manor] ${wakes.message}`)
    process.exit(1)
  }

  const relayLimits = resolveRelayLimits(process.env)
  if (!relayLimits.ok) {
    console.error(`[manor] ${relayLimits.message}`)
    process.exit(1)
  }

  const routines = resolveRoutinesMode(process.env)
  if (!routines.ok) {
    console.error(`[manor] ${routines.message}`)
    process.exit(1)
  }

  const origins = resolveAllowedOrigins(process.env)
  if (!origins.ok) {
    console.error(`[manor] ${origins.message}`)
    process.exit(1)
  }

  const mymindConfig = resolveMyMindConfig(process.env)
  if (!mymindConfig.ok) {
    console.warn(`[manor] ${mymindConfig.message} Artifacts will stay unavailable.`)
  }
  const mymind = !mymindConfig.ok || mymindConfig.config === undefined
    ? undefined
    : createMyMindClient(mymindConfig.config)

  const paths = dataPaths(undefined, { ephemeral: resolved.config.kind === 'memory' })
  const scratch = new ScratchLifecycle(paths.scratch)
  // Module-held, so the claim lives exactly as long as this process.
  if (resolved.config.kind === 'sqlite') databaseOwner = claimDatabaseOwner(resolved.config.filename)
  // The desktop app that started this server waits for it, and would otherwise take a long
  // update for a server that hangs, and stop it. Nobody listens when launchd started it.
  const tellDesktop = (note: { manorStart: 'updating' } | { manorStart: 'failed'; message: string }) => {
    if (process.connected) process.send?.(note)
  }
  let store: ReturnType<typeof createStore>
  try {
    store = createStore(resolved.config, {
      onUpdate: () => {
        console.log('[manor] updating the database for this version, which can take a few minutes')
        tellDesktop({ manorStart: 'updating' })
      },
    })
  } catch (error) {
    tellDesktop({ manorStart: 'failed', message: error instanceof Error ? error.message : String(error) })
    throw error
  }
  if (store.db === undefined) throw new Error('The store has no database for paired devices')
  const devices = new PairedDevices(store.db)
  // The desktop shell on this Mac reads this key from the data directory; other devices pair.
  const localAccessToken = auth.config.mode === 'on' ? ensureLocalAccessToken(paths.localAccessToken) : undefined
  // One cell for the household, read through `bots` by the service, the orchestrator
  // and the drivers. Nothing captures the list itself, so a persona saved from
  // the UI is live on the next turn instead of after the next restart.
  let roster = await store.loadRoster()
  const bots = () => roster
  // Fed by the desktop shell's socket; a plain browser or the phone never reports, so
  // without a shell every push goes out as before.
  const presence = createDesktopPresence()
  const push = createPushNotifier({ store, bots, presence, limitOf: (token) => devices.scopeOfPushToken(token)?.botId })
  if (roster.length === 0) console.warn('[manor] the roster is empty: no persona can be mentioned')

  // Same live-cell shape as the roster, for the same reason: a server registered from
  // the UI applies to the next turn instead of after the next restart.
  let registry = await store.listMcpServers()
  const mcpServers = () => registry
  registry = await reconcileMailServers(store, registry)
  registry = await reconcileCalendarServer(store, registry)
  registry = await reconcileRemindersServer(store, registry)
  registry = await reconcileCodexComputerServer(store, registry)
  registry = await reconcileFigmaServer(store, registry)
  registry = await reconcilePaperServer(store, registry)
  registry = await reconcileComposioServer(store, registry)

  // Imported skills are owned database copies. Discovery remains a fresh local scan
  // only when the Skills screen asks for candidates, so a missing provider folder is
  // an empty import list rather than startup failure.
  let skillRegistry = await store.listSkills()
  const skills = () => skillRegistry
  const skillRoots = defaultSkillRoots(homedir())
  const skillUsagePath = paths.skillUsage

  // Rows imported before bundles existed have their owned SKILL.md but no supporting
  // files. Upgrade those once from the same source folder. A later local edit does
  // not silently mutate Manor's copy; re-import remains an explicit action.
  const textOnly = skillRegistry.filter((skill) => skill.bundleRevision === undefined)
  if (textOnly.length > 0) {
    try {
      const discovered = await discoverSkills(skillRoots)
      let upgraded = 0
      let failed = 0
      for (const existing of textOnly) {
        const found = discovered.find(({ skill }) => skill.id === existing.id)
        if (found === undefined) continue
        const sources = [...new Set([...existing.sources, ...found.skill.sources])]
        try {
          await store.saveSkill({ ...found.skill, sources }, found.files)
          upgraded += 1
        } catch {
          failed += 1
        }
      }
      if (upgraded > 0) {
        skillRegistry = await store.listSkills()
        console.log(`[manor] upgraded ${upgraded} imported ${upgraded === 1 ? 'skill' : 'skills'} to owned bundles`)
      }
      if (failed > 0) console.warn(`[manor] ${failed} imported skill ${failed === 1 ? 'bundle' : 'bundles'} could not be upgraded`)
    } catch (error) {
      // Text-only imports remain usable. Their support files are unavailable until a
      // later restart succeeds, which is safer than taking all of Manor down.
      console.warn('[manor] imported skill bundles could not be upgraded', error)
    }
  }

  const forceMock = process.env.MANOR_DRIVER === 'mock'
  const autoRules = createAutoRulesFile()
  // Side jobs (titles, summaries, the daily log) keep the providers they prefer, as
  // long as those can answer, and fall through to any other signed-in provider. Claude
  // and Codex have their own capped side runtimes; Grok answers through the
  // main driver on its default model. Read at job time, long after startup wired
  // the drivers and the connection service below.
  const side = (preferred: Parameters<typeof liveAttempts>[0]): Iterable<SideAttempt> => liveAttempts(
    preferred,
    () => providerConnections.usable(),
    (provider) => {
      if (provider !== 'grok') return undefined
      const driver = drivers.byProvider[provider]
      const model = defaultModel(provider)
      return driver === undefined || model === undefined ? undefined : { driver, runtime: provider, model }
    },
  )
  const titleDrivers: Partial<Record<BotConfig['driver'], Driver>> = {
    claude: createChatTitleFallbackDriver(bots),
    codex: createChatTitleDriver(bots),
  }
  const generateTitle = forceMock
    ? generateFallbackChatTitle
    : createChatTitleGenerator({
        // The settings are read per title, so a new pick counts from the next one.
        attempts: side(() => chatTitleAttempts(
          service.currentSettings(),
          (runtime) => titleDrivers[runtime] ?? (runtime === 'grok' ? drivers.byProvider.grok : undefined),
        )),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, attempt) =>
          console.warn(`[manor] chat title generation failed on ${attempt.model}`),
      })
  const generateSummary = forceMock
    ? generateFallbackChatSummary
    : createChatSummaryGenerator({
        attempts: side([
          { driver: createChatSummaryDriver(bots), runtime: 'codex', model: CHAT_SUMMARY_MODEL },
          {
            driver: createChatTitleFallbackDriver(bots),
            runtime: 'claude',
            model: CHAT_SUMMARY_FALLBACK_MODEL,
          },
        ]),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (error, attempt) =>
          console.warn(`[manor] chat summary generation failed on ${attempt.model}${
            error instanceof ChatSummaryTooLong ? ': still over the limit after one retry, so no other provider is tried' : ''
          }`),
      })
  const advanceChatSummary = createChatSummaryUpdater({
    store,
    bots,
    generate: generateSummary,
    onError: () => console.warn('[manor] could not advance a chat summary'),
  })
  const routeGroupTurn: RouteGroupTurn = forceMock
    ? (input) => Promise.resolve(fallbackGroupTurnRoute(input))
    : createGroupTurnRouter({
        attempts: side([
          { driver: createGroupTurnRouterDriver(bots), runtime: 'codex', model: GROUP_TURN_ROUTER_MODEL },
          {
            driver: createChatTitleFallbackDriver(bots),
            runtime: 'claude',
            model: GROUP_TURN_ROUTER_FALLBACK_MODEL,
          },
        ]),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, attempt) =>
          console.warn(`[manor] group turn routing failed on ${attempt.model}`),
      })
  const rankStructuredMemory = forceMock ? undefined : createTypesafeMemoryRanker(process.env.TYPESAFE_API_KEY)
  const generateMemoryTrace = forceMock
    ? generateFallbackMemoryTrace
    : createMemoryTraceGenerator({
        attempts: side([
          { driver: createChatSummaryDriver(bots), runtime: 'codex', model: MEMORY_TRACE_MODEL },
          {
            driver: createChatTitleFallbackDriver(bots),
            runtime: 'claude',
            model: MEMORY_TRACE_FALLBACK_MODEL,
          },
        ]),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, attempt) =>
          console.warn(`[manor] memory trace generation failed on ${attempt.model}`),
      })
  const generateWorkOutcome = forceMock
    ? generateFallbackWorkOutcome
    : createWorkOutcomeGenerator({
        attempts: side([
          { driver: createChatTitleFallbackDriver(bots), runtime: 'claude', model: WORK_OUTCOME_MODEL },
          { driver: createChatSummaryDriver(bots), runtime: 'codex', model: WORK_OUTCOME_FALLBACK_MODEL },
        ]),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, model) => console.warn(`[manor] Session outcome generation failed on ${model}`),
      })
  const writeCommitMessage = forceMock
    ? undefined
    : createCommitMessageWriter({
        attempts: side([
          { driver: createChatTitleFallbackDriver(bots), runtime: 'claude', model: COMMIT_MESSAGE_MODEL },
          { driver: createChatSummaryDriver(bots), runtime: 'codex', model: COMMIT_MESSAGE_FALLBACK_MODEL },
        ]),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, model) => console.warn(`[manor] Commit message generation failed on ${model}`),
      })
  // Which branch of the user's daily-log rule the personas follow, said out loud so it
  // is a setting the user can read rather than behaviour they have to infer from a chat.
  // Folders picked in Settings apply at the next start, and such a pick wins over the
  // environment variable. Said out loud, or a variable that no longer decides looks broken.
  const savedFolders = await store.getHouseSettings()
  const memoryTarget = resolveMemoryTarget(process.env, homedir(), savedFolders.memoryDir, savedFolders.memoryDirChosen)
  console.log(memoryTargetNotice(memoryTarget))
  if (savedFolders.memoryDirChosen && memoryDirPinned(process.env)) console.log('[manor] MANOR_MEMORY_DIR is set, but the memory folder picked in Settings is used')
  if (savedFolders.knowledgeDirChosen && vaultDirPinned(process.env)) console.log('[manor] MANOR_VAULT_DIR is set, but the Knowledge folder picked in Settings is used')
  // A new install gets starter files; a folder that already holds anything is left alone.
  const memoryFolder = memoryRoot(memoryTarget)
  if (memoryFolder !== undefined) {
    const created = await ensureMemoryFolder(memoryFolder).catch((error: unknown) => {
      console.warn(`[manor] could not prepare the memory folder ${memoryFolder}`, error)
      return false
    })
    if (created) console.log(`[manor] started a new memory folder at ${memoryFolder}`)
  }
  // A session without a project works in the memory system: the home room's folder is
  // the memory folder. Nothing is stored for it, so a moved memory folder is followed.
  const homeFolder = memoryFolder === undefined ? undefined : await validateRepoPath(memoryFolder)
  const homeFolders = homeFolder?.ok === true ? [homeFolder.path] : []
  if (homeFolder?.ok === false) console.warn(`[manor] sessions without a project have no folder this run: ${homeFolder.message}`)
  await store.setHomeFolders(homeFolders)
  const memoryAttempts = side([
    { driver: createMemoryWriterDriver(bots), runtime: 'claude', model: MEMORY_WRITER_MODEL },
    { driver: createChatSummaryDriver(bots), runtime: 'codex', model: MEMORY_WRITER_FALLBACK_MODEL },
  ])
  const writeDailyLog = forceMock
    ? undefined
    : createMemoryWriter({
        attempts: memoryAttempts,
        dailyDir: memoryTarget.dailyDir,
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
        onError: (_error, attempt) => console.warn(`[manor] daily log writer failed on ${attempt.model}`),
      })
  // Old days of the daily log become long-term memory, in a folder that has the file.
  const compressMemory = forceMock || memoryFolder === undefined
    ? undefined
    : createMemoryCompressor({
        root: memoryFolder,
        // Asked fresh: at startup no client has connected yet, so nothing was probed.
        attempts: async () => {
          await providerConnections.checkQuick()
          return memoryAttempts
        },
        ensureScratchDir: (threadId) => scratch.ensure(threadId),
        onError: (_error, attempt) => console.warn(`[manor] memory compression failed on ${attempt.model}`),
      })
  const suggestionsPath = path.resolve(memoryTarget.dailyDir, '..', 'skill-candidates.md')

  // The current Chrome app is only a local shell. Advertise Dia only when it is
  // installed on this Mac; the VPS and every other host keep normal web links.
  const externalLinks = createExternalLinkOpener()
  const externalFiles = createExternalFileOpener()

  // Apple Reminders lives on this Mac. The CLIs are looked up again on every read, so
  // RemCTL installed beside remindctl needs no restart; with neither there is no door.
  // A mock run only sees a CLI in its own HOME, so it can never read the real list.
  const findReminderClis = () => remindersBinaries(undefined, undefined, forceMock)
  const foundReminderClis = findReminderClis()
  const remindersMode = resolveRemindersMode(process.env, forceMock)
  if (!remindersMode.ok) {
    console.error(`[manor] ${remindersMode.message}`)
    process.exit(1)
  }
  const remindersSource = remindersMode.on && process.platform === 'darwin' &&
    (foundReminderClis.remctl !== undefined || foundReminderClis.remindctl !== undefined)
    ? new RemindersSource({ binaries: findReminderClis })
    : undefined
  // The open-loops ledger and its Reminders list, kept in step both ways. Only where
  // the folder has a ledger, and never on a mock run, which must not touch a real list.
  const openLoopsLedger = memoryFolder === undefined ? undefined : path.join(memoryFolder, 'memory', 'open-loops.md')
  const openLoops = remindersSource !== undefined && !forceMock && openLoopsLedger !== undefined && existsSync(openLoopsLedger)
    ? new OpenLoopsSync({
      source: remindersSource,
      ledgerPath: openLoopsLedger,
      statePath: paths.openLoopsSync,
    })
    : undefined
  // An unusable path is loud but never fatal, and that is the one place this setting
  // deliberately breaks the house rule that a bad setting kills the process. The
  // store and the delegation cap are fatal because a server that runs without them
  // looks exactly like one that has them; a missing vault announces itself twice
  // over, in this line and in the tab that is not on screen.
  const vaultDir = resolveVaultDir(process.env, homedir(), savedFolders.knowledgeDir, savedFolders.knowledgeDirChosen)
  let vault: Vault | undefined
  if (!vaultDir.ok) {
    console.warn(`[manor] ${vaultDir.message}`)
  } else {
    // Only the default folder is created. One the user named and that is not there
    // is a mistake to hear about, not a folder to invent.
    if (vaultDir.source === 'default') await mkdir(vaultDir.dir, { recursive: true }).catch(() => undefined)
    const opened = await openVault(vaultDir.dir)
    if (opened.ok) {
      vault = opened.vault
      console.log(`[manor] vault "${vault.name}" is open for reading and writing`)
    } else {
      // Loud, because a vault that was configured and did not load is a mistake to
      // fix, not a state to discover by finding a tab that is missing.
      console.warn(`[manor] ${opened.message} Running without the Knowledge tab.`)
    }
  }

  // Before anything can connect. The previous process may have been killed mid-turn,
  // and a turn that ends without a terminal event is one the transcript otherwise
  // renders as quietly finished. Failing here must not keep the server down: a chat
  // missing an explanation is worse than the chat, but not worse than no Manor.
  const bootInputs = new Map<string, Extract<ThreadEvent, { type: 'user_message' }>[]>()
  await sweepUnterminatedTurns({
    store,
    bots: roster,
    onRecoveryInputs: (chatId, events) => bootInputs.set(chatId, [...events]),
    onSwept: (count) =>
      console.warn(`[manor] closed ${count} ${count === 1 ? 'turn' : 'turns'} left hanging by a previous run`),
  }).catch((error: unknown) => {
    bootInputs.clear()
    console.error('[manor] could not close hanging turns', error)
  })

  const clients = new Set<WebSocket>()
  const browser = new BrowserBroker()
  const browserCapabilities = new BrowserCapabilities()
  const browserBrokerUrl = `http://127.0.0.1:${PORT}/internal/browser-tool`
  const artifactBrokerUrl = `http://127.0.0.1:${PORT}/internal/artifact-tool`
  const userInputBrokerUrl = `http://127.0.0.1:${PORT}/internal/user-input`
  const effectBrokerUrl = `http://127.0.0.1:${PORT}/internal/effect-approval`
  const computerStopUrl = `http://127.0.0.1:${PORT}/internal/computer-stop`
  const routineBrokerUrl = `http://127.0.0.1:${PORT}/internal/routine-tool`
  const canvasBrokerUrl = `http://127.0.0.1:${PORT}/internal/canvas-tool`
  const workBrokerUrl = `http://127.0.0.1:${PORT}/internal/work-tool`
  const skillBrokerUrl = `http://127.0.0.1:${PORT}/internal/skill-file`
  // Manor's own MCP servers and its HTTP connectors answer here, so a turn spawns none of them.
  const mcpHost = new McpHttpHost(`http://127.0.0.1:${PORT}`)
  // The mock driver speaks no MCP: it reads each built-in's broker flags and posts to the
  // broker itself, so under it the built-ins stay flag carriers with no command.
  const serveBuiltIn: McpHttpHost['serveBuiltIn'] = forceMock
    ? (attached) => attached
    : (attached, capabilityEnv, create, turnId) => mcpHost.serveBuiltIn(attached, capabilityEnv, create, turnId)
  // Runs the stdio connectors, so a turn starts no proxy process beside them.
  const stdioPool = new StdioPool()
  // What each remote connector last listed. A save, Test, removal or new Composio connection clears it.
  const httpListings = new RowListings()
  const paper = {
    listening: paperListening,
    wake: createPaperWaker({ listening: paperListening, start: startPaper }),
    listing: createPaperListing(paths.paperListing),
  }
  const artifactCapabilities = new ArtifactCapabilities()
  const artifactBroker = mymind === undefined ? undefined : new ArtifactBroker(mymind)
  const userInputCapabilities = new UserInputCapabilities()
  // Computer use needs the desktop host socket that registered the Escape stop.
  const desktopLease = new DesktopLease<{ send(payload: string): void }>({
    nameOf: (botId) => roster.find((bot) => bot.id === botId)?.name ?? 'another bot',
    onArmed: (host, armed, arm) => host.send(JSON.stringify({
      type: 'computer_stop_armed', armed,
      ...(arm === undefined ? {} : { armId: arm.armId, stopToken: arm.stopToken, stopUrl: computerStopUrl }),
    } satisfies ServerMessage)),
  })
  const effectCapabilities = new EffectCapabilities(desktopLease)
  const routineCapabilities = new RoutineCapabilities()
  const canvasCapabilities = new CanvasCapabilities()
  const canvasPictures = new CanvasPictures()
  const workCapabilities = new WorkCapabilities()
  const skillCapabilities = new SkillCapabilities(readableSkillBundleLoader(
    (skillId) => store.loadSkillBundle(skillId),
    (skillId) => skills().find((skill) => skill.id === skillId && skill.bundleRevision === undefined),
  ))
  const idleGate = new TurnIdleGate()
  let service: ManorService
  // Created before the drafts and the cards: drafts send through it and wait on its cards.
  const composio = forceMock ? mockComposio() : undefined
  let composioMarketplace: ComposioMarketplace | undefined
  const composioPorts = composio?.ports ?? liveComposioMarketplacePorts(() => mcpServers())
  const composioOutbound = composio?.outbound ?? liveComposioOutbound()
  // The spike sends only through its mock Composio: no host mailbox or Slack session is read.
  const outboundSend = forceMock ? createMockOutboundSendPort(composioOutbound) : createOutboundSendPort(composioOutbound)
  // The Mail door's mailbox, chosen like the send port: the spike reads an in-memory
  // fixture and keeps its cache in memory, so it never sees a real mailbox or its cache.
  const mailSource = forceMock ? new MailFixtureSource() : mailImapSourceFromEnv(process.env)
  const outboundDrafts = new OutboundDrafts({
    store,
    send: outboundSend,
    emit: (message) => send(message),
    connect: async (context, channel, inTime) => {
      if (!composioOutbound.available()) return undefined
      // Same alias rule as every Composio connect: a send account is always the personal one.
      const link = await composioPorts.createLink(channel, 'personal')
      // A link that came back after the bot's call gave up puts no card in the chat.
      if (!inTime()) return { status: 'failed', reason: 'connecting took too long' }
      return connectCards.request(context, { kind: 'composio', toolkit: channel, alias: 'personal', ...link })
    },
    threadReader: {
      read: (draft) => {
        if (draft.channel !== 'gmail') throw new Error('Full Slack thread context is not available yet.')
        return readMailThread(draft.thread?.threadId ?? '')
      },
    },
  })
  const interactions = new InteractionBroker({
    request: async (context, requestId, questions) => {
      const recorded = await service.recordUserInputRequest(
        context.chatId,
        context.botId,
        context.turnId,
        requestId,
        questions,
      )
      // The phone hears about a blocked turn now, not when it ends: it cannot end without them.
      if (recorded) void push.notifyAwaitingInput(context.chatId, context.botId, questions)
        .catch((error: unknown) => console.warn('[manor] could not push a waiting question', error))
      return recorded
    },
    response: (context, requestId, answers, fromPreference) => service.recordUserInputResponse(
      context.chatId,
      context.botId,
      context.turnId,
      requestId,
      answers,
      fromPreference,
    ),
    // Clients read Waiting from the directory, and a superseded card emits no event.
    superseded: () => void service.broadcastDirectory().catch(() => undefined),
  }, idleGate)
  const secretRequests = new SecretRequests({
    interactions,
    passwordPage: (context, login) => secretPasswordPage(browser, browserCapabilities.forTurn(context.turnId), login),
  })
  const connectCards = new ConnectCards({
    ...(composio !== undefined ? mockConnectCardPorts(undefined, composio.accountState) : liveConnectCardPorts(() => mcpServers())),
    recordRequest: (context, event) => service.recordConnectRequest(context, event),
    appendStatus: (chatId, event) => service.recordConnectStatus(chatId, event),
    loadEvents: (chatId) => store.loadEvents(chatId),
    hold: (chatId, botId) => idleGate.hold(chatId, botId),
    release: (chatId, botId) => idleGate.release(chatId, botId),
    // The same refresh Test runs, so a row registered before its login learns its tools.
    afterLogin: (serverId) => service.handle({ type: 'verify_mcp_server', serverId }, () => undefined),
    afterComposioConnect: async () => {
      await composioMarketplace?.settleAccounts()
      // A recovery session exists only until personal Gmail is back; the Test path restores the full one.
      const row = registry.find((server) => server.name === COMPOSIO_MCP_NAME)
      if (row?.description === COMPOSIO_RECOVERY_DESCRIPTION) {
        await service.handle({ type: 'verify_mcp_server', serverId: row.id }, () => undefined)
        // That Test read the accounts before its session probe; a disconnect in between would
        // come back with it, so the marketplace reads once more and lands last.
        await composioMarketplace?.settleAccounts()
      }
    },
  })
  const effectMode = resolveEffectMode(process.env)
  const effects = new EffectBroker(interactions, effectMode === 'auto' && !forceMock
    ? createEffectReviewer({
        // Codex first, as before; Claude when Codex cannot answer. No stand-ins.
        attempts: liveAttempts(
          [
            { driver: createEffectReviewDriver(), ...EFFECT_REVIEW_RUNTIMES.codex },
            { driver: createChatTitleFallbackDriver(bots), ...EFFECT_REVIEW_RUNTIMES.claude },
          ],
          () => providerConnections.usable(),
          () => undefined,
        ),
        loadEvents: (chatId) => store.loadEvents(chatId),
        ensureScratchDir: (chatId) => scratch.ensure(chatId),
      })
    : undefined, effectMode === 'full-access')

  const vaultMedia = vault === undefined ? undefined : createVaultMedia({ vault })
  const chatMedia = createChatMedia({
    loadEvents: (chatId) => store.loadEvents(chatId),
    loadEvent: (chatId, eventId) => store.loadEvent(chatId, eventId),
    loadUserImageRefs: (chatId) => store.loadUserImageRefs(chatId),
    loadDocument: (chatId, documentId) => store.loadDocument(chatId, documentId),
  })
  // The mock driver's spike serves its test pictures from loopback; no real bot runs there.
  const remoteImages = createRemoteImages({ allowPrivateHosts: forceMock })
  // The mock driver's spike may link to its own loopback pages, as with its pictures.
  const linkTitles = createLinkTitles({ allowPrivateHosts: forceMock })
  const repoIconMedia = createRepoIconMedia({ getProject: (projectId) => store.getProject(projectId) })
  const forClient = (message: ServerMessage) => {
    remoteImages.observe(message)
    return chatMedia.forClient(repoIconMedia.forClient(message))
  }
  const directories = createDirectoryChannel()
  // A directory's waits are read as it goes out, not when its rows were loaded: a question
  // opened meanwhile may already be on the socket, and clients take an older list as the
  // question no longer holding its turn.
  const withLiveWaits = (directory: Extract<ServerMessage, { type: 'directory' }>) =>
    ({ ...directory, awaitingInput: interactions.pendingAsks() })
  // Sockets of devices limited to one bot: null until their DM is known, and they hear
  // nothing before. Each frame they get passes `scopeOutbound`, and never the directory
  // channel, whose patches are kept for the whole listing.
  const scopes = new Map<WebSocket, ScopedSocket | null>()
  const sendScoped = (client: WebSocket, scope: ScopedSocket, message: ServerMessage, direct: boolean) => {
    // Its bot was removed or moved to Sessions: the device keeps nothing open. A new
    // connection is refused in `openScope` for the same reason.
    if (message.type === 'roster' && !message.bots.some((bot) => bot.id === scope.botId && bot.placement !== 'session')) {
      // Unscoped first, so a frame it sent before the close lands nowhere.
      scopes.set(client, null)
      client.close(1008, 'Its bot is unavailable')
      return
    }
    const allowed = scopeOutbound(scope, message, direct)
    if (allowed !== undefined) sendSocketPayload(client, JSON.stringify(allowed), socketKind(allowed))
  }
  /** The DM a limited device reaches, made on its first connection when its bot has none yet. */
  const openScope = async (limit: DeviceScope): Promise<ScopedSocket> => {
    const bot = roster.find((candidate) => candidate.id === limit.botId && candidate.placement !== 'session')
    if (bot === undefined) throw new Error('its bot no longer exists')
    const dm = await store.createChat({ kind: 'dm', memberIds: [bot.id], title: bot.name })
    // The owner's lists learn that someone else writes in it, and of a DM just made.
    if (await store.markChatShared(dm.id)) void service.broadcastDirectory().catch(() => undefined)
    return { botId: bot.id, chatId: dm.id, ...(limit.personName === undefined ? {} : { personName: limit.personName }), turns: new Set() }
  }
  const send = (message: ServerMessage) => {
    const outgoing = forClient(message)
    if (outgoing.type === 'directory') {
      const live = withLiveWaits(outgoing)
      for (const client of clients) {
        const scope = scopes.get(client)
        if (scope === undefined) sendSocketPayload(client, directories.payload(client, live))
        else if (scope !== null) sendScoped(client, scope, live, false)
      }
      return
    }
    const payload = JSON.stringify(outgoing)
    for (const client of clients) {
      const scope = scopes.get(client)
      if (scope === undefined) sendSocketPayload(client, payload, socketKind(message))
      else if (scope !== null) sendScoped(client, scope, outgoing, false)
    }
  }

  await outboundDrafts.reconcileStarted()

  const keepAwake = createKeepAwake()
  // A count over in-memory maps, so it runs at every moment the mode or the work may change.
  const syncKeepAwake = () => { keepAwake.sync(service.currentSettings().keepAwake, service.activeWork()) }
  const machineLoad = createMachineLoad({ readings: machineReadings(homedir()) })
  const appIcons = createAppIcons()
  const machineBreakdown = createMachineBreakdown({
    scratch: paths.scratch,
    worktrees: paths.worktrees,
    getChat: (chatId) => store.getChat(chatId),
    iconSrc: appIcons.src,
  })
  // The one simulator view, reached only through the signed proxy; see `simulatorProxy.ts`.
  let simulator: SimulatorHost | undefined
  const simulatorProxy = createSimulatorProxy({ hubPort: () => simulator?.hubPort(), allowedOrigins: origins.origins })
  /**
   * Everything the house says, plus one listener.
   *
   * A turn ending is the moment a subscription reading goes stale, and every turn
   * ends by announcing a terminal `turn_state` through here. Watching the outgoing
   * stream catches all three terminal paths by construction, where hooking the
   * orchestrator would mean finding them one at a time and missing the two that
   * are not the happy one.
   */
  const broadcast = (message: ServerMessage) => {
    send(message)
    // Every turn, a subagent child's included, starts and ends with a `turn_state`. A
    // child leaving its slot, live background work changing and a settings save each
    // send a directory or the settings, after the state they report has changed. The
    // heartbeat catches what none of those announce: a hold that died, or work that
    // ended without a message.
    if (message.type === 'turn_state' || message.type === 'directory' || message.type === 'house_settings' || message.type === 'heartbeat') syncKeepAwake()
    if (message.type === 'house_settings') simulator?.setEnabled(message.settings.simulator)
    if (!closeTerminalTurn(message, (turnId) => {
      interactions.closeTurn(turnId)
      secretRequests.closeTurn(turnId)
      userInputCapabilities.closeTurn(turnId)
      service.closeBotRelayTurn(turnId)
      service.subagents().closeTurn(turnId)
      effects.closeTurn(turnId)
      effectCapabilities.closeTurn(turnId)
      desktopLease.closeTurn(turnId)
      browserCapabilities.closeTurn(turnId)
      artifactCapabilities.closeTurn(turnId)
      routineCapabilities.closeTurn(turnId)
      canvasCapabilities.closeTurn(turnId)
      workCapabilities.closeTurn(turnId)
      mcpHost.closeTurn(turnId)
    })) return
    // A turn that ended into a live session still runs its background work; lists say so.
    if ((drivers.liveSessions.info(message.chatId, message.botId)?.running.length ?? 0) > 0) {
      void service.broadcastDirectory().catch(() => undefined)
    }
    // The turn says which provider it was actually spent on, because a chat can pin
    // one: reading the roster here would credit a subscription that never ran the
    // turn, and leave the one that did reading stale. No driver means the turn died
    // before it reached a CLI, so no reading went anywhere and there is nothing to
    // refresh — a roster fallback there would be a guess dressed as a measurement.
    const ran = message.driver
    if (ran === 'claude' || ran === 'codex' || ran === 'grok' || ran === 'antigravity') usage.noteTurnEnded(ran)
  }

  const antigravityModels = forceMock ? undefined : createListedModels('antigravity', { file: paths.antigravityModels, broadcast: send })
  const grokModels = forceMock ? undefined : createListedModels('grok', { file: paths.grokModels, broadcast: send })
  const drivers = createDrivers({
    bots,
    ...(antigravityModels === undefined ? {} : { antigravityModels }),
    ...(grokModels === undefined ? {} : { grokModels }),
    onAntigravityAccount: () => { void providerConnections.refresh('antigravity') },
    onAntigravitySpend: () => usage.noteSpending('antigravity'),
    forceMock,
    idleGate,
    onFailedToolCall: (toolCallId) => mcpHost.endCall(toolCallId),
    // Assigned below before any turn can start a live session.
    onLiveSession: (event) => service.onLiveSession(event),
    // A Codex turn attached to a live process takes over the capability tokens that
    // process was spawned with; Codex cannot swap a loaded thread's MCP servers.
    rekeyCapability: (from, to) => {
      const result = rekeyAcross([
        userInputCapabilities, browserCapabilities, artifactCapabilities, effectCapabilities,
        routineCapabilities, canvasCapabilities, workCapabilities, skillCapabilities,
      ], from, to)
      // The endpoint follows its capability, so the live process's header reaches this turn.
      if (result === 'rekeyed') mcpHost.rekey(from, to)
      return result
    },
    // The mock raises the real lease card through the production broker and stops at consent.
    ...(forceMock ? {
      mockDesktopCard: (capability: string, connector: string) => {
        const context = userInputCapabilities.take(capability)
        return effects.authorize({
          ...context,
          canApprove: context.canApprove === true,
          connector: { id: `mock_${connector}`, name: connector },
          tool: connector === CODEX_COMPUTER_MCP_NAME ? 'js' : 'click',
          effect: 'confirm_write',
          desktopLease: true,
        })
      },
    } : {}),
  })
  // The stage log exists only where real turns run, and so does the check that reads it.
  const prepWatch = forceMock || resolved.config.kind === 'memory' ? undefined : watchPrepRegression(paths.turnStages)
  void prepWatch?.refresh()
  const diagnostics = new RuntimeDiagnostics(prepWatch === undefined ? undefined : (line) => {
    // Best effort: a full disk or a missing folder must never touch a turn.
    void mkdir(path.dirname(paths.turnStages), { recursive: true })
      .then(() => appendFile(paths.turnStages, `${line}\n`, { mode: 0o600 }))
      .then(() => prepWatch.refresh())
      .catch(() => undefined)
  })
  const usage = new ProviderUsageService({
    // The mock has no subscription, so the spike gets a made-up reading for the
    // Limits view; diagnostics and updates still see no provider at all.
    drivers: forceMock
      ? {
          claude: { readProviderUsage: async () => mockProviderUsage('claude', Date.now()) },
          codex: { readProviderUsage: async () => mockProviderUsage('codex', Date.now()) },
          antigravity: { readProviderUsage: async () => mockAntigravityUsage(Date.now()) },
        }
      : drivers.byProvider,
    broadcast: (message) => {
      send(message)
      service.providerUsageRead()
    },
    history: new ProviderUsageHistory(store.db),
    onSubscription: (provider, subscription) => providerConnections.noteSubscription(provider, subscription),
  })
  const providerUpdates = new ProviderUpdateService({ drivers: drivers.byProvider, broadcast: send })
  const providerConnections = new ProviderConnectionService({
    drivers: forceMock && process.env.MANOR_MOCK_PROVIDERS === '1' ? mockProviders() : drivers.byProvider,
    broadcast: send,
    onAccountChange: (provider) => usage.refresh(provider),
  })
  const artifactMcp = artifactBroker === undefined
    ? undefined
    : (chatId: string, bot: BotConfig, turnId: string) => serveBuiltIn(artifactMcpAttachment(
        artifactBrokerUrl,
        artifactCapabilities.issue({ chatId, botId: bot.id, turnId }),
      ), ARTIFACT_BROKER_CAPABILITY_ENV, artifactMcpServer, turnId)

  composioMarketplace = new ComposioMarketplace({
    ports: composioPorts,
    openPage: (link, report) => connectCards.openPage(link, report),
    mcpServers,
    setMcpServers: (next) => {
      registry = [...next]
      httpListings.clear()
    },
    broadcast,
  })
  // The spike's key lives in memory beside its mock Composio, so a browser check can
  // remove it and enter another without a file or a real request.
  const mockKeyEnv: NodeJS.ProcessEnv = { [COMPOSIO_API_KEY_ENV]: 'ak_mock_spike_key' }
  const composioKey = new ComposioKey({
    env: composio === undefined ? process.env : mockKeyEnv,
    origin: composio === undefined ? envOrigin : () => undefined,
    ...(composio === undefined ? { file: DATA_ENV_FILE } : {}),
    validate: composio === undefined
      ? (key) => fetchComposioCatalog(key)
      : async (key) => {
          if (key.toLowerCase().includes('invalid')) throw new Error('Composio toolkit listing answered HTTP 401')
          return composio.ports.catalog()
        },
    started: async (apps) => {
      composioMarketplace?.reset(apps)
      if (composio === undefined) await service.reconcileComposio()
      // The reconcile never throws; a row it left unavailable is Composio not starting.
      const row = registry.find((server) => server.name === COMPOSIO_MCP_NAME)
      if (composio === undefined && row?.unavailable !== undefined) throw new Error(row.unavailable)
    },
    stopped: async () => {
      composioMarketplace?.reset()
      if (composio === undefined) await service.reconcileComposio()
    },
    broadcast,
  })
  // Warm, so the first Connectors visit after a restart does not wait on Composio's 1.4s catalogue.
  if (composio !== undefined || composioApiKeyEnv(process.env) !== undefined) {
    void composioMarketplace.catalog().catch((error: unknown) =>
      console.warn(`[manor] could not prefetch the Composio catalogue: ${error instanceof Error ? error.message : 'unknown error'}`))
  }

  // `update_mail_filter` is offered on every DM turn of the bot that reports new mail, so
  // the prompt prefix holds; only a turn the user's own message started may call it. Never a
  // routine fire, a wake or the report turn itself, whose input is mail written by others.
  const mailFilterBot = (botId: string, permissions?: { allowReact?: boolean }) =>
    permissions?.allowReact === true && service.mailFilter.botId() === botId
  service = new ManorService({
    sharesDm: (botId) => devices.list().some((device) => device.botId === botId),
    diagnostics,
    store,
    bots,
    setBots: (next) => {
      roster = [...next]
    },
    mcpServers,
    browserTargetContext: (chatId, bot) => browserTargetContext(browser, chatId, { id: bot.id, name: bot.name }),
    computerTargetReady: (turnId) => { desktopLease.admit(turnId) },
    browserTabsNote: (sessionId, bot) => browserTabsNote(browser, sessionId, { id: bot.id, name: bot.name }),
    providerUsage: () => connectedUsage(usage.message().perProvider, providerConnections.message().providers),
    // Only the server that runs unattended work waits out a usage limit, since only
    // its tick continues the turn after the reset. Elsewhere the stop stays a failure.
    ...(routines.on ? { usageLimitResetAt: (driver: UsageLimitDriver, now: number) => usage.limitResetAt(driver, now) } : {}),
    unavailableProviders: () => {
      const usable = providerConnections.usable()
      return providerConnections.message().providers.map((row) => row.provider).filter((provider) => !usable.includes(provider))
    },
    builtInMcp: (chatId, bot, turnId, canApprove, browserSession, canFillLogin) => serveBuiltIn(browserMcpAttachment(
      browserBrokerUrl,
      browserCapabilities.issue(
        chatId,
        { id: bot.id, name: bot.name },
        undefined,
        { turnId, canApprove, canFillLogin, sessionId: browserSession },
      ),
    ), BROWSER_BROKER_CAPABILITY_ENV, browserMcpServer, turnId),
    // Connectors run or are forwarded from here, each call through the same broker route
    // with the same capability on the same env key. Two rows still need a proxy process.
    guardMcp: (attached, context) => attached.map((registered) => {
      const item = embeddedComputerLaunch(registered)
      const secrets = proxySecretEnv(item)
      const inProcess = !needsProxyProcess(item)
      // A capability served here carries no secrets: the CLI holds the token and must not redeem them.
      const proxied = effectProxyAttachment(
        item,
        effectBrokerUrl,
        effectCapabilities.issue(context, item.server, undefined, inProcess ? {} : secrets),
      )
      if (!inProcess) return proxied
      const capabilityEnv = effectCapabilityEnvKey(item.server.id)
      const upstream = effectProxyUpstream(item)
      const serve = (endpoint: McpEndpoint, release?: () => void) => mcpHost.serve(proxied, capabilityEnv, endpoint, context.turnId, release)
      if (upstream.url !== undefined) {
        return serve(isPaperDesktop(item.server)
          ? paperEndpoint(upstream, effectBrokerUrl, secrets, paper)
          : connectorEndpoint(new HttpConnector(
              upstream, effectBrokerUrl, () => undefined, secrets, undefined, undefined, httpListings.of(item.server.id, [upstream, secrets]),
            )))
      }
      if (sharesStdioProcess(item)) return serve(stdioConnectorEndpoint(stdioPool.lease(item.server.id, upstream, secrets), effectBrokerUrl))
      const own = turnConnectorEndpoint(stdioPool.turn(item.server.id, upstream, secrets, context.cwd), effectBrokerUrl)
      return serve(own.endpoint, own.release)
    }),
    interactionMcp: (chatId, bot, turnId, allowAsk, permissions) => serveBuiltIn(interactionMcpAttachment(
      userInputBrokerUrl,
      userInputCapabilities.issue({
        chatId,
        botId: bot.id,
        turnId,
        canApprove: permissions?.canApprove ?? true,
        ...(permissions?.commandCwd === undefined ? {} : { commandCwd: permissions.commandCwd }),
        ...(permissions?.mayForward === true ? { mayForward: true as const } : {}),
        ...(permissions?.mayAnswer === true ? { mayAnswer: true as const } : {}),
        ...(permissions?.allowInstructions === true ? { mayWriteInstructions: true as const } : {}),
        ...(permissions?.allowInstructionsOffer === true ? { mayOfferInstructions: true as const } : {}),
        ...(allowAsk && permissions?.mayEditMailFilter === true && mailFilterBot(bot.id, permissions) ? { mayEditMailFilter: true as const } : {}),
        ...(permissions?.allowRelay === true && permissions.relay !== undefined
          ? { relay: permissions.relay }
          : {}),
      }),
      {
        allowAsk,
        allowSecret: permissions?.allowSecret ?? false,
        askMode: askModeFor(permissions?.driver ?? bot.driver),
        allowDraft: permissions?.allowDraft ?? true,
        allowRelay: permissions?.allowRelay ?? false,
        ...(permissions?.allowSubagents === true ? { subagents: service.subagentCatalog(bot.id, permissions?.driver ?? bot.driver) } : {}),
        allowDeliver: permissions?.allowDeliver ?? false,
        allowReact: permissions?.allowReact ?? false,
        allowGoal: permissions?.allowGoal ?? false,
        allowReview: permissions?.allowReview ?? false,
        allowProjectFiles: permissions?.allowProjectFiles ?? false,
        allowNotes: permissions?.allowNotes ?? false,
        allowSessionAnswer: permissions?.allowSessionAnswer ?? false,
        allowSessionForward: permissions?.allowSessionForward ?? false,
        allowProjectReport: permissions?.allowProjectReport ?? false,
        allowSessionStatus: permissions?.allowSessionStatus ?? false,
        allowInstructions: permissions?.allowInstructions ?? false,
        allowInstructionsOffer: permissions?.allowInstructionsOffer ?? false,
        allowMailFilter: mailFilterBot(bot.id, permissions),
        relayMode: permissions?.relay?.handoff === true ? 'handoff' : permissions?.relay?.depth === 0 ? 'async' : 'sync',
      },
    ), USER_INPUT_CAPABILITY_ENV, interactionMcpServer, turnId),
    // A child reaches the user only with a question, which the parent shows and they answer
    // there. Delegating is a separate grant: the subagent tools ride along where allowed.
    subagentMcp: (chatId, bot, turnId, personaId, tools) => serveBuiltIn(interactionMcpAttachment(
      userInputBrokerUrl,
      userInputCapabilities.issue({ chatId, botId: bot.id, turnId, canApprove: false }),
      {
        allowAsk: tools.ask,
        allowDraft: false,
        ...(tools.delegate ? { subagents: service.subagentCatalog(personaId, bot.driver) } : {}),
      },
    ), USER_INPUT_CAPABILITY_ENV, interactionMcpServer, turnId),
    routineMcp: (chatId, bot, turnId) => serveBuiltIn(routineMcpAttachment(
      routineBrokerUrl,
      routineCapabilities.issue({ chatId, botId: bot.id, turnId }),
    ), ROUTINE_BROKER_CAPABILITY_ENV, routineMcpServer, turnId),
    canvasMcp: (chatId, bot, turnId) => serveBuiltIn(canvasMcpAttachment(
      canvasBrokerUrl,
      canvasCapabilities.issue({ chatId, botId: bot.id, turnId }),
    ), CANVAS_BROKER_CAPABILITY_ENV, canvasMcpServer, turnId),
    canvasPicture: (frame) => canvasPictures.picture(frame),
    workMcp: (chatId, bot, turnId, mayPropose = true, fromSession = false, room) => serveBuiltIn(workMcpAttachment(
      workBrokerUrl,
      workCapabilities.issue({ chatId, botId: bot.id, turnId, ...(mayPropose ? {} : { noProposal: true as const }), ...(fromSession ? { fromSession: true as const } : {}) }),
      room,
    ), WORK_BROKER_CAPABILITY_ENV, workMcpServer, turnId),
    generateWorkOutcome,
    ...(writeCommitMessage === undefined ? {} : { writeCommitMessage }),
    relayCap: relayLimits.cap,
    relayDepth: relayLimits.depth,
    ...(artifactMcp === undefined ? {} : { artifactMcp }),
    ...(!mymindConfig.ok ? { mymindProblem: mymindConfig.message } : {}),
    skillMcp: (skillIds, onSkillRead) => {
      const capability = skillCapabilities.issue(skillIds, onSkillRead)
      return {
        attachment: serveBuiltIn(skillMcpAttachment(skillBrokerUrl, capability), SKILL_READER_CAPABILITY_ENV, skillMcpServer),
        revoke: () => {
          skillCapabilities.revoke(capability)
          mcpHost.unmount(capability)
        },
      }
    },
    answerUserInput: (chatId, requestId, answers, fromPreference) => interactions.answer(chatId, requestId, answers, fromPreference),
    answerSecretRequest: (chatId, requestId, value, login) => secretRequests.answer(chatId, requestId, value, login),
    openQuestions: interactions,
    outboundDrafts,
    awaitingInput: () => interactions.pendingAsks(),
    setMcpServers: (next) => {
      registry = [...next]
      httpListings.clear()
    },
    skills,
    setSkills: (next) => {
      skillRegistry = [...next]
    },
    skillUsage: () => readSkillUsage(skillUsagePath),
    onSkillsUsed: (skillIds, driver) => {
      void recordSkillUsage(skillUsagePath, skillIds, driver)
        .then(async () => broadcast(await service.skillRegistry()))
        .catch(() => undefined)
    },
    discoverSkills: () => discoverSkills(skillRoots),
    workflowSuggestions: () => readWorkflowSuggestions(suggestionsPath),
    skillCacheDir: paths.skills,
    worktreesRoot: paths.worktrees,
    // The probe spawns a process, so the service takes it as an option rather than
    // importing it: a test can register a server without anything running.
    probeMcpServer: (draft) => {
      httpListings.clear()
      return draft.name === PAPER_MCP_NAME ? probePaperRow(draft) : probeMcpServer(embeddedComputerDraft(draft))
    },
    resolveDriver: drivers.resolve,
    liveSessions: drivers.liveSessions,
    ensureScratchDir: (chatId) => scratch.ensure(chatId),
    broadcast,
    onChatFinished: (chatId, startedAt, notice) => push.notifyChatFinished(chatId, startedAt, notice),
    generateTitle,
    // A title is asked over the paired socket, so its site's icon may load too, a draft's included.
    linkTitles: { titles: (urls) => { remoteImages.learnLinks(urls); return linkTitles.titles(urls) } },
    replyPredictions: new ReplyPredictions(store, forceMock
      ? [{ driver: createMockDriver(), runtime: 'mock', model: 'mock' }]
      : side([
          { driver: createChatTitleFallbackDriver(bots), runtime: 'claude', model: REPLY_PREDICTION_MODEL },
          { driver: createGroupTurnRouterDriver(bots), runtime: 'codex', model: CHAT_TITLE_FALLBACK_MODEL },
        ]), (id) => scratch.ensure(id)),
    editNote: createNoteEditor({ resolve: drivers.resolve, ensureScratchDir: (threadId) => scratch.ensure(threadId) }),
    onTitleError: () => console.warn('[manor] could not save a generated chat title'),
    advanceChatSummary,
    generateMemoryTrace,
    ...(writeDailyLog === undefined ? {} : { writeDailyLog }),
    routeGroupTurn,
    ...(rankStructuredMemory === undefined ? {} : { rankStructuredMemory }),
    // The live database only: a memory-store run (the spike, the bot test server) never
    // spends on the Auto classifier. And only with its key: without one there is no Auto
    // on this host, which the clients are told so they draw no switch for it.
    ...(forceMock || resolved.config.kind !== 'sqlite' || !process.env.TYPESAFE_API_KEY?.trim()
      ? {}
      : { selectAutoRuntime: createTypesafeRuntimeSelector(process.env.TYPESAFE_API_KEY, autoRules) }),
    autoRules,
    homeFolders,
    memoryRoots: [
      // The memory system is the memory folder, not only `memory/`: root rules and
      // `private/` are routed knowledge too. `dailyDir` is `<memory dir>/memory/daily`.
      ...[memoryRoot(memoryTarget)].filter((root) => root !== undefined),
      ...(vault === undefined ? [] : [vault.root]),
    ],
    structuredMemoryRoot: path.resolve(memoryTarget.dailyDir, '..', 'structured'),
    delegationCap: delegation.cap,
    wakeCap: wakes.cap,
    memoryTarget,
    noteThread: (chatId, events) => chatMedia.noteThread(chatId, events),
    noteUserImageRefs: (chatId, refs) => chatMedia.noteUserImageRefs(chatId, refs),
    mymind,
    onChatsDeleted: (chatIds) => {
      for (const chatId of chatIds) {
        browser.closeChat(chatId)
        interactions.closeChat(chatId)
      }
    },
    ...(externalLinks === undefined
      ? {}
      : { externalBrowser: externalLinks.browser, openExternalUrl: externalLinks.open }),
    ...(vault === undefined || vaultMedia === undefined ? {} : { vault, vaultTrash: path.join(paths.trash, 'knowledge'), imageSrc: vaultMedia.src }),
    ...(externalFiles === undefined ? {} : { externalFiles }),
    repoIconSrc: repoIconMedia.src,
    connectCards,
    composioMarketplace,
    composioKey,
    appPorts: forceMock ? mockAppConnectionPorts() : liveAppConnectionPorts((draft) => probeMcpServer(draft)),
    ...(remindersSource === undefined ? {} : { reminders: remindersSource }),
    ...(openLoops === undefined ? {} : { openLoops }),
    ...(mailSource === undefined ? {} : { mailSource, mailCacheFile: forceMock ? ':memory:' : paths.mailCache }),
    // The Mail door sends through the same port as a draft card's Submit; the spike's is the mock Composio one.
    mailSend: outboundSend,
    // Served here in every mode, the mock too: its triage script calls the real endpoint.
    mailToolHost: mcpHost,
    // The isolated mock server never reads the user's calendar.
    ...(forceMock ? {} : { mailCalendar: readMailCalendar }),
    systemInfo: createSystemInfo({
      memoryDir: memoryFolder ?? null,
      vaultDir: vaultDir.ok ? vaultDir.dir : null,
      drivers: drivers.byProvider,
      home: homedir(),
      canKeepAwake: keepAwake.supported,
      envFile: ENV_FILE,
      folders: async () => folderStates({
        env: process.env,
        home: homedir(),
        started: savedFolders,
        saved: await store.getHouseSettings(),
        inUse: { memory: memoryFolder ?? null, knowledge: vaultDir.ok ? vaultDir.dir : null },
        origin: envOrigin,
        files: ENV_FILES,
      }),
    }),
    usageRates: createRateLoader({ cacheFile: paths.usageRates }),
  })

  await service.reconcileProjectSetup()
    .catch((error: unknown) => console.error('[manor] could not reconcile project setup', error))
  await service.primeHouseholdState()
  // This pass reads Git for every work handoff the house ever recorded, so it grows
  // with history and already costs a restart more than ten seconds. It broadcasts the
  // cards it changes, the way the brief and open-loops recoveries do, so it runs beside
  // the server rather than holding the port shut until it is done.
  void service.recoverWorkCompletions()
    .catch((error: unknown) => console.error('[manor] could not recover work completions', error))
  await service.recoverSubagents()
    .then((count) => { if (count > 0) console.warn(`[manor] ended ${count} subagent${count === 1 ? '' : 's'} left running by a previous run`) })
    .catch((error: unknown) => console.error('[manor] could not recover subagents', error))
  // The saved settings are read by now, so `always` holds from the start.
  syncKeepAwake()
  simulator = createSimulatorHost({
    deps: liveSimulatorDeps(),
    broadcast: (state) => broadcast({ type: 'simulator_state', state }),
    streamBase: simulatorProxy.streamBase,
  })
  simulator.setEnabled(service.currentSettings().simulator)

  if (openLoops !== undefined) {
    console.log(`[manor] open loops: ${openLoopsLedger} is kept in step with the Reminders list ${OPEN_LOOPS_LIST}`)
    // A tick in Manor syncs at once; the poll catches the phone and Reminders.app.
    void service.syncOpenLoops()
    setInterval(() => void service.syncOpenLoops(), OPEN_LOOPS_POLL_MS).unref()
  }

  void addEmbeddedComputer(store, mcpServers).then((added) => {
    if (added === undefined) return
    registry = [...registry, added]
    broadcast({ type: 'mcp_servers', servers: [...registry] })
  })

  // A boot before the network is up leaves Composio off for the whole day. Retry
  // through the Test path (so the registry and every client update the same way),
  // and tell the user on their phone when it still fails.
  const composioRow = () => registry.find((server) => server.name === COMPOSIO_MCP_NAME)
  if (composioApiKeyEnv(process.env) !== undefined && composioRow()?.unavailable !== undefined) {
    retryComposioInBackground({
      isAvailable: () => composioRow()?.unavailable === undefined,
      check: async () => {
        const row = composioRow()
        if (row === undefined) return false
        await service.handle({ type: 'verify_mcp_server', serverId: row.id }, () => undefined)
        return composioRow()?.unavailable === undefined
      },
      onGaveUp: () => push.notifyHost(
        'Composio is offline',
        'Manor could not connect to Composio after 3 attempts. Gmail and the other Composio tools are off until you press Test in Connections.',
      ),
    })
  }

  // The database is also written by maintenance tools and, deliberately, by a bot's
  // own routine capability. Bring those rows through the same live cells and wire
  // messages as an in-app edit, without asking the process to restart.
  // Serialize invalidations: two writes can emit back-to-back, and an older slow
  // select must never land after a newer fast one and put stale data back in memory.
  let householdRefresh = Promise.resolve()
  const stopHouseholdChanges = store.subscribeHouseholdChanges(
    (change) => {
      householdRefresh = householdRefresh
        .then(() => service.refreshHousehold(change))
        .catch((error: unknown) =>
          console.error(`[manor] could not refresh externally changed ${change.resource}`, error),
        )
    },
    (error) => console.error('[manor] workspace change subscription failed', error),
  )

  /**
   * Keeps chat navigation honest: puts down quiet work, expires old archives, then
   * reclaims their scratch files. Broadcast only when the directory actually moved;
   * an unchanged one is a repaint of every sidebar in the house.
   */
  const sweepChatLifecycle = async () => {
    // Read per pass, so a window changed in Settings applies from the next hour.
    const { autoSettleDays, attachmentRetentionDays } = service.currentSettings()
    const deleted = await service.purgeExpiredArchivedChats()
    const settled = autoSettleDays === null ? [] : await sweepIdleChats({ store, idleMs: daysToMs(autoSettleDays) })
    const chats = await store.listChats()
    const swept = await scratch.sweep(() => ({
      liveChatIds: chats.map((chat) => chat.id),
      protectedThreadIds: service.activeScratchThreadIds(),
      retentionMs: attachmentRetentionDays === null ? null : daysToMs(attachmentRetentionDays),
    }))
    const worktrees = await service.sweepChatWorktrees(chats)
    const cleaned = attachmentRetentionDays === null
      ? undefined
      : await service.sweepSettledScratch(chats, paths.scratch, daysToMs(attachmentRetentionDays))
    if (cleaned !== undefined && cleaned.foldersCleaned > 0) {
      console.log(`[manor] cleaned ${cleaned.foldersCleaned} work ${cleaned.foldersCleaned === 1 ? 'folder' : 'folders'} of settled Sessions, ` +
        `${Math.round(cleaned.bytesRemoved / 1e6)} MB`)
    }
    const purged = await purgeEndedRoutines(store)
    if (purged > 0) await service.broadcastRoutines()
    if (worktrees.directoriesRemoved > 0 || worktrees.buildFoldersRemoved > 0 || worktrees.worktreesReleased > 0) {
      console.log(
        `[manor] worktree sweep removed ${worktrees.directoriesRemoved} stale ` +
          `${worktrees.directoriesRemoved === 1 ? 'directory' : 'directories'}, ` +
          `${worktrees.worktreesReleased} merged ${worktrees.worktreesReleased === 1 ? 'worktree' : 'worktrees'} and ` +
          `${worktrees.buildFoldersRemoved} idle build folders`,
      )
    }
    if (swept.directoriesRemoved > 0 || swept.attachmentsRemoved > 0) {
      console.log(
        `[manor] scratch sweep removed ${swept.directoriesRemoved} stale ` +
          `${swept.directoriesRemoved === 1 ? 'directory' : 'directories'} and ` +
          `${swept.attachmentsRemoved} old ${swept.attachmentsRemoved === 1 ? 'attachment' : 'attachments'}`,
      )
    }
    if (settled.length > 0) {
      console.log(`[manor] settled ${settled.length} idle ${settled.length === 1 ? 'chat' : 'chats'}`)
    }
    if (deleted.length > 0) {
      console.log(
        `[manor] cleaned up ${deleted.length} ${deleted.length === 1 ? 'chat record' : 'chat records'} ` +
          'from expired archives',
      )
    }
    if (settled.length > 0 || deleted.length > 0) {
      await service.broadcastDirectory()
    }
  }

  void sweepChatLifecycle().catch((error: unknown) => console.error('[manor] chat lifecycle sweep failed', error))

  const settling = setInterval(() => {
    void sweepChatLifecycle().catch((error: unknown) => console.error('[manor] chat lifecycle sweep failed', error))
  }, SETTLE_SWEEP_INTERVAL_MS)
  settling.unref?.()

  // verify-manor spikes register under `<data>/spikes`. A spike stops when its Session
  // settles or is archived, or sits idle while no turn runs; never during a turn. Only
  // the server that runs routines sweeps: it alone knows which turns run, so a dev
  // server beside it, or a memory-store server that is itself a spike, leaves this alone.
  if (routines.on && resolved.config.kind !== 'memory') {
    const bootedAt = Date.now()
    const spikes = {
      dir: path.join(path.dirname(paths.scratch), 'spikes'),
      turnRunning: (chatId: string) => service.turnRunning(chatId),
      chatState: async (chatId: string) => {
        const chat = await store.getChat(chatId)
        return chat !== undefined && (chat.settledAt !== null || chat.archivedAt !== null) ? 'closed' as const : 'open' as const
      },
    }
    let sweeping = false
    let leftoversCleared = false
    const sweepVerifySpikes = async () => {
      if (sweeping) return
      sweeping = true
      try {
        const [stopped, leftovers] = await Promise.all([
          sweepSpikes(spikes),
          leftoversCleared ? undefined : stopUnregisteredSpikes({ startedBefore: bootedAt }),
        ])
        if (leftovers?.cleared) leftoversCleared = true
        for (const spike of stopped) {
          console.log(`[manor] stopped the verify spike on ${spike.port} (${spike.reason === 'idle' ? 'idle' : 'its Session closed'})`)
        }
        if (leftovers !== undefined && leftovers.stopped > 0) {
          console.log(`[manor] stopped ${leftovers.stopped} unregistered verify spike ${leftovers.stopped === 1 ? 'group' : 'groups'}`)
        }
      } finally {
        sweeping = false
      }
    }
    const sweep = () => void sweepVerifySpikes().catch((error: unknown) => console.error('[manor] spike sweep failed', error))
    sweep()
    const spiking = setInterval(sweep, SPIKE_SWEEP_INTERVAL_MS)
    spiking.unref?.()
  }

  /**
   * One pass of the routine scheduler, on the server that declared itself the one
   * that runs them. The claim in the database is the other half of that guard: this
   * flag keeps a dev server out, and the claim keeps two eligible servers from both
   * firing the same row. Broadcast only when something moved, since the routine list
   * is household state every open client redraws.
   */
  const runRoutines = async () => {
    if (await recoverFinishedRoutines(store) > 0) await service.broadcastRoutines()
    const tick = await tickRoutines({
      store,
      runTurn: (routine, chatId, continued, checkNote) => service.runRoutineTurn(routine, chatId, continued, checkNote),
      runCheck: (routine) => service.runRoutineCheck(routine),
      // A scheduled turn can run for twenty minutes. The row says it is running from
      // the claim rather than from the finish, so an open Routines view shows the run
      // while it happens instead of after it.
      onClaimed: async () => service.broadcastRoutines(),
      // The run's thread, the moment it exists. Without this the turn streams into a
      // chat no client has a row for, so the work is invisible until something else
      // makes the directory be re-read — which in practice meant the user pressing ⌘R.
      onRunCreated: async () => service.broadcastDirectory(),
      onRunFinished: (run, startedAt, alert) => push.notifyChatFinished(run.id, startedAt, { alert }),
      postNote: (chatId, text) => service.postRoutineNote(chatId, text),
    })
    if (tick.kind === 'idle') return
    if (tick.kind === 'skipped') {
      console.log(`[manor] skipped routine "${tick.routine.name}", due ${new Date(tick.dueAt).toISOString()}`)
    } else if (tick.kind === 'nothing') {
      // No line: a check every few minutes would fill the log with nothing. The row says it.
    } else if (tick.kind === 'expired') {
      console.log(`[manor] expired one-time routine "${tick.routine.name}": due ${new Date(tick.dueAt).toISOString()}`)
    } else if (tick.kind === 'paused') {
      console.log(`[manor] routine "${tick.routine.name}" reached a usage limit and continues at ${new Date(tick.continueAt).toISOString()}`)
    } else if (tick.disabled) {
      console.warn(`[manor] disabled routine "${tick.routine.name}" after three runs with no answer`)
    }
    await service.broadcastRoutines()
  }

  /**
   * Turns a usage limit stopped continue once it has reset. The rows live in the
   * database, so a restart or a Mac that slept through the reset catches up on the
   * first tick. A routine's turn goes back through the scheduler, which judges and
   * records it like any fire; a busy routine keeps its row for the next tick.
   */
  const runLimitContinuations = () => tickUsageContinuations({
    claimDue: (now) => store.claimDueUsageContinuations(now),
    requeue: (continuation) => store.saveUsageContinuation(continuation),
    resume: async (continuation) => {
      if (continuation.routineId === undefined) return service.continueAfterUsageLimit(continuation)
      if (!service.limitPauseHeld(continuation)) return true
      const resumed = await resumeRoutine({
        store,
        runTurn: (routine, chatId, continued) => service.runRoutineTurn(routine, chatId, continued),
        onClaimed: async () => service.broadcastRoutines(),
        onRunFinished: (run, startedAt, alert) => push.notifyChatFinished(run.id, startedAt, { alert }),
        postNote: (chatId, text) => service.postRoutineNote(chatId, text),
        continuation,
      })
      if (resumed.kind === 'busy') return false
      service.noteLimitResume(continuation)
      if (resumed.kind === 'started') {
        void resumed.done
          .then(() => service.broadcastRoutines())
          .catch((error: unknown) => console.error('[manor] a routine continuation failed', error))
      }
      return true
    },
  })

  let routineTicking: NodeJS.Timeout | undefined
  if (routines.on) {
    console.log('[manor] this server runs routines (MANOR_ROUTINES=on)')
    // The first continuation waits for the first tick, so boot recovery of waiting
    // messages has run before a continuation adds one of its own.
    void service.loadLimitPauses()
      .catch((error: unknown) => console.error('[manor] could not read the turns that wait out a usage limit', error))
    routineTicking = setInterval(() => {
      // Continuations first and in turn: a resumed routine holds its lease before the
      // routine tick looks, so a scheduled fire cannot start beside it.
      void runLimitContinuations()
        .catch((error: unknown) => console.error('[manor] a usage-limit continuation tick failed', error))
        .then(runRoutines)
        .catch((error: unknown) => console.error('[manor] a routine tick failed', error))
    }, ROUTINE_TICK_INTERVAL_MS)
    routineTicking.unref?.()
  }

  // The Mail door's daily triage at 07:30 rides the same flag: only the server that runs
  // routines labels on a schedule, and the first tick after a wake catches up a missed one.
  let mailTriageTicking: NodeJS.Timeout | undefined
  if (routines.on) {
    const tickMail = () => void service.tickMailTriage()
    tickMail()
    mailTriageTicking = setInterval(tickMail, ROUTINE_TICK_INTERVAL_MS)
    mailTriageTicking.unref?.()
  }

  // The mail watch checks the Inbox every minute on the same server; with its switch off
  // (the default) a tick reads only the setting.
  let mailWatchTicking: NodeJS.Timeout | undefined
  if (routines.on) {
    const tickWatch = () => void service.tickMailWatch()
    tickWatch()
    mailWatchTicking = setInterval(tickWatch, MAIL_WATCH_INTERVAL_MS)
    mailWatchTicking.unref?.()
  }

  let compressing: NodeJS.Timeout | undefined
  if (compressMemory !== undefined) {
    const compress = () => void compressMemory()
      .then((report) => {
        if (report.archived.length > 0) console.log(`[manor] distilled ${report.archived.length} day(s) of the daily log into long-term memory`)
      })
      .catch((error: unknown) => console.warn('[manor] memory compression failed', error))
    compress()
    compressing = setInterval(compress, MEMORY_COMPRESS_INTERVAL_MS)
    compressing.unref?.()
  }

  const serveStatic = createStaticHandler(process.env.MANOR_WEB_DIST)
  const tokenGate = createGate(auth.config, localAccessToken === undefined
    ? {}
    : { verify: (token) => Promise.resolve(isLocalAccessToken(token, localAccessToken) || devices.verify(token) !== undefined) })
  // Diagnostics describe the whole house, so a device limited to one bot is no owner here.
  const ownerGate = createGate(auth.config, localAccessToken === undefined
    ? {}
    : { verify: (token) => {
        const deviceId = devices.verify(token)
        return Promise.resolve(isLocalAccessToken(token, localAccessToken) || (deviceId !== undefined && devices.scope(deviceId) === undefined))
      } })
  const phone = createPhoneAccess({
    devices,
    tailscale: createTailscaleServe({ run: createTailscaleRunner(), port: PORT }),
    broadcast,
    dropPushToken: (token) => { void store.deletePushToken(token).catch(() => undefined) },
    // Simulator stream paths carry no device identity, so a revoke voids them all; the
    // clients still paired ask for fresh ones.
    onRevoked: () => simulatorProxy.revokeAll(),
    // A DM is the whole of a limited device's reach, and a Session persona has none.
    botExists: (botId) => roster.some((bot) => bot.id === botId && bot.placement !== 'session'),
  })
  const http = createServer((request, response) => {
    if (refusesForwarded(request, { authOff: auth.config.mode === 'off', isMcp: (url) => mcpHost.handles(url) })) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{"error":"Not found."}')
      return
    }
    if (request.method === 'GET' && request.url === '/diagnostics') {
      void handleDiagnostics(request, response, ownerGate, async () => ({
        ...await diagnostics.report(drivers.byProvider, mcpServers(), browser.isReady()),
        prepRegression: prepWatch?.latest(),
      }))
      return
    }
    if (request.method === 'GET' && request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' })
      // `working` is a count only: the desktop app asks before a quit would stop that work.
      // `service` is assigned above, before this server is created, so it is always there.
      response.end(JSON.stringify({ ok: true, store: resolved.config.kind, working: service.activeWork() }))
      return
    }
    if (handlesPairingRequest(request)) {
      void handlePairingRequest(request, response, devices, {
        allowedOrigins: origins.origins,
        onChange: phone.announce,
        onForget: phone.forget,
      })
      return
    }
    if (mcpHost.handles(request.url)) {
      void mcpHost.handle(request, response)
      return
    }
    if (request.url === '/internal/browser-tool') {
      void handleBrowserToolRequest(request, response, browser, browserCapabilities, effects)
      return
    }
    if (request.url === '/internal/artifact-tool') {
      void handleArtifactToolRequest(request, response, artifactBroker, artifactCapabilities)
      return
    }
    if (request.url === '/internal/user-input') {
      void handleUserInputRequest(request, response, interactions, userInputCapabilities)
      return
    }
    if (request.url === '/internal/secret-request') {
      void handleSecretRequest(request, response, secretRequests, userInputCapabilities)
      return
    }
    if (request.url === '/internal/outbound-draft') {
      void handleOutboundDraftRequest(request, response, outboundDrafts, userInputCapabilities)
      return
    }
    if (request.url === '/internal/bot-relay') {
      void handleBotRelayRequest(request, response, service, userInputCapabilities, effects, idleGate)
      return
    }
    if (request.url === '/internal/deliver-file') {
      void handleFileDeliveryRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/react') {
      void handleReactRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/goal-claims') {
      void handleGoalClaimsRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/project-thread') {
      void handleProjectThreadRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/bot-instructions') {
      void handleInstructionsRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/subagent') {
      void handleSubagentRequest(request, response, service, userInputCapabilities)
      return
    }
    if (request.url === '/internal/computer-stop') {
      // Escape and window reloads, posted by the Electron main process itself. The
      // answer comes after the turn was told to stop, so the shell can then let go of Escape.
      void (async () => {
        if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
          json(response, 404, { error: 'Not found.' })
          return
        }
        try {
          const body = await readJsonBody(request)
          if (!isNonArrayRecord(body) || typeof body.token !== 'string') throw new Error('Invalid stop request.')
          const turnId = desktopLease.stopWith(body.token)
          if (turnId !== undefined) await service.handle({ type: 'stop', turnId }, () => undefined)
          json(response, 200, { stopped: turnId !== undefined })
        } catch (error: unknown) {
          json(response, 400, { error: error instanceof Error ? error.message : 'Invalid stop request.' })
        }
      })()
      return
    }
    if (request.url === '/internal/effect-approval') {
      void handleEffectApprovalRequest(request, response, effects, effectCapabilities, connectCards)
      return
    }
    if (forceMock && request.url === '/internal/mock-mail' && mailSource instanceof MailFixtureSource) {
      void handleMockMailRequest(request, response, mailSource, () => service.tickMailWatch())
      return
    }
    if (forceMock && request.url === '/internal/mock-connect') {
      void handleMockConnectRequest(request, response, connectCards, userInputCapabilities)
      return
    }
    if (request.url === '/internal/routine-tool') {
      void handleRoutineToolRequest(request, response, service, routineCapabilities)
      return
    }
    if (request.url === '/internal/canvas-tool') {
      void handleCanvasToolRequest(request, response, service, canvasCapabilities)
      return
    }
    if (request.url === '/internal/work-tool' || request.url?.startsWith('/internal/work-tool?') === true) {
      void handleWorkToolRequest(request, response, service, workCapabilities)
      return
    }
    if (request.url === '/internal/skill-file') {
      void handleSkillReadRequest(request, response, skillCapabilities)
      return
    }
    if (remoteImages.handle(request, response)) return
    if (simulatorProxy.handles(request.url)) {
      simulatorProxy.handle(request, response)
      return
    }
    if (vaultMedia?.handle(request, response) === true) return
    if (repoIconMedia.handle(request, response)) return
    if (appIcons.handle(request, response)) return
    if (chatMedia.handle(request, response)) return
    if (service.handleMailHttp(request, response)) return
    if (request.url?.startsWith(MYMIND_THUMBNAIL_PREFIX) === true) {
      void handleMyMindThumbnailRequest(request, response, mymind)
      return
    }
    if (serveStatic !== undefined) {
      serveStatic(request, response)
      return
    }
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('manor server\n')
  })

  // The handshake is the only place a caller is checked, so `ws` is not allowed to
  // accept anything on its own: every upgrade passes the guard first, and a refused
  // one is hung up before it becomes a socket.
  const guard = createUpgradeGuard({
    path: WS_PATH,
    gate: tokenGate,
    allowedOrigins: origins.origins,
  })
  const wss = new WebSocketServer({ noServer: true })

  // The quick ask window of the desktop app. Its messages have their own schemas, so a
  // conversation never passes the event log, and a paired phone may not open it.
  const quickAsks = new QuickAsks({
    bots,
    resolveDriver: drivers.resolve,
    root: paths.quickAsk,
    dictation: () => service.dictationChoice(),
    save: (record) => service.saveQuickAsk(record),
    memoryTarget,
  })
  const quickAskGuard = createUpgradeGuard({
    path: QUICK_ASK_PATH,
    gate: thisMacOnly(tokenGate, (token) => devices.verify(token) !== undefined),
    allowedOrigins: origins.origins,
  })
  const quickAskSockets = new WebSocketServer({ noServer: true, maxPayload: 3_000_000 })
  quickAskSockets.on('connection', (socket) => {
    socket.on('error', () => undefined)
    const window = quickAsks.connect((message) => sendSocketPayload(socket, JSON.stringify(message)))
    socket.on('close', () => window.close())
    socket.on('message', (raw) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(raw.toString())
      } catch {
        return
      }
      const message = QuickAskClientMessageSchema.safeParse(parsed)
      // Nothing of a refused or failed message is logged: it is the user's question.
      if (message.success) void window.handle(message.data).catch(() => console.warn(`[manor] quick ask ${message.data.type} failed`))
    })
  })

  http.on('upgrade', (request, socket, head) => {
    if (refusesForwarded(request, { authOff: auth.config.mode === 'off', isMcp: () => false })) {
      rejectUpgrade(socket, 401)
      return
    }
    if (simulatorProxy.handles(request.url)) {
      simulatorProxy.upgrade(request, socket, head)
      return
    }
    const quick = request.url?.split('?')[0] === QUICK_ASK_PATH
    void (quick ? quickAskGuard : guard)({ url: request.url, headers: { origin: request.headers.origin, host: request.headers.host } })
      .then((verdict) => {
        if (!verdict.ok) {
          rejectUpgrade(socket, verdict.status)
          return
        }
        const server = quick ? quickAskSockets : wss
        server.handleUpgrade(request, socket, head, (client) => server.emit('connection', client, request))
      })
      .catch((error: unknown) => {
        // Never echo the request target: it carries the token.
        console.error('[manor] could not verify a connection', error)
        rejectUpgrade(socket, 401)
      })
  })

  // A half-open socket stays readyState OPEN forever: it never errors, never closes,
  // and every send into it is swallowed. These two timers are what turn that into an
  // observable state, on the server by hanging up and on the client by going quiet.
  const pings = createSocketPings(clients)
  const ping = setInterval(() => pings.round(), PING_INTERVAL_MS)
  ping.unref?.()

  let notesTicking = false
  const pulse = setInterval(() => {
    broadcast({ type: 'heartbeat' })
    if (notesTicking) return
    notesTicking = true
    void service.projectThreads.idleTick()
      .catch((error: unknown) => console.warn('[manor] Notes idle tick failed', error))
      .finally(() => { notesTicking = false })
  }, HEARTBEAT_INTERVAL_MS)
  pulse.unref?.()

  usage.start()
  providerConnections.start()
  providerUpdates.start()

  wss.on('close', () => {
    clearInterval(ping)
    clearInterval(pulse)
    clearInterval(settling)
    if (routineTicking !== undefined) clearInterval(routineTicking)
    if (mailTriageTicking !== undefined) clearInterval(mailTriageTicking)
    if (mailWatchTicking !== undefined) clearInterval(mailWatchTicking)
    if (compressing !== undefined) clearInterval(compressing)
    usage.stop()
    providerUpdates.stop()
    providerConnections.stop()
    stopHouseholdChanges()
  })

  let markBrowserReady: () => void = () => {}
  const browserReady = new Promise<void>((resolve) => { markBrowserReady = resolve })

  wss.on('connection', (socket, request) => {
    if (turnsAway(socket, request)) return
    directories.connect(socket, request.url)
    const token = new URL(request.url ?? '/', 'http://manor.invalid').searchParams.get('token')
    // A device limited to one bot hears nothing until its DM is known, then only that
    // DM. Marked before it joins `clients`: attaching it already broadcasts.
    const deviceId = token === null ? undefined : devices.verify(token)
    const limit = deviceId === undefined ? undefined : devices.scope(deviceId)
    if (limit !== undefined) scopes.set(socket, null)
    clients.add(socket)
    phone.attach(socket, token, request.headers.host)
    let scopeReady: Promise<ScopedSocket | undefined> = Promise.resolve(undefined)
    if (limit !== undefined) {
      scopeReady = openScope(limit)
        .then((scope) => {
          if (!clients.has(socket)) return undefined
          scopes.set(socket, scope)
          return scope
        })
        .catch((error: unknown) => {
          console.warn('[manor] a limited device could not reach its bot:', error instanceof Error ? error.message : 'unknown error')
          socket.close(1008, 'Its bot is unavailable')
          return undefined
        })
    }
    usage.setClientCount(clients.size)
    providerUpdates.setClientCount(clients.size)
    providerConnections.setClientCount(clients.size)
    pings.watch(socket, request.socket)
    const browserHost = { send: (payload: string) => sendSocketPayload(socket, payload) }
    const reply = (message: ServerMessage) => {
      const outgoing = forClient(message)
      if (limit !== undefined) {
        const scope = scopes.get(socket)
        if (scope !== null && scope !== undefined) sendScoped(socket, scope, outgoing, true)
        return
      }
      const payload = outgoing.type === 'directory' ? directories.payload(socket, withLiveWaits(outgoing)) : JSON.stringify(outgoing)
      sendSocketPayload(socket, payload, socketKind(message))
    }
    /**
     * A request can never end in silence, the same rule turns already live under. Every
     * dialog in the app waits for the change it asked for to come back, so a handler that
     * throws and only logs leaves a button reading "Saving…" forever. The notice both
     * frees the dialog and says what went wrong.
     */
    const failed = (data: ClientMessage) => (error: unknown) => {
      console.error(`[manor] ${data.type} failed`, error)
      reply({
        type: 'notice',
        kind: 'error',
        text: `That request (${data.type}) failed: ${error instanceof Error ? error.message : 'the server gave no reason'}`,
        ...('requestId' in data && data.requestId !== undefined ? { requestId: data.requestId } : {}),
      })
    }
    /** A limited device's frame: refused unless it stays inside its DM. */
    const handleScoped = (scope: ScopedSocket, data: ClientMessage) => {
      if (scopes.get(socket) !== scope) return
      // Of push addresses, only its own: the house's list holds the owner's too.
      const refused = scopeRefusal(scope, data)
        ?? ownerOnlyRefusal(interactions, data)
        ?? macOnlyRefusal(interactions, data)
        ?? (data.type === 'unregister_push_token' && devices.pushToken(deviceId!) !== data.token ? SCOPE_REFUSAL : undefined)
      if (refused !== undefined) {
        reply({ type: 'notice', kind: 'error', text: refused, ...('requestId' in data && data.requestId !== undefined ? { requestId: data.requestId } : {}) })
        return
      }
      if (data.type === 'ping') {
        reply({ type: 'ack', requestId: data.requestId })
        return
      }
      if (data.type === 'register_push_token') phone.notePushToken(socket, data.token)
      void service.handle(data, reply, data.type === 'send_message' ? guestMessage(scope) : undefined).catch(failed(data))
    }

    if (limit !== undefined) {
      // Its DM, its bot and nothing of the rest of the house.
      void scopeReady.then((scope) => {
        if (scope === undefined) return
        reply({ type: 'device_scope', botId: scope.botId, chatId: scope.chatId })
        reply(service.hostCapabilities())
        reply(service.roster())
        return service.directory().then(reply)
      }).catch((error: unknown) => console.error('[manor] could not greet a limited device', error))
    } else {
      // First, ahead of the directory: what a client draws for a chat depends on it.
      reply(service.hostCapabilities())
      if (antigravityModels !== undefined) reply(antigravityModels.message())
      if (grokModels !== undefined) reply(grokModels.message())
      // The client picks a chat from this and asks for its snapshot.
      void service
        .directory()
        .then(reply)
        .catch((error: unknown) => console.error('[manor] could not send the directory', error))

      // The household goes out beside it, not inside the snapshot: one roster is shared
      // by every chat, and every later change arrives as another one of these.
      reply(service.roster())
      // The rail's face of the user; household state like the roster, changed only by a save.
      reply(service.profile())
      // Household settings, sent and changed the same way as the profile.
      reply(service.houseSettings())
      // Beside the roster and for the same reason: routines are household state, and a
      // routine outlives whichever chat happens to be open.
      void service
        .routines()
        .then(reply)
        .catch((error: unknown) => console.error('[manor] could not send the routines', error))
      reply(service.registry())
      reply(service.mcpHostStatuses())
      void service
        .skillRegistry()
        .then(reply)
        .catch((error: unknown) => console.error('[manor] could not send the skill registry', error))
      // Last known, possibly stale and stamped as such. The zero-to-one client edge
      // has already asked for a fresh one; this is what fills the panel meanwhile.
      reply(usage.message())
      reply(providerUpdates.message())
      reply(providerConnections.message())
      // A capability, not content: the client needs it to decide whether the Knowledge
      // tab exists at all, and asks for the note list only once that tab is opened.
      reply(service.vaultStatus())
      reply(service.mymindStatus())
      // Where the Composio key comes from, never the key: the Connectors page offers the form on none.
      reply(composioKey.status())
      const apps = service.appConnections()
      if (apps !== undefined) reply(apps)
      reply(service.sessionCommits())
      // A capability like the vault status: `off` hides the Mail door, anything else carries the cached cards.
      void service
        .mailState()
        .then(reply)
        .catch((error: unknown) => console.error('[manor] could not send the mail state', error))
    }

    socket.on('message', (raw) => {
      let parsed: unknown
      try {
        const text = raw.toString()
        parsed = JSON.parse(text)
        // A phone that never updated still picks Cursor, and an unknown driver would drop its message unseen.
        if (text.includes('"cursor')) parsed = moveCursorRuntimes(parsed)
      } catch {
        return
      }
      // Guarded like the JSON.parse above it, and for the same reason: a schema is
      // not allowed to be the thing that kills the server. A refinement that throws
      // escapes `safeParse`, and an always-on VPS loses every in-flight turn to one
      // bad frame.
      let message
      try {
        message = ClientMessageSchema.safeParse(parsed)
      } catch (error: unknown) {
        console.error('[manor] a client frame could not be validated', error)
        return
      }
      if (!message.success) return
      if (limit !== undefined) {
        const data = message.data
        // In arrival order: every frame waits on the same promise.
        void scopeReady
          .then((scope) => { if (scope !== undefined) handleScoped(scope, data) })
          .catch((error: unknown) => console.error('[manor] could not handle a limited-device frame', error))
        return
      }
      if (message.data.type === 'ping') {
        reply({ type: 'ack', requestId: message.data.requestId })
        return
      }
      if (message.data.type === 'browser_host_ready') {
        browser.register(browserHost)
        markBrowserReady()
        void service.browserSessionTurns().then(reply)
          .catch((error: unknown) => console.error('[manor] could not send the running browser turns', error))
        if (message.data.computerStop === true) {
          const orphaned = desktopLease.attachHost(browserHost)
          if (orphaned !== undefined) {
            void service
              .handle({ type: 'stop', turnId: orphaned }, () => undefined)
              .catch((error: unknown) => console.error('[manor] could not stop an orphaned computer turn', error))
          }
        }
        return
      }
      if (message.data.type === 'canvas_host_ready') {
        canvasPictures.register(browserHost)
        return
      }
      if (message.data.type === 'canvas_picture') {
        canvasPictures.settle(browserHost, message.data)
        return
      }
      if (message.data.type === 'desktop_presence') {
        presence.report(socket, message.data.active)
        return
      }
      if (message.data.type === 'watch_machine_load') {
        if (message.data.on) machineLoad.watch(socket, reply)
        else machineLoad.unwatch(socket)
        return
      }
      if (message.data.type === 'get_machine_breakdown') {
        void machineBreakdown().then((breakdown) => reply({ type: 'machine_breakdown', breakdown }))
        return
      }
      if (message.data.type === 'update_providers') {
        void providerUpdates.install(message.data.provider)
        return
      }
      if (message.data.type === 'simulator') {
        void simulator?.handle(message.data.action, message.data.udid)
        return
      }
      if (message.data.type === 'check_providers') {
        void providerConnections.check()
        return
      }
      if (message.data.type === 'sign_in_provider') {
        void providerConnections.signIn(message.data.provider)
        return
      }
      if (message.data.type === 'sign_out_provider') {
        void providerConnections.signOut(message.data.provider)
        return
      }
      if (message.data.type === 'install_provider') {
        void providerConnections.install(message.data.provider)
        return
      }
      if (message.data.type === 'cancel_provider_sign_in') {
        providerConnections.cancel(message.data.provider)
        return
      }
      if (message.data.type === 'refresh_provider_usage') {
        usage.refreshNow(message.data.opened === true)
        void providerConnections.checkQuick()
        return
      }
      if (message.data.type === 'computer_stop_ack') {
        if (desktopLease.isHost(browserHost)) desktopLease.confirmArmed(message.data.armId, message.data.ok)
        return
      }
      if (message.data.type === 'browser_tool_result') {
        browser.settle(browserHost, message.data)
        return
      }
      if (message.data.type === 'register_push_token') phone.notePushToken(socket, message.data.token)
      const refused = deviceId === undefined ? undefined : macOnlyRefusal(interactions, message.data)
      if (refused !== undefined) {
        reply({ type: 'notice', kind: 'error', text: refused })
        return
      }
      const handled = phone.handles(message.data) ? phone.handle(socket, message.data, reply) : service.handle(message.data, reply)
      void handled.catch(failed(message.data))
    })

    const drop = () => {
      clients.delete(socket)
      scopes.delete(socket)
      phone.detach(socket)
      presence.drop(socket)
      machineLoad.unwatch(socket)
      browser.unregister(browserHost)
      canvasPictures.unregister(browserHost)
      const orphaned = desktopLease.detachHost(browserHost)
      if (orphaned !== undefined) void service.handle({ type: 'stop', turnId: orphaned }, () => undefined)
      // The socket's mail draft was streaming to nobody now.
      service.mailSocketClosed(reply)
      usage.setClientCount(clients.size)
      providerUpdates.setClientCount(clients.size)
      providerConnections.setClientCount(clients.size)
    }
    socket.on('close', drop)
    socket.on('error', drop)
  })

  shutdown = async (signal) => {
    http.close()
    stdioPool.close()
    for (const client of clients) client.terminate()
    const stopped = service.stopActiveTurns()
    keepAwake.stop()
    simulator?.stop()
    const children = await stopAllCliChildren()
    // Every CLI gets TERM now, including Codex and invisible infrastructure turns.
    if (stopped + children > 0) await new Promise((resolve) => setTimeout(resolve, 1_600))
    wss.close()
    // Leave rather than wait for the event loop to drain. Everything this process owns
    // has been closed or given its grace period by now, but an MCP child and the odd
    // socket keep it alive for half a minute more, and a restart is offline for every
    // second of that. The same immediate exit the pre-startup path already takes.
    process.exit(signal === 'SIGINT' ? 130 : 143)
  }
  http.listen(PORT, host, () => {
    void service.recoverWaitingMessages(browserReady, bootInputs).catch((error: unknown) => console.error('[manor] waiting-input recovery failed', error))
    const storeNote = resolved.config.kind === 'memory' ? 'in-memory store' : `${resolved.config.kind} store`
    const driverNote = forceMock ? 'mock driver (MANOR_DRIVER=mock)' : 'configured drivers'
    const webNote = serveStatic === undefined ? '' : ', serving the web build'
    console.log(`[manor] listening on ws://${host}:${PORT}${WS_PATH} using ${storeNote} and ${driverNote}${webNote}`)
    // Said plainly, every start: an unguarded port is a thing to know about, not
    // something to discover by finding someone else's chats.
    console.log(
      auth.config.mode === 'on'
        ? '[manor] auth is ON: every connection must carry a token for the Manor owner'
        : '[manor] auth is OFF: anything that can reach this port can use it',
    )
  })
}

async function handleMyMindThumbnailRequest(
  request: IncomingMessage,
  response: ServerResponse,
  mymind: MyMindClient | undefined,
): Promise<void> {
  if (request.method !== 'GET' || mymind === undefined || request.url === undefined) {
    response.writeHead(404, { 'cache-control': 'no-store' })
    response.end()
    return
  }
  try {
    const thumbnail = await mymind.fetchThumbnail(request.url)
    if (thumbnail === undefined) {
      response.writeHead(404, { 'cache-control': 'no-store' })
      response.end()
      return
    }
    response.writeHead(200, {
      'content-type': thumbnail.contentType,
      'content-length': String(thumbnail.bytes.byteLength),
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    response.end(thumbnail.bytes)
  } catch {
    response.writeHead(502, { 'cache-control': 'no-store' })
    response.end()
  }
}

const isLoopback = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

async function readJsonBody(request: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const raw of request) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
    size += chunk.length
    if (size > limit) throw new Error('Broker request is too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function json(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(payload))
}

async function handleBrowserToolRequest(
  request: IncomingMessage,
  response: ServerResponse,
  broker: BrowserBroker,
  capabilities: BrowserCapabilities,
  effects: EffectBroker,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  let callerDisconnected = false
  response.on('close', () => {
    if (!response.writableEnded) callerDisconnected = true
  })

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null) throw new Error('Invalid browser broker request.')
    const input = body as Record<string, unknown>
    const parsedTool = BrowserToolNameSchema.safeParse(input.tool)
    const arguments_ = input.arguments
    if (
      !parsedTool.success ||
      typeof arguments_ !== 'object' ||
      arguments_ === null ||
      Array.isArray(arguments_)
    ) throw new Error('Invalid browser broker request.')
    const provided = Array.isArray(request.headers['x-manor-browser-capability'])
      ? request.headers['x-manor-browser-capability'][0]
      : request.headers['x-manor-browser-capability']
    const { chatId, sessionId, actor, turnId, canApprove, canFillLogin } = capabilities.take(provided)
    const tool = parsedTool.data
    const action = arguments_ as Record<string, unknown>
    if (tool === BROWSER_FILL_LOGIN_TOOL) {
      // Only the username is the bot's to choose; the server builds every host call.
      const username = typeof action.username === 'string' && action.username !== '' ? action.username : undefined
      const result = await fillSavedLogin(
        { broker, effects }, { chatId, sessionId, actor, turnId, canApprove: canApprove && canFillLogin }, username,
      )
      if (!response.writableEnded) json(response, 200, { result })
      return
    }
    const executionContext = {
      chatId,
      sessionId,
      actor,
      turnId,
      canApprove,
      assertActive: () => {
        if (callerDisconnected) throw new Error('The browser tool caller disconnected before the action finished.')
        capabilities.assertActive(provided)
      },
    }
    const result = tool === 'browser_run'
      ? await executeBrowserRun({ broker, effects }, executionContext, action)
      : await executeBrowserAction({ broker, effects }, executionContext, tool, action)
    if (!response.writableEnded) json(response, 200, { result })
  } catch (error: unknown) {
    if (response.writableEnded || callerDisconnected) return
    if (error instanceof InvalidBrowserCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The browser action failed.' })
  }
}

async function handleEffectApprovalRequest(
  request: IncomingMessage,
  response: ServerResponse,
  broker: EffectBroker,
  capabilities: EffectCapabilities,
  connectCards: ConnectCards,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    const provided = Array.isArray(request.headers['x-manor-effect-capability'])
      ? request.headers['x-manor-effect-capability'][0]
      : request.headers['x-manor-effect-capability']
    if (isNonArrayRecord(body) && body.env === true) {
      json(response, 200, { env: capabilities.takeEnv(provided) })
      return
    }
    if (isNonArrayRecord(body) && isNonArrayRecord(body.connect)) {
      // The row and turn come from the capability; the proxy only supplies the link.
      const { context, server } = capabilities.holder(provided)
      const connect = connectRequestOf(body.connect, server)
      if (connect === undefined) throw new Error('Invalid connect request.')
      json(response, 200, { outcome: await connectCards.request(context, connect) })
      return
    }
    if (!isNonArrayRecord(body) || typeof body.tool !== 'string') throw new Error('Invalid effect request.')
    const continuation = await capabilities.authorize(provided, {
      tool: body.tool, arguments: body.arguments, reviewArguments: body.reviewArguments,
      continuation: body.continuation,
    }, broker)
    json(response, 200, { approved: true, ...(continuation === undefined ? {} : { continuation }) })
  } catch (error: unknown) {
    if (error instanceof InvalidEffectCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 403, { error: error instanceof Error ? error.message : 'Connector call denied.' })
  }
}

function connectRequestOf(value: Record<string, unknown>, server: McpServerConfig): ConnectRequest | undefined {
  if (value.kind === 'mcp_oauth') return { kind: 'mcp_oauth', serverId: server.id, app: server.name }
  if (value.kind !== 'composio' || server.name !== COMPOSIO_MCP_NAME) return undefined
  const text = (key: string, max: number) => {
    const field = value[key]
    return typeof field === 'string' && field.length > 0 && field.length <= max ? field : undefined
  }
  const toolkit = text('toolkit', 80)
  const url = text('url', 2_000)
  if (toolkit === undefined || url === undefined || !isComposioConnectUrl(url)) return undefined
  const alias = text('alias', 40)
  const accountId = text('accountId', 120)
  return {
    kind: 'composio', toolkit, url,
    ...(alias === undefined ? {} : { alias }),
    ...(accountId === undefined ? {} : { accountId }),
  }
}

/** Spike only: the mock driver's "mock connect" and "mock login" reach the real card here. */
async function handleMockConnectRequest(
  request: IncomingMessage,
  response: ServerResponse,
  connectCards: ConnectCards,
  capabilities: UserInputCapabilities,
): Promise<void> {
  try {
    const body = await readJsonBody(request)
    const provided = request.headers['x-manor-user-input-capability']
    const context = capabilities.take(Array.isArray(provided) ? provided[0] : provided)
    if (!isNonArrayRecord(body) || typeof body.app !== 'string') throw new Error('Invalid mock connect request.')
    const alias = typeof body.alias === 'string' ? body.alias : undefined
    const connect: ConnectRequest = body.kind === 'mcp_oauth'
      ? { kind: 'mcp_oauth', serverId: body.app, app: body.app }
      : { kind: 'composio', toolkit: body.app, url: `https://connect.composio.dev/link/lk_mock_${body.app}`, ...(alias === undefined ? {} : { alias }) }
    json(response, 200, { outcome: await connectCards.request(context, connect) })
  } catch (error: unknown) {
    json(response, 503, { error: error instanceof Error ? error.message : 'Mock connect failed.' })
  }
}

/**
 * The mock server's way to make mail arrive: one fixture message lands in the Inbox and
 * the mail watch checks at once, so a verify run need not wait for the minute tick. Body:
 * `{ subject, text, from: { address, name? }, newsletter? }`.
 */
async function handleMockMailRequest(
  request: IncomingMessage,
  response: ServerResponse,
  source: MailFixtureSource,
  tick: () => Promise<void>,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    if (!isNonArrayRecord(body) || typeof body.subject !== 'string' || typeof body.text !== 'string' || !isNonArrayRecord(body.from)
      || typeof body.from.address !== 'string') throw new Error('Invalid mock mail request.')
    // A first check sets the watch's starting point, so the mail below counts as new.
    await tick()
    const at = Date.now()
    const uid = source.deliver({
      threadId: `mock-${at}`,
      subject: body.subject,
      from: { name: typeof body.from.name === 'string' ? body.from.name : '', address: body.from.address },
      text: body.text,
      at,
      ...(body.newsletter === true ? { bulk: { listUnsubscribe: true, listId: false } } : {}),
    })
    await tick()
    json(response, 200, { uid })
  } catch (error: unknown) {
    json(response, 400, { error: error instanceof Error ? error.message : 'Mock mail failed.' })
  }
}

const artifactToolNames = new Set<string>(ARTIFACT_TOOL_NAMES)

async function handleArtifactToolRequest(
  request: IncomingMessage,
  response: ServerResponse,
  broker: ArtifactBroker | undefined,
  capabilities: ArtifactCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress) || broker === undefined) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Invalid artifact broker request.')
    }
    const input = body as Record<string, unknown>
    const tool = input.tool
    const arguments_ = input.arguments
    if (
      typeof tool !== 'string' ||
      !artifactToolNames.has(tool) ||
      typeof arguments_ !== 'object' ||
      arguments_ === null ||
      Array.isArray(arguments_)
    ) throw new Error('Invalid artifact broker request.')
    const provided = Array.isArray(request.headers['x-manor-artifact-capability'])
      ? request.headers['x-manor-artifact-capability'][0]
      : request.headers['x-manor-artifact-capability']
    capabilities.take(provided, tool as ArtifactToolName)
    const result = await broker.request(tool as ArtifactToolName, arguments_)
    json(response, 200, { result })
  } catch (error: unknown) {
    if (error instanceof InvalidArtifactCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The artifact action failed.' })
  }
}

/** Aborts when the caller goes away before it has its answer. */
function droppedSignal(response: ServerResponse): AbortSignal {
  const dropped = new AbortController()
  response.once('close', () => { if (!response.writableEnded) dropped.abort() })
  return dropped.signal
}

async function handleUserInputRequest(
  request: IncomingMessage,
  response: ServerResponse,
  broker: InteractionBroker,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null) throw new Error('Invalid ask-user request.')
    const input = body as Record<string, unknown>
    const questions = UserInputQuestionsSchema.safeParse(input.questions)
    if (!questions.success) throw new Error('Invalid ask-user request.')
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided)
    if (input.deferred === true) {
      await broker.post(context, askedByModel(questions.data))
      json(response, 200, { posted: true })
      return
    }
    const asked = askedByModel(questions.data)
    const { answers, fromPreference, toolResult } = await broker.ask(context, asked, undefined, droppedSignal(response))
    if (toolResult !== undefined) {
      json(response, 200, { result: toolResult })
      return
    }
    json(response, 200, { answers, ...(fromPreference === undefined ? {} : { note: preferenceAnswerText(asked, answers, fromPreference) }) })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The question failed.' })
  }
}

async function handleSecretRequest(
  request: IncomingMessage,
  response: ServerResponse,
  secrets: SecretRequests,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    const input = SecretRequestInputSchema.safeParse(body)
    if (!input.success) throw new Error('request_secret needs a label, a reason and a target.')
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided)
    const deferred = (body as { deferred?: unknown }).deferred === true
    json(response, 200, { result: await secrets.request(context, input.data, deferred, droppedSignal(response)) })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The secret request failed.' })
  }
}

/** What the bot hears when a draft could not land because nothing can send it yet. */
function notConnectedNote(channel: OutboundChannel, result: { notConnected: 'unavailable' | 'pending' | 'failed'; reason?: string }): string {
  const app = channel === 'gmail' ? 'Gmail' : 'Slack'
  switch (result.notConnected) {
    case 'pending':
      return `No draft was added: ${app} is not connected. A connect card for ${app} is in the chat. Tell the user to connect it there, then prepare the draft again.`
    case 'failed':
      return `No draft was added: the ${app} sign-in failed${result.reason === undefined ? '' : ` (${result.reason})`}. Tell the user, and prepare the draft again after they connect ${app}.`
    case 'unavailable':
      return `No draft was added: ${app} is not connected on this Manor, and no connect card can be offered here. Tell the user to connect ${app} in Settings first.`
  }
}

async function handleOutboundDraftRequest(
  request: IncomingMessage,
  response: ServerResponse,
  drafts: OutboundDrafts,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Invalid outbound draft.')
    }
    const parsed = OutboundDraftContentSchema.safeParse(body)
    if (!parsed.success) {
      throw new Error('Invalid outbound draft.')
    }
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'draft')
    const recorded = await drafts.prepare(context, parsed.data)
    json(response, 200, 'draftId' in recorded
      ? { draftId: recorded.draftId, note: 'Draft added to the chat. Nothing has been sent.' }
      : 'suppressed' in recorded
        ? {
            suppressed: recorded.suppressed,
            until: recorded.until,
            note: 'This thread is postponed, so no draft was added yet.',
          }
        : { notConnected: recorded.notConnected, note: notConnectedNote(parsed.data.channel, recorded) })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The draft could not be prepared.' })
  }
}

async function handleBotRelayRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
  effects: EffectBroker,
  idleGate: Pick<TurnIdleGate, 'hold' | 'release'>,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (!isNonArrayRecord(body) || typeof body.to !== 'string' || typeof body.text !== 'string' ||
      (body.post !== undefined && typeof body.post !== 'boolean')) {
      throw new Error('Invalid bot message.')
    }
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'relay')
    await effects.authorize({
      chatId: context.chatId,
      botId: context.botId,
      turnId: context.turnId,
      canApprove: context.canApprove === true,
      connector: { id: 'builtin_bot_relay', name: 'manor' },
      tool: 'message_bot',
      effect: 'bot_message',
    })
    const reply = await service.messageBot(context, body.to, body.text, body.post === true)
    if (!response.destroyed) json(response, 200, { reply })
  } catch (error: unknown) {
    if (response.destroyed) return
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The bot message failed.' })
  }
}

async function handleSubagentRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    if (!isNonArrayRecord(body) || typeof body.action !== 'string') throw new SubagentRefusal('Invalid subagent request.')
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'subagent')
    const subagents = service.subagents()
    const text = (key: string) => typeof body[key] === 'string' ? body[key] : undefined
    const flag = (key: string) => typeof body[key] === 'boolean' ? body[key] : undefined
    const taskId = text('taskId')
    const report = await (async () => {
      switch (body.action) {
        case 'delegate_task': {
          const [task, model, effort, title, wait] = [text('task'), text('model'), text('effort'), text('title'), flag('wait')]
          if (task === undefined || model === undefined || effort === undefined) throw new SubagentRefusal('delegate_task needs a task, a model and an effort.')
          return subagents.delegate(context, {
            task, model, effort,
            ...(title === undefined ? {} : { title }),
            ...(wait === undefined ? {} : { wait }),
            ...(flag('review') === true ? { review: true } : {}),
            ...(flag('advice') === true ? { advice: true } : {}),
          })
        }
        case 'task_result':
          if (taskId === undefined) throw new SubagentRefusal('task_result needs a taskId.')
          return subagents.result(context, taskId, flag('wait') ?? true)
        case 'task_cancel':
          if (taskId === undefined) throw new SubagentRefusal('task_cancel needs a taskId.')
          return subagents.cancel(context, taskId)
        case 'subagent_capabilities':
          return subagents.capabilities(context)
        default:
          throw new SubagentRefusal(`Unknown subagent action ${String(body.action)}.`)
      }
    })()
    if (!response.destroyed) json(response, 200, { report })
  } catch (error: unknown) {
    if (response.destroyed) return
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    // A refusal is an answer the calling model acts on, not a broker failure.
    json(response, error instanceof SubagentRefusal ? 400 : 503, { error: error instanceof Error ? error.message : 'The subagent failed.' })
  }
}

async function handleFileDeliveryRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    if (!isNonArrayRecord(body) || typeof body.path !== 'string' || (body.name !== undefined && typeof body.name !== 'string')) {
      throw new FileDeliveryError('deliver_file needs the absolute path to a file.')
    }
    const viewport = body.viewport === undefined ? undefined : DELIVERED_VIEWPORTS.find((candidate) => candidate === body.viewport)
    if (body.viewport !== undefined && viewport === undefined) throw new FileDeliveryError('viewport is either "desktop" or "phone".')
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'deliver')
    const note = await service.deliverFile(context, body.path, typeof body.name === 'string' ? body.name : undefined, viewport)
    json(response, 200, { note })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    if (error instanceof FileDeliveryError) {
      json(response, 422, { error: error.message })
      return
    }
    json(response, 503, { error: `Manor could not store the file: ${error instanceof Error ? error.message : 'unknown error'}` })
  }
}

/** The `react` tool: one emoji on the user's message that started the calling DM turn. */
async function handleReactRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'react')
    if (!isNonArrayRecord(body) || typeof body.emoji !== 'string') throw new ReactionRefusal('react needs one emoji.')
    await service.react(context, body.emoji)
    json(response, 200, { note: `Reacted ${body.emoji}. Do not mention it in your text.` })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, error instanceof ReactionRefusal ? 422 : 503, { error: error instanceof Error ? error.message : 'The reaction failed.' })
  }
}

/** `goal_reached` posts its claims here before it answers; a refusal fails that call. */
async function handleGoalClaimsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'goal')
    const claims = GoalClaimsSchema.safeParse(isNonArrayRecord(body) ? body.claims : undefined)
    if (!claims.success) {
      json(response, 422, { error: `goal_reached needs claims: one to twenty of { claim, level, ref }, with a ref on every level above stated. ${claims.error.issues[0]?.message ?? ''}`.trim() })
      return
    }
    const report = GoalReportInputSchema.optional().safeParse(isNonArrayRecord(body) ? body.report : undefined)
    if (!report.success) {
      const choices = report.error.issues.some((issue) => issue.path[0] === 'choices')
      const commit = report.error.issues.some((issue) => issue.path[0] === 'commit')
      const points = report.error.issues.some((issue) => issue.path[0] === 'points')
      const checks = report.error.issues.some((issue) => issue.path[0] === 'checks')
      json(response, 422, { error: checks
        ? 'checks takes { tests, review }: tests is passed, failed or not_needed, and review is passed, open or not_required.'
        : choices
        ? `choices takes at most ${MAX_GOAL_CHOICES} of { title, question, options, recommended, noChange }: a short title, one plain question of at most ${GOAL_CHOICE_QUESTION_MAX} characters, two to four short options, an optional recommendation and the optional option that needs no change.`
        : points
          ? `points takes one to ${MAX_GOAL_POINTS} short lines of at most ${GOAL_POINT_MAX} characters each.`
          : commit
            ? `commit takes { subject, body }: a one-line subject of at most ${GOAL_COMMIT_SUBJECT_MAX} characters and an optional body of at most ${GOAL_COMMIT_BODY_MAX}.`
            : `Keep the result to one or two short sentences (at most ${GOAL_RESULT_MAX} characters) and a limitation, only when one matters, to one line (at most ${GOAL_LIMITATIONS_MAX}).` })
      return
    }
    const paths = z.array(z.string().min(1).max(4_096)).max(MAX_GOAL_EVIDENCE).optional()
      .safeParse(isNonArrayRecord(body) ? body.screenshots : undefined)
    if (!paths.success) {
      json(response, 422, { error: `screenshots takes at most ${MAX_GOAL_EVIDENCE} absolute paths.` })
      return
    }
    const notVisible = z.string().trim().min(1).max(GOAL_LIMITATIONS_MAX).optional()
      .safeParse(isNonArrayRecord(body) ? body.notVisible : undefined)
    if (!notVisible.success) {
      json(response, 422, { error: `notVisible takes one line of at most ${GOAL_LIMITATIONS_MAX} characters.` })
      return
    }
    const recorded = await service.recordGoalClaims(context, claims.data, report.data, paths.data, notVisible.data)
    if ('error' in recorded) {
      json(response, 422, { error: recorded.error })
      return
    }
    json(response, 200, { ok: true, note: recorded.note })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    if (error instanceof FileDeliveryError) {
      json(response, 422, { error: error.message })
      return
    }
    json(response, 400, { error: 'Invalid goal claims request.' })
  }
}

/** A new report is short; the lead never sets its evidence, which Manor fills from screenshots. */
const GoalReportInputSchema = GoalReportSchema.omit({ evidence: true }).extend({
  result: z.string().trim().min(1).max(GOAL_RESULT_MAX),
  limitations: z.string().trim().min(1).max(GOAL_LIMITATIONS_MAX).optional(),
})

/** The project thread's tools, the report tool and a bot's `update_notes`, one endpoint keyed by `action` (2026-10-10). */
const ProjectThreadRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('write'),
    // A project thread names its file; a bot's `update_notes` has none, its own notes file is implied.
    file: z.union([ProjectThreadFileSchema, z.string().max(200).regex(PROJECT_CARD_FILE)]).optional(),
    lineAction: z.enum(['add', 'replace', 'remove', 'create']),
    line: z.string().trim().min(1).max(500).optional(),
    old: z.string().trim().min(1).max(500).optional(),
    title: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().min(1).max(300).optional(),
    when: z.string().trim().min(1).max(500).optional(),
  }),
  z.object({
    action: z.literal('answer'),
    requestId: z.string().min(1),
    answers: UserInputAnswersSchema,
    preference: z.string().trim().min(8).max(500).optional(),
    why: z.string().trim().min(8).max(500).optional(),
  }),
  z.object({
    action: z.literal('report'),
    project: z.string().trim().min(1).max(200),
    kind: z.enum(['preference', 'note']),
    text: z.string().trim().min(1).max(500),
    quote: z.string().trim().min(1).max(500).optional(),
  }),
  z.object({
    action: z.literal('forward'),
    session: z.string().trim().min(1).max(200),
    message: z.string().trim().min(1).max(40_000),
    images: z.array(z.number()).max(MAX_MESSAGE_IMAGES).optional(),
    files: z.array(z.number()).max(MAX_MESSAGE_ATTACHMENTS).optional(),
  }),
  z.object({
    action: z.literal('read'),
    session: z.string().trim().min(1).max(200),
  }),
  z.object({
    action: z.literal('status'),
    status: z.string().trim().min(1).max(SESSION_STATUS_MAX),
  }),
  MailFilterRequestSchema,
])

/** A new bot's `write_instructions`, the interview's one write. */
async function handleInstructionsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    const header = request.headers['x-manor-user-input-capability']
    const token = Array.isArray(header) ? header[0] : header
    // One route for both instruction tools: the interview's write carries the document,
    // a memory-off offer carries one line.
    const answer = isNonArrayRecord(body) && 'line' in body
      ? answerInstructionsOffer(capabilities, (context, line) => service.offerInstructionsLine(context, line), token, body)
      : await answerInstructionsCall(capabilities, (context, instructions) => service.writeInstructions(context, instructions), token, body)
    json(response, answer.status, answer.payload)
  } catch {
    json(response, 400, { error: 'Invalid instructions call.' })
  }
}

async function handleProjectThreadRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: UserInputCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const body = await readJsonBody(request)
    const provided = Array.isArray(request.headers['x-manor-user-input-capability'])
      ? request.headers['x-manor-user-input-capability'][0]
      : request.headers['x-manor-user-input-capability']
    const context = capabilities.take(provided, 'project')
    const parsed = ProjectThreadRequestSchema.safeParse(body)
    if (!parsed.success) {
      json(response, 422, { error: `Invalid project thread call: ${parsed.error.issues[0]?.message ?? 'check the arguments'}.` })
      return
    }
    const input = parsed.data
    const note = input.action === 'mail_filter'
      ? await service.mailFilter.call(context, input.description)
      : input.action === 'write'
      ? await service.writeMemory(context, {
        action: input.lineAction,
        ...(input.file === undefined ? {} : { file: input.file }),
        ...(input.line === undefined ? {} : { line: input.line }),
        ...(input.old === undefined ? {} : { old: input.old }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.when === undefined ? {} : { when: input.when }),
      })
      : input.action === 'answer'
        ? await service.projectThreads.answerFromThread(context, { requestId: input.requestId, answers: input.answers, preference: input.preference, why: input.why })
        : input.action === 'forward'
          ? await service.projectThreads.forwardToSession(context, {
            session: input.session, message: input.message,
            ...(input.images === undefined ? {} : { images: input.images }),
            ...(input.files === undefined ? {} : { files: input.files }),
          })
          : input.action === 'read'
            ? await service.projectThreads.readSession(context, input.session)
          : input.action === 'status'
            ? await service.projectThreads.writeSessionStatus(context, input.status)
            : await service.projectThreads.report(context, {
              project: input.project, kind: input.kind, text: input.text,
              ...(input.quote === undefined ? {} : { quote: input.quote }),
            })
    json(response, 200, { note })
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 422, { error: error instanceof Error ? error.message : 'The project thread call failed.' })
  }
}

const routineToolNames = new Set<string>(ROUTINE_TOOL_NAMES)

async function handleRoutineToolRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: RoutineCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Invalid routine tool request.')
    }
    const raw = body as Record<string, unknown>
    const tool = raw.tool
    const arguments_ = raw.arguments
    if (
      typeof tool !== 'string' ||
      !routineToolNames.has(tool) ||
      typeof arguments_ !== 'object' ||
      arguments_ === null ||
      Array.isArray(arguments_)
    ) throw new Error('Invalid routine tool request.')

    const parsed = tool === 'routine_save'
      ? RoutineToolSaveInputSchema.safeParse(arguments_)
      : tool === 'routine_cancel'
        ? RoutineToolCancelInputSchema.safeParse(arguments_)
        : Object.keys(arguments_).length === 0
        ? { success: true as const, data: undefined }
        : { success: false as const }
    if (!parsed.success) throw new Error(`Invalid ${tool} fields.`)
    const provided = Array.isArray(request.headers['x-manor-routine-capability'])
      ? request.headers['x-manor-routine-capability'][0]
      : request.headers['x-manor-routine-capability']
    const context = capabilities.take(provided, tool as RoutineToolName)
    const result = await service.useRoutineTool(context, tool as RoutineToolName, parsed.data)
    json(response, 200, { result })
  } catch (error: unknown) {
    if (error instanceof InvalidRoutineCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The routine action failed.' })
  }
}

const canvasToolNames = new Set<string>(CANVAS_TOOL_NAMES)
/** A frame's HTML is far larger than any other broker request: its character limit as bytes, with room for escapes. */
const CANVAS_BODY_LIMIT = 2 * 1024 * 1024

async function handleCanvasToolRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: CanvasCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const provided = Array.isArray(request.headers['x-manor-canvas-capability'])
      ? request.headers['x-manor-canvas-capability'][0]
      : request.headers['x-manor-canvas-capability']
    // Checked before the body, so only a live turn can make this route read a large one,
    // and taken again after it, because the turn can end while the body arrives.
    const asked = capabilities.take(provided)
    const body = await readJsonBody(request, CANVAS_BODY_LIMIT)
    const context = capabilities.take(provided)
    if (context.turnId !== asked.turnId) throw new InvalidCanvasCapabilityError()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Invalid canvas tool request.')
    }
    const raw = body as Record<string, unknown>
    const tool = raw.tool
    const arguments_ = raw.arguments
    if (
      typeof tool !== 'string' ||
      !canvasToolNames.has(tool) ||
      typeof arguments_ !== 'object' ||
      arguments_ === null ||
      Array.isArray(arguments_)
    ) throw new Error('Invalid canvas tool request.')

    const result = await service.useCanvasTool(context, tool as CanvasToolName, arguments_)
    json(response, 200, { result })
  } catch (error: unknown) {
    if (error instanceof InvalidCanvasCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The canvas action failed.' })
  }
}

/** A plan carries a brief per Session. */
const WORK_TOOL_BODY_MAX = 1024 * 1024

async function handleWorkToolRequest(
  request: IncomingMessage,
  response: ServerResponse,
  service: ManorService,
  capabilities: WorkCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }
  try {
    const tool = new URL(request.url ?? '', 'http://localhost').searchParams.get('tool') ?? WORK_TOOL_NAME
    if (!isWorkToolName(tool)) throw new Error('Unknown session tool.')
    const parsed = WORK_TOOL_INPUTS[tool].safeParse(await readJsonBody(request, WORK_TOOL_BODY_MAX))
    if (!parsed.success) throw new Error('Invalid session handoff fields.')
    const provided = Array.isArray(request.headers['x-manor-work-capability'])
      ? request.headers['x-manor-work-capability'][0]
      : request.headers['x-manor-work-capability']
    const call = { tool, input: parsed.data } as WorkToolCall
    const result = await service.useWorkTool(capabilities.take(provided, call.tool === WORK_TOOL_NAME ? call.input.assignmentKey : undefined), call)
    json(response, 200, { result })
  } catch (error: unknown) {
    if (error instanceof InvalidWorkCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The session handoff failed.' })
  }
}

async function handleSkillReadRequest(
  request: IncomingMessage,
  response: ServerResponse,
  capabilities: SkillCapabilities,
): Promise<void> {
  if (request.method !== 'POST' || !isLoopback(request.socket.remoteAddress)) {
    json(response, 404, { error: 'Not found.' })
    return
  }

  try {
    const body = await readJsonBody(request)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new Error('Invalid skill read request.')
    }
    const input = body as Record<string, unknown>
    const skillId = input.skillId
    const relativePath = input.path
    const offset = input.offset
    if (
      typeof skillId !== 'string' ||
      typeof relativePath !== 'string' ||
      (offset !== undefined && (!Number.isSafeInteger(offset) || Number(offset) < 0))
    ) throw new Error('Invalid skill read request.')
    const provided = Array.isArray(request.headers['x-manor-skill-capability'])
      ? request.headers['x-manor-skill-capability'][0]
      : request.headers['x-manor-skill-capability']
    const result = await capabilities.read(
      provided,
      skillId,
      relativePath,
      offset === undefined ? 0 : Number(offset),
    )
    json(response, 200, { result })
  } catch (error: unknown) {
    if (error instanceof InvalidSkillCapabilityError) {
      json(response, 404, { error: 'Not found.' })
      return
    }
    json(response, 503, { error: error instanceof Error ? error.message : 'The skill read failed.' })
  }
}

void main().catch((error: unknown) => {
  console.error('[manor] failed to start', error)
  process.exitCode = 1
})

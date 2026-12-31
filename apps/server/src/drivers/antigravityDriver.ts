import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ANTIGRAVITY_COMPACT_TOKENS,
  ANTIGRAVITY_MODEL_PREFIX,
  REASONING_LIMIT,
  mcpHttpUrl,
  type BotConfig,
  type AttachedMcpServer,
  type Driver,
  type RuntimeEvent,
  type TodoItem,
  type TurnHandle,
  type TurnInput,
} from '@manor/contracts'
import { AsyncQueue } from '../asyncQueue.js'
import { botTurnEnv, appendChildErrorTail, attachedMcpEnvironment, redactGrantedEnvValues } from '../childEnv.js'
import { catchUpStyle, composeCatchUp } from '../composer.js'
import { mcpHttpHeaderEnvMap } from '../mcp/httpHeaders.js'
import { type JsonRecord } from '../mcp/stdio.js'
import { materialiseImages } from '../turnContext.js'
import { AcpConnection, AcpError, METHOD_NOT_FOUND } from './acpConnection.js'
import { cliShutdownStarted, cliTreeGone, terminateCliTree, trackCliChild } from './childTermination.js'
import { redactEvent, spawnDetached, turnCatchUp, type ChildLike } from './cliTurn.js'
import { withEditOrigins } from './edits.js'
import {
  callResult,
  describeCall,
  failedReply,
  failureOf,
  failureText,
  limitResetsAt,
  mayBeFailedReply,
  mcpCall,
  mergeToolCall,
  modelOption,
  modelsFromSession,
  planOf,
  requestFailure,
  startsSchedule,
  thinkingChoice,
  turnUsage,
  type AntigravityFailure,
  type AntigravityToolCall,
} from './antigravityProtocol.js'
import { acpArgs, createAntigravityRuntime, initializeParams, offers, record, type AntigravityRuntimeOptions } from './antigravityRuntime.js'
import { collectGeneratedImages } from './generatedImages.js'
import { createResumedContext, type PreparedContext } from './resumedContext.js'
import { RESUME_FAILURE_PREFIX } from './resumeFailure.js'
import { ANTIGRAVITY_COMPACT_COMMAND, compactTurnInput } from './sessionCompact.js'
import { todosFromToolInput } from './todos.js'
import { bindIdleClock, resolveTurnTimeouts, startTurnTimers, watchInFlightTools, type TurnIdleGate } from './turnTimers.js'

export interface AntigravityDriverOptions extends AntigravityRuntimeOptions {
  bots: () => readonly BotConfig[]
  timeoutMs?: number
  idleTimeoutMs?: number
  /** Time a stopped turn gets to end itself before its process is ended. */
  stopGraceMs?: number
  /** Time the agent gets to take an addition to a running turn. */
  steeringTimeoutMs?: number
  idleGate?: TurnIdleGate
  /** A reply was spent on the account: its limits moved. */
  onSpend?: () => void
}

const STOP_GRACE_MS = 1_000
const STEERING_TIMEOUT_MS = 10_000
const TITLE_MAX = 200
/**
 * Gemini says what it is doing in its thinking, so between steps the user saw only tool
 * rows. Asked for it, it writes one sentence of reply text before each step instead.
 */
export const ANTIGRAVITY_PROGRESS_RULE = 'While you work, before each new step or group of tool calls, write one short sentence to the user in your reply text, not in your thinking: what you found and what you do next. Keep it to one sentence, then call the tools.'
/** Compactions one turn may ask for, so a history that does not shrink cannot loop. */
const TURN_COMPACTIONS_MAX = 2

/** Antigravity answers people. Google's terms leave other uses unclear or rule them out, so Manor starts none. */
export const ANTIGRAVITY_ATTENDED_ONLY = 'Antigravity in Manor only answers while you are in the conversation. Pick another provider for this.'

/** The review bot's own turns act and approve; only a read-only `delegate_task` reviewer runs here. */
export const ANTIGRAVITY_NO_REVIEW = 'The review bot does not run on Antigravity in Manor. Pick another model for this bot.'

/**
 * Whether the runtime's own tools may change things. A connector is no reason: each
 * call to one is decided by itself.
 */
const mayAct = (input: TurnInput): boolean =>
  input.readOnly !== true && (
    input.manorFollowUp === true ||
    input.repoPaths.length > 0 ||
    input.bot.allowedTools.length > 0)

const SEALED_AGENT = 'manor-sealed'

/**
 * A sealed turn's own home, inside its scratch folder, which the caller deletes. The CLI
 * keeps every conversation and picture in its home, so this one goes with the folder. Its
 * default agent reads, writes and runs commands; the one written here holds no tool.
 */
const sealedHome = (input: TurnInput): string => path.join(input.cwd, 'antigravity-home')
async function writeSealedAgent(home: string): Promise<void> {
  const dir = path.join(home, 'config', 'agents')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, `${SEALED_AGENT}.md`),
    `---\nname: ${SEALED_AGENT}\ndescription: Answers without tools.\nmainAgent: true\nsubagent: false\ntools: []\n---\nAnswer the user.\n`, 'utf8')
}

export function buildAntigravityArgs(input: TurnInput): string[] {
  if (input.sealed !== undefined) return [...acpArgs(sealedHome(input)), '--sandbox', '--agent', SEALED_AGENT]
  return [...acpArgs(), ...(mayAct(input) ? [] : ['--sandbox']), ...input.repoPaths.flatMap((repoPath) => ['--add-dir', repoPath])]
}

/**
 * The turn's connectors in the protocol's own form, each with only the values it asks
 * for. The program's own environment, which its shell shares, holds none of them.
 */
export function antigravityMcpServers(attached: readonly AttachedMcpServer[], env: NodeJS.ProcessEnv): JsonRecord[] {
  const excluded = attached.find(({ disabledTools }) => disabledTools.length > 0)
  if (excluded !== undefined) {
    throw new Error(`Antigravity cannot enforce disabled MCP tools for ${excluded.server.name}; attach it without exclusions or use another provider`)
  }
  return attached.map(({ server, runtimeEnv }) => {
    const url = mcpHttpUrl(server)
    if (url !== undefined) {
      const headers = Object.entries(mcpHttpHeaderEnvMap(server)).flatMap(([name, key]) => {
        const value = env[key]
        return value === undefined ? [] : [{ name, value }]
      })
      return { type: 'http', name: server.name, url, headers }
    }
    return {
      name: server.name,
      command: server.command,
      args: server.args,
      env: [...new Set([...server.envKeys, ...Object.keys(runtimeEnv ?? {})])].flatMap((name) => {
        const value = env[name]
        return value === undefined ? [] : [{ name, value }]
      }),
    }
  })
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

const imageBlocks = async (paths: readonly string[]): Promise<JsonRecord[]> => (await Promise.all(paths.map(async (file) => {
  const mimeType = IMAGE_TYPES[path.extname(file).toLowerCase()]
  const data = mimeType === undefined ? undefined : await readFile(file).catch(() => undefined)
  return data === undefined ? [] : [{ type: 'image', mimeType, data: data.toString('base64') }]
}))).flat()

/** The runtime ends a turn without a word once a call was refused, so it is told to go on, this often. */
const MAX_AFTER_REFUSAL = 3
const AFTER_REFUSAL = '[Manor] That action is not available in this conversation. Go on without it and answer the user.'

/** Sent once after a compaction the agent did not go on from by itself. */
const AFTER_COMPACTION = '[Manor] Manor paused your work to compact the conversation history. This is not a new request. Continue exactly where you stopped, and act first on anything the user wrote in the meantime. Do not repeat finished work or external actions. If the work is already finished, give the user your final answer.'

/** The chat's model left the account; the conversation itself is fine. */
class ModelGone extends Error {}

const refusedTurn = (message: string): TurnHandle => {
  const queue = new AsyncQueue<RuntimeEvent>()
  queue.push({ type: 'error', message })
  queue.close()
  return { events: queue, stop: () => undefined }
}

/** Google's Antigravity CLI over the Agent Client Protocol, one process per turn. */
export function createAntigravityDriver(options: AntigravityDriverOptions): Driver {
  const runtime = createAntigravityRuntime(options)
  const timeouts = resolveTurnTimeouts(options)
  // With a system prompt the persona goes along every turn; without one it sits in the history.
  const withSystemPrompt = createResumedContext({ retainsCharacter: false })
  const inHistory = createResumedContext({ retainsCharacter: true })

  return {
    describeRuntime: () => runtime.describe(),
    describeAccount: () => runtime.account(),
    startSignIn: () => runtime.startSignIn(),
    signOut: () => runtime.signOut(),
    installCommand: () => runtime.installCommand(),
    readProviderUsage: () => runtime.readUsage(),

    compactSession(input) {
      withSystemPrompt.forget(input.sessionId)
      inHistory.forget(input.sessionId)
      return runTurn(compactTurnInput(input), ANTIGRAVITY_COMPACT_COMMAND)
    },

    startTurn(input: TurnInput): TurnHandle {
      if ((input.infrastructure === true && input.delegated !== true) || input.unattended === true) return refusedTurn(ANTIGRAVITY_ATTENDED_ONLY)
      if (input.review === true) return refusedTurn(ANTIGRAVITY_NO_REVIEW)
      return runTurn(input)
    },
  }

  /** `command` replaces the turn's own message with one of the runtime's commands. */
  function runTurn(input: TurnInput, command?: string): TurnHandle {
    const queue = new AsyncQueue<RuntimeEvent>()
    const startedAt = Date.now()
    const program = runtime.command()
    const attached = input.mcpServers ?? []
    const { sourceEnv, grantedKeys } = attachedMcpEnvironment(attached)
    const redact = (message: string) => redactGrantedEnvValues(message, sourceEnv, grantedKeys)
    const workDir = path.join(input.cwd, `antigravity-${input.bot.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`)
    const acts = mayAct(input)
    // A sealed turn has no steps to report between.
    const character = input.sealed === undefined ? `${input.bot.character}\n\n${ANTIGRAVITY_PROGRESS_RULE}` : input.bot.character
    const writeModels = runtime.modelWriter()
    const notePlan = runtime.planNoter()
    const noteSuccess = runtime.successNoter()

    let child: ChildLike | undefined
    let connection: AcpConnection | undefined
    let context: PreparedContext | undefined
    let sessionId: string | undefined
    let initialized: JsonRecord = {}
    /** Set once the prompt is out: what a resumed session replays before it is not this turn. */
    let prompting = false
    let stopped = false
    let settled = false
    /** Ends a stopped turn before its grace runs out. */
    let endStop: (() => void) | undefined
    let stderr = ''

    const push = (event: RuntimeEvent) => {
      if (settled || stopped) return
      toolIdle.see(event)
      const located = event.type === 'tool_result' && event.edits !== undefined
        ? { ...event, edits: withEditOrigins(event.edits, workDir, input.repoPaths) } : event
      queue.push(redactEvent(located, redact))
    }

    const finish = () => {
      if (settled) return
      settled = true
      timers.clear()
      child?.stdin?.end()
      void terminateCliTree(child).then(() => queue.close())
    }

    const fail = (message: string, usageLimit?: { resetsAt?: number }) => {
      if (settled || stopped) return
      push({ type: 'error', message, ...(usageLimit === undefined ? {} : { usageLimit }) })
      finish()
    }

    const clock = startTurnTimers(timeouts, fail)
    const timers = bindIdleClock(options.idleGate, input.threadId, input.bot.id, clock)
    const toolIdle = watchInFlightTools(timers)

    // -- What the agent says -------------------------------------------------

    let messageIndex = 0
    let messageText = ''
    /** How much of the message went out; nothing while it may turn out to be an error. */
    let sent = 0
    let lastText = ''
    /** Manor refused a call and the agent has said nothing since. */
    let refusedLast = false
    /** The agent's last act was a message, not a call. */
    let answered = false
    /** A compaction ended the agent's work and it has done nothing since. */
    let idle = false
    let failedText: string | undefined
    let thought = ''

    const messageId = () => `antigravity_message_${messageIndex}`
    const endThought = () => {
      const text = thought.trim().slice(0, REASONING_LIMIT)
      thought = ''
      if (text.length > 0) push({ type: 'reasoning', text })
    }
    const think = (chunk: string) => {
      if (thought.length === 0) endMessage()
      thought += chunk
      // The runtime thinks in paragraphs; each shows as soon as it is whole.
      if (thought.endsWith('\n\n')) endThought()
    }
    const say = (chunk: string) => {
      const added = messageText.length === 0 ? chunk.trimStart() : chunk
      if (added.length === 0) return
      endThought()
      refusedLast = false
      answered = true
      idle = false
      if (messageText.length === 0) messageIndex += 1
      messageText += added
      if (mayBeFailedReply(messageText)) return
      push({ type: 'delta', messageId: messageId(), text: messageText.slice(sent) })
      sent = messageText.length
    }
    const endMessage = () => {
      endThought()
      const text = messageText
      messageText = ''
      const unsent = text.slice(sent)
      sent = 0
      if (text.trim().length === 0) return
      failedText = failedReply(text)
      if (failedText !== undefined) return
      if (unsent.length > 0) push({ type: 'delta', messageId: messageId(), text: unsent })
      push({ type: 'message', messageId: messageId(), text })
      lastText = text
    }

    // -- What the agent does -------------------------------------------------

    const calls = new Map<string, AntigravityToolCall>()
    const announced = new Set<string>()
    const ended = new Set<string>()
    let plan = ''
    let usedTools = false

    const publishPlan = (todos: TodoItem[] | undefined) => {
      if (todos === undefined || JSON.stringify(todos) === plan) return
      plan = JSON.stringify(todos)
      push({ type: 'todo_update', todos })
    }

    const seeCall = (update: JsonRecord): AntigravityToolCall | undefined => {
      const id = update['toolCallId']
      const call = mergeToolCall(typeof id === 'string' ? calls.get(id) : undefined, update)
      // A question the runtime would ask in its own window; `decide` answers it.
      if (call === undefined || ended.has(call.id) || isQuestion(call)) return call
      if (!calls.has(call.id)) {
        answered = false
        idle = false
      }
      calls.set(call.id, call)
      const steps = planOf(call)
      if (steps !== undefined) {
        if (steps !== 'plan') publishPlan(steps)
        return call
      }
      const known = Object.keys(call.input).length > 0 || call.path !== undefined || call.status !== 'pending'
      if (!announced.has(call.id) && known) {
        announced.add(call.id)
        usedTools = true
        endMessage()
        push({ type: 'tool_use', toolCallId: call.id, ...describeCall(call, attached) })
      }
      const result = callResult(call)
      if (result !== undefined) {
        ended.add(call.id)
        push(result)
      }
      return call
    }

    const update = (change: JsonRecord) => {
      switch (change['sessionUpdate']) {
        case 'agent_message_chunk':
        case 'agent_thought_chunk': {
          const content = record(change['content'])
          if (content['type'] !== 'text' || typeof content['text'] !== 'string') return
          if (change['sessionUpdate'] === 'agent_message_chunk') say(content['text'])
          else think(content['text'])
          return
        }
        case 'tool_call':
        case 'tool_call_update':
          seeCall(change)
          return
        case 'plan':
          publishPlan(todosFromToolInput({ todos: change['entries'] }))
          return
        case 'usage_update': {
          // One follows each reply of the model, so whatever it says next is a new message.
          endMessage()
          const { used, size } = change
          if (typeof used !== 'number' || used <= 0) return
          contextTokens = used
          if (typeof size === 'number' && size > 0) contextWindow = size
          push({ type: 'context', contextTokens, ...contextScale() })
          options.onSpend?.()
          compactIfFull(used)
        }
      }
    }

    /**
     * The runtime's own compaction comes far later, so Manor sends its `/compact` into the
     * running turn once a reply passes the threshold, as Claude's own CLI does. It ends the
     * running prompt, and the agent goes on by itself only when a command it left running
     * ends; otherwise `run` asks it to.
     */
    let compactions = 0
    /** The `/compact` no reading has judged yet. */
    let compaction: { replied: boolean } | undefined
    let compacted = false
    const compactIfFull = (used: number) => {
      if (compaction !== undefined) {
        // Only a history that shrank below the threshold proves the compaction.
        if (used < ANTIGRAVITY_COMPACT_TOKENS) {
          compaction = undefined
          compacted = true
          push({ type: 'compaction', phase: 'end', contextTokens: used })
          return
        }
        // The compaction reads the full history itself, so only a step after it shows that nothing shrank.
        if (!compaction.replied || idle) return
        compaction = undefined
        push({ type: 'compaction', phase: 'failed' })
      }
      if (command !== undefined || !prompting || closed || stopped || settled || connection === undefined) return
      if (compactions >= TURN_COMPACTIONS_MAX || used < ANTIGRAVITY_COMPACT_TOKENS) return
      if (contextWindow === undefined || contextWindow <= ANTIGRAVITY_COMPACT_TOKENS) return
      compactions += 1
      const asked = { replied: false }
      compaction = asked
      push({ type: 'compaction', phase: 'start' })
      // Here, not on the proof: a Stop or failure before that must not keep it.
      context?.invalidate()
      const addition = prompt(connection, [{ type: 'text', text: ANTIGRAVITY_COMPACT_COMMAND }]).then((reply) => {
        // Already judged, the agent went on by itself.
        if (compaction === asked) {
          asked.replied = true
          idle = true
        }
        return reply
      }, (error: unknown) => {
        if (compaction === asked) {
          compaction = undefined
          push({ type: 'compaction', phase: 'failed' })
        }
        // Refused, it leaves the turn as it was.
        if (error instanceof AcpError) return undefined
        throw error
      })
      addition.catch(() => undefined)
      additions.push(addition)
    }
    /** What the runtime reported spent, per prompt. */
    const spent: unknown[] = []
    let contextTokens: number | undefined
    let contextWindow: number | undefined
    const contextScale = () => contextWindow === undefined ? {} : {
      contextWindow,
      ...(contextWindow > ANTIGRAVITY_COMPACT_TOKENS ? { autoCompactTokens: ANTIGRAVITY_COMPACT_TOKENS } : {}),
    }

    const isQuestion = (call: AntigravityToolCall): boolean => call.id.startsWith('interaction_')

    const allows = (call: AntigravityToolCall): boolean => {
      if (input.sealed !== undefined) return false
      // Only the user answers a question, and only through Manor's own card.
      if (isQuestion(call)) return false
      const mcp = mcpCall(call, attached)
      if (mcp !== undefined) return mcp.server !== undefined
      // Nothing is left to fire it: the process ends with the turn.
      if (startsSchedule(call)) return false
      return acts || ['read', 'search', 'fetch', 'think'].includes(call.kind ?? '')
    }

    const decide = (params: JsonRecord): JsonRecord => {
      const choices = Array.isArray(params['options']) ? params['options'].map(record) : []
      const ours = prompting && !stopped && !settled && params['sessionId'] === sessionId
      const call = !ours ? undefined : seeCall(record(params['toolCall']))
      const allowed = call !== undefined && allows(call)
      if (ours && !allowed) refusedLast = true
      const choice = choices.find((entry) => entry['kind'] === (allowed ? 'allow_once' : 'reject_once'))
      return { outcome: choice === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: choice['optionId'] } }
    }

    // -- The turn ------------------------------------------------------------

    /** Ends the turn on what a request or Google's own message said went wrong. */
    const failWith = (failure: AntigravityFailure, detail: string, resuming: boolean) => {
      if (settled || stopped) return
      runtime.noteFailure(failure, detail)
      if (failure === 'limit') {
        const resetsAt = limitResetsAt(detail)
        fail(failureText(failure, resetsAt), resetsAt === undefined ? {} : { resetsAt })
      } else if (failure !== 'other') fail(failureText(failure))
      else fail(resuming ? `${RESUME_FAILURE_PREFIX}${detail}` : detail)
    }

    const open = async (acp: AcpConnection, capabilities: JsonRecord, mcpServers: JsonRecord[]): Promise<JsonRecord> => {
      const appends = record(record(record(capabilities['_meta'])['antigravity'])['systemPrompt'])['append'] === true
      context = (appends ? withSystemPrompt : inHistory)(input)
      const params: JsonRecord = {
        cwd: workDir,
        mcpServers,
        ...(appends ? { _meta: { antigravity: { systemPrompt: { append: character } } } } : {}),
      }
      if (input.sessionId === undefined) {
        const session = await acp.request('session/new', params)
        if (typeof session['sessionId'] !== 'string') throw new Error('Antigravity did not start a conversation')
        sessionId = session['sessionId']
        if (!appends) firstWords = `${character}\n\n`
        return session
      }
      const method = offers(record(capabilities['sessionCapabilities'])['resume']) ? 'session/resume'
        : capabilities['loadSession'] === true ? 'session/load' : undefined
      if (method === undefined) throw new Error('this version cannot resume a conversation')
      sessionId = input.sessionId
      return acp.request(method, { ...params, sessionId })
    }
    let firstWords = ''

    /** Puts the session on the turn's model and effort, and refuses to run on another model. */
    const choose = async (acp: AcpConnection, opened: JsonRecord): Promise<string | undefined> => {
      let session = opened
      const option = modelOption(session['configOptions'])
      const older = record(session['models'])
      let current = option?.current ?? (typeof older['currentModelId'] === 'string' ? older['currentModelId'] : undefined)
      const wanted = input.bot.model?.startsWith(ANTIGRAVITY_MODEL_PREFIX) === true ? input.bot.model.slice(ANTIGRAVITY_MODEL_PREFIX.length) : undefined
      if (wanted !== undefined && wanted !== current) {
        // A resumed session may not repeat what it offers; it then still takes or refuses the choice.
        const silent = input.sessionId !== undefined && option === undefined && session['models'] === undefined
        const offered = option?.choices.map((choice) => choice.value)
          ?? (Array.isArray(older['availableModels']) ? older['availableModels'].map((model) => record(model)['modelId']) : [])
        if (!silent && !offered.includes(wanted)) throw new ModelGone(`This Google account does not offer ${wanted}. Pick another model.`)
        if (option === undefined && !silent) await acp.request('session/set_model', { sessionId, modelId: wanted })
        else session = { ...session, ...await acp.request('session/set_config_option', { sessionId, configId: option?.id ?? 'model', value: wanted }) }
        current = wanted
      }
      const models = modelsFromSession(session, runtime.models.read(), false)
      if (models !== undefined) writeModels(models)
      const thinking = thinkingChoice(session['configOptions'], input.bot.effort)
      if (thinking !== undefined) await acp.request('session/set_config_option', { sessionId, configId: thinking.id, value: thinking.value })
      return current
    }

    const settle = async (reply: JsonRecord, model: string | undefined) => {
      endMessage()
      if (settled || stopped) return
      const refused = reply['stopReason'] === 'refusal'
      if (refused || failedText !== undefined) {
        const said = failedText ?? lastText
        const failure = failureOf(said)
        // The runtime ends a turn this way only for a spent limit.
        failWith(refused && failure === 'other' ? 'limit' : failure, said, false)
        return
      }
      if (reply['stopReason'] === 'cancelled') return fail('Antigravity ended the turn early')
      noteSuccess(initialized)
      const open = [...announced].filter((id) => !ended.has(id)).map((id) => calls.get(id)!)
      if (open.length > 0) {
        for (const call of open) push({ type: 'tool_result', toolCallId: call.id, outcome: 'stopped' })
        const gone = await cliTreeGone(child)
        const titles = open.map((call) => {
          const { subject, detail, tool } = describeCall(call, attached)
          return redact(subject ?? detail ?? tool).slice(0, TITLE_MAX)
        })
        push({ type: 'background_stopped', titles, ...(gone ? {} : { unconfirmed: true }) })
      }
      for (const image of await collectGeneratedImages([workDir], startedAt)) push({ type: 'attachment', image })
      if (settled || stopped) return
      if (command === undefined) context?.confirm(sessionId)
      const usage = turnUsage(spent)
      push({
        type: 'result',
        text: lastText,
        ...(usage === undefined ? {} : { usage }),
        ...(contextTokens !== undefined ? { contextTokens } : usage === undefined || usedTools ? {} : { contextTokens: usage.inputTokens }),
        ...contextScale(),
        ...(model === undefined ? {} : { reportedModel: `${ANTIGRAVITY_MODEL_PREFIX}${model}` }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(compacted ? { compacted: true as const } : {}),
      })
      finish()
    }

    const takesImages = () => record(record(initialized['agentCapabilities'])['promptCapabilities'])['image'] === true

    /** The newest prompt's reply; a refused one leaves the reply of the prompt before it. */
    let answering: Promise<JsonRecord> | undefined
    /** Prompts added to the running turn; undefined for one the agent refused. */
    const additions: Promise<JsonRecord | undefined>[] = []
    /** The last prompt is answered: the turn takes no more. */
    let closed = false

    const prompt = (acp: AcpConnection, blocks: JsonRecord[]): Promise<JsonRecord> => {
      const before = answering
      const asked = acp.request('session/prompt', { sessionId, prompt: blocks }).then((reply) => {
        endMessage()
        spent.push(reply['usage'])
        return reply
      })
      answering = asked.catch((error: unknown) => {
        if (error instanceof AcpError && before !== undefined) return before
        throw error
      })
      answering.catch(() => undefined)
      return asked
    }

    /**
     * A prompt sent while another runs joins its work: the agent answers the running
     * prompt at once, keeps its commands going and ends the turn on the newest one.
     */
    const steer: NonNullable<TurnHandle['steer']> = async (event) => {
      const running = () => command === undefined && prompting && !closed && !stopped && !settled
      if (!running()) return 'refused'
      const files = await materialiseImages(input.cwd, [event])
      const images = takesImages() ? await imageBlocks(files) : []
      if (!running() || connection === undefined || answering === undefined) return 'refused'
      const text = composeCatchUp({
        events: [event], bots: options.bots(), isFullCatchUp: false,
        ...catchUpStyle(input),
        imagePaths: images.length === files.length ? [] : files,
      })
      const before = answering
      const added = prompt(connection, [{ type: 'text', text }, ...images])
      let outcome: 'accepted' | 'refused' | 'uncertain' | undefined
      // Refused before it was taken, it leaves the turn as it was; after that its error is the turn's.
      const addition = added.catch((error: unknown) => {
        if (outcome !== 'accepted' && error instanceof AcpError) return undefined
        throw error
      })
      addition.catch(() => undefined)
      additions.push(addition)
      return new Promise((resolve) => {
        const decide = (next: 'accepted' | 'refused' | 'uncertain') => {
          clearTimeout(timer)
          outcome ??= next
          resolve(outcome)
        }
        const timer = setTimeout(() => decide('uncertain'), options.steeringTimeoutMs ?? STEERING_TIMEOUT_MS)
        before.then(() => decide('accepted'), () => undefined)
        added.then(() => decide('accepted'), (error: unknown) => decide(error instanceof AcpError ? 'refused' : 'uncertain'))
      })
    }

    const run = async () => {
      const mcpServers = antigravityMcpServers(attached, botTurnEnv(sourceEnv, grantedKeys))
      await mkdir(workDir, { recursive: true })
      if (input.sealed !== undefined) await writeSealedAgent(sealedHome(input))
      if (settled || stopped) return
      if (cliShutdownStarted()) return fail('server is shutting down')
      if (!path.isAbsolute(program)) return fail('Antigravity is not installed. Install it under Settings, Providers.')
      const outdated = await runtime.outdated()
      if (settled || stopped) return
      if (outdated !== undefined) return fail(outdated)
      const spawned = spawnDetached(program, buildAntigravityArgs(input), { cwd: workDir, env: botTurnEnv(sourceEnv) })
      child = spawned
      trackCliChild(spawned)
      input.onStage?.('processStarted')
      // A slow reader pauses the agent instead of buffering without limit.
      queue.throttle(spawned.stdout)
      const acp = new AcpConnection(spawned, {
        activity: () => timers.touch(),
        stderr: (text) => { stderr = appendChildErrorTail(stderr, text, redact) },
        notification: (method, params) => {
          if (method === 'session/update' && prompting && params['sessionId'] === sessionId) update(record(params['update']))
        },
        request: async (method, params) => {
          if (method === 'session/request_permission') return decide(params)
          throw new AcpError(`Manor does not offer ${method}`, METHOD_NOT_FOUND, undefined)
        },
      })
      connection = acp
      let resuming = false
      try {
        initialized = await acp.request('initialize', initializeParams())
        input.onStage?.('processInitialized')
        const capabilities = record(initialized['agentCapabilities'])
        const imagesPromise = takesImages() ? imageBlocks(input.imagePaths ?? []) : Promise.resolve<JsonRecord[]>([])
        void imagesPromise.catch(() => undefined)
        resuming = input.sessionId !== undefined
        const opened = await open(acp, capabilities, mcpServers)
        notePlan(opened)
        resuming = false
        input.onStage?.('threadReady')
        const [model, fileImages] = await Promise.all([choose(acp, opened), imagesPromise])
        if (settled || stopped) return
        const sealedImages = input.sealed?.images ?? []
        if (sealedImages.length > 0 && !takesImages()) return fail('This version of Antigravity takes no pictures. Ask without one.')
        const images = [...fileImages, ...sealedImages.map((image) => ({ type: 'image', ...image }))]
        const text = command ?? `${firstWords}${turnCatchUp(images.length === (input.imagePaths?.length ?? 0) ? { ...input, imagePaths: [] } : input, options.bots, context?.contextBlock)}`
        prompting = true
        let reply = await prompt(acp, [{ type: 'text', text }, ...images])
        let refusals = 0
        while (!settled && !stopped) {
          const addition = additions.shift()
          if (addition !== undefined) reply = await addition ?? reply
          else if (idle && !answered && reply['stopReason'] === 'end_turn') {
            idle = false
            reply = await prompt(acp, [{ type: 'text', text: AFTER_COMPACTION }])
          } else if (refusedLast && reply['stopReason'] === 'end_turn' && refusals < MAX_AFTER_REFUSAL) {
            refusals += 1
            refusedLast = false
            reply = await prompt(acp, [{ type: 'text', text: AFTER_REFUSAL }])
          } else break
        }
        closed = true
        await settle(reply, model)
      } catch (error) {
        endMessage()
        const { failure, message } = requestFailure(error)
        const tail = error instanceof AcpError || error instanceof ModelGone ? '' : stderr.trim().split('\n').at(-1) ?? ''
        failWith(failure, tail.length > 0 ? `${message}: ${tail}` : message, resuming)
      }
      endStop?.()
    }
    void run().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))

    return {
      events: queue,
      steer,
      stop() {
        if (stopped || settled) return
        stopped = true
        if (connection === undefined || !prompting) return finish()
        // The runtime closes its own work first, so the conversation stays whole for the next turn.
        connection.notify('session/cancel', { sessionId })
        const grace = setTimeout(finish, options.stopGraceMs ?? STOP_GRACE_MS)
        grace.unref?.()
        endStop = () => {
          clearTimeout(grace)
          finish()
        }
      },
    }
  }
}

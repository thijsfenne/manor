import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ANTIGRAVITY_MODEL_PREFIX,
  mcpHttpUrl,
  type AgentConfig,
  type AttachedMcpServer,
  type Driver,
  type RuntimeEvent,
  type TodoItem,
  type TurnHandle,
  type TurnInput,
  type Usage,
} from '@manor/contracts'
import { AsyncQueue } from '../asyncQueue.js'
import { agentTurnEnv, appendChildErrorTail, attachedMcpEnvironment, redactGrantedEnvValues } from '../childEnv.js'
import { mcpHttpHeaderEnvMap } from '../mcp/httpHeaders.js'
import { type JsonRecord } from '../mcp/stdio.js'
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
  mayBeFailedReply,
  mcpCall,
  mergeToolCall,
  modelOption,
  modelsFromSession,
  planOf,
  promptUsage,
  requestFailure,
  startsSchedule,
  thinkingChoice,
  type AntigravityFailure,
  type AntigravityToolCall,
} from './antigravityProtocol.js'
import { acpArgs, createAntigravityRuntime, initializeParams, offers, record, type AntigravityRuntimeOptions } from './antigravityRuntime.js'
import { collectGeneratedImages } from './generatedImages.js'
import { createResumedContext, type PreparedContext } from './resumedContext.js'
import { RESUME_FAILURE_PREFIX } from './resumeFailure.js'
import { todosFromToolInput } from './todos.js'
import { bindIdleClock, resolveTurnTimeouts, startTurnTimers, watchInFlightTools, type TurnIdleGate } from './turnTimers.js'

export interface AntigravityDriverOptions extends AntigravityRuntimeOptions {
  agents: () => readonly AgentConfig[]
  timeoutMs?: number
  idleTimeoutMs?: number
  /** Time a stopped turn gets to end itself before its process is ended. */
  stopGraceMs?: number
  idleGate?: TurnIdleGate
}

const STOP_GRACE_MS = 1_000
const TITLE_MAX = 200

/** Antigravity answers people. Google's terms leave other uses unclear or rule them out, so Manor starts none. */
export const ANTIGRAVITY_ATTENDED_ONLY = 'Antigravity in Manor only answers while you are in the conversation. Pick another provider for this.'

export const ANTIGRAVITY_NO_REVIEW = 'Antigravity does not review code in Manor. Pick another model for this agent.'

/**
 * Whether the runtime's own tools may change things. A connector is no reason: each
 * call to one is decided by itself.
 */
const mayAct = (input: TurnInput): boolean =>
  input.manorFollowUp === true ||
  input.repoPaths.length > 0 ||
  input.agent.allowedTools.length > 0

export function buildAntigravityArgs(input: TurnInput): string[] {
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

    startTurn(input: TurnInput): TurnHandle {
      if ((input.infrastructure === true && input.delegated !== true) || input.unattended === true) return refusedTurn(ANTIGRAVITY_ATTENDED_ONLY)
      if (input.review === true) return refusedTurn(ANTIGRAVITY_NO_REVIEW)
      return runTurn(input)
    },
  }

  function runTurn(input: TurnInput): TurnHandle {
    const queue = new AsyncQueue<RuntimeEvent>()
    const startedAt = Date.now()
    const command = runtime.command()
    const attached = input.mcpServers ?? []
    const { sourceEnv, grantedKeys } = attachedMcpEnvironment(attached)
    const redact = (message: string) => redactGrantedEnvValues(message, sourceEnv, grantedKeys)
    const workDir = path.join(input.cwd, `antigravity-${input.agent.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`)
    const acts = mayAct(input)
    const writeModels = runtime.modelWriter()

    let child: ChildLike | undefined
    let connection: AcpConnection | undefined
    let context: PreparedContext | undefined
    let sessionId: string | undefined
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

    const fail = (message: string) => {
      if (settled || stopped) return
      push({ type: 'error', message })
      finish()
    }

    const clock = startTurnTimers(timeouts, fail)
    const timers = bindIdleClock(options.idleGate, input.threadId, input.agent.id, clock)
    const toolIdle = watchInFlightTools(timers)

    // -- What the agent says -------------------------------------------------

    let messageIndex = 0
    let messageText = ''
    /** How much of the message went out; nothing while it may turn out to be an error. */
    let sent = 0
    let lastText = ''
    /** Manor refused a call and the agent has said nothing since. */
    let refusedLast = false
    let failedText: string | undefined

    const messageId = () => `antigravity_message_${messageIndex}`
    const say = (chunk: string) => {
      refusedLast = false
      if (messageText.length === 0) messageIndex += 1
      messageText += chunk
      if (mayBeFailedReply(messageText)) return
      push({ type: 'delta', messageId: messageId(), text: messageText.slice(sent) })
      sent = messageText.length
    }
    const endMessage = () => {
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
        case 'agent_message_chunk': {
          const content = record(change['content'])
          if (content['type'] === 'text' && typeof content['text'] === 'string') say(content['text'])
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
          const { used, size } = change
          if (typeof used !== 'number' || used <= 0) return
          contextTokens = used
          if (typeof size === 'number' && size > 0) contextWindow = size
          push({ type: 'context', contextTokens, ...(contextWindow === undefined ? {} : { contextWindow }) })
        }
      }
    }
    let usage: Usage | undefined
    let contextTokens: number | undefined
    let contextWindow: number | undefined

    const isQuestion = (call: AntigravityToolCall): boolean => call.id.startsWith('interaction_')

    const allows = (call: AntigravityToolCall): boolean => {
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
      runtime.noteFailure(failure)
      if (failure !== 'other') fail(failureText(failure))
      else fail(resuming ? `${RESUME_FAILURE_PREFIX}${detail}` : detail)
    }

    const open = async (acp: AcpConnection, capabilities: JsonRecord, mcpServers: JsonRecord[]): Promise<JsonRecord> => {
      const appends = record(record(record(capabilities['_meta'])['antigravity'])['systemPrompt'])['append'] === true
      context = (appends ? withSystemPrompt : inHistory)(input)
      const params: JsonRecord = {
        cwd: workDir,
        mcpServers,
        ...(appends ? { _meta: { antigravity: { systemPrompt: { append: input.agent.character } } } } : {}),
      }
      if (input.sessionId === undefined) {
        const session = await acp.request('session/new', params)
        if (typeof session['sessionId'] !== 'string') throw new Error('Antigravity did not start a conversation')
        sessionId = session['sessionId']
        if (!appends) firstWords = `${input.agent.character}\n\n`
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
      const wanted = input.agent.model?.startsWith(ANTIGRAVITY_MODEL_PREFIX) === true ? input.agent.model.slice(ANTIGRAVITY_MODEL_PREFIX.length) : undefined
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
      const thinking = thinkingChoice(session['configOptions'], input.agent.effort)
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
      runtime.noteSuccess()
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
      context?.confirm(sessionId)
      push({
        type: 'result',
        text: lastText,
        ...(usage === undefined ? {} : { usage }),
        ...(contextTokens !== undefined ? { contextTokens } : usage === undefined || usedTools ? {} : { contextTokens: usage.inputTokens }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(model === undefined ? {} : { reportedModel: `${ANTIGRAVITY_MODEL_PREFIX}${model}` }),
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      finish()
    }

    const run = async () => {
      const mcpServers = antigravityMcpServers(attached, agentTurnEnv(sourceEnv, grantedKeys))
      await mkdir(workDir, { recursive: true })
      if (settled || stopped) return
      if (cliShutdownStarted()) return fail('server is shutting down')
      if (!path.isAbsolute(command)) return fail('Antigravity is not installed. Install it under Settings, Providers.')
      const outdated = await runtime.outdated()
      if (settled || stopped) return
      if (outdated !== undefined) return fail(outdated)
      const spawned = spawnDetached(command, buildAntigravityArgs(input), { cwd: workDir, env: agentTurnEnv(sourceEnv) })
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
        const initialized = await acp.request('initialize', initializeParams())
        input.onStage?.('processInitialized')
        const capabilities = record(initialized['agentCapabilities'])
        const imagesPromise = record(capabilities['promptCapabilities'])['image'] === true
          ? imageBlocks(input.imagePaths ?? [])
          : Promise.resolve<JsonRecord[]>([])
        void imagesPromise.catch(() => undefined)
        resuming = input.sessionId !== undefined
        const opened = await open(acp, capabilities, mcpServers)
        resuming = false
        input.onStage?.('threadReady')
        const [model, images] = await Promise.all([choose(acp, opened), imagesPromise])
        if (settled || stopped) return
        const prompt = turnCatchUp(images.length === (input.imagePaths?.length ?? 0) ? { ...input, imagePaths: [] } : input, options.agents, context?.contextBlock)
        prompting = true
        const send = async (blocks: JsonRecord[]) => {
          const reply = await acp.request('session/prompt', { sessionId, prompt: blocks })
          const used = promptUsage(reply['usage'])
          if (used !== undefined) usage = { inputTokens: (usage?.inputTokens ?? 0) + used.inputTokens, outputTokens: (usage?.outputTokens ?? 0) + used.outputTokens }
          return reply
        }
        let reply = await send([{ type: 'text', text: `${firstWords}${prompt}` }, ...images])
        for (let again = 0; again < MAX_AFTER_REFUSAL && refusedLast && reply['stopReason'] === 'end_turn' && !settled && !stopped; again += 1) {
          refusedLast = false
          reply = await send([{ type: 'text', text: AFTER_REFUSAL }])
        }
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

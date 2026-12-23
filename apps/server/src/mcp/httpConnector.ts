import { randomUUID } from 'node:crypto'
import { effectReviewArguments } from '../effectReviewInput.js'
import { composioActionBatch } from '../effectPolicy.js'
import type { ExecutorContinuation } from '../effectCapability.js'
import type { EffectProxyUpstream } from './effectProxyAttachment.js'
import { ExecutorSession } from './executorSession.js'
import { COMPOSIO_MANAGE_CONNECTIONS_TOOL, COMPOSIO_MCP_NAME } from './composioAttachment.js'
import {
  composioConnectLinks,
  connectCardResult,
  unaliasedComposioAdd,
  type ComposioConnectLink,
  type ConnectOutcome,
} from './connectLinks.js'
import type { Listings } from './listings.js'
import { TURN_ENDED, type JsonRecord } from './stdio.js'
import { isRecord } from '../isRecord.js'

const UPSTREAM_PROTOCOL_VERSION = '2025-06-18'
/** How long one request to an upstream may take. A hung upstream would otherwise hold the connector's queue for good. */
const CALL_TIMEOUT_MS = 120_000
/** For a request behind an answer already given: no client is left to give up on it, and the first call waits for it. */
const RENEW_TIMEOUT_MS = 30_000
/** For the broker's own answers. Approving a call is not one of them: that waits for the user. */
const BROKER_TIMEOUT_MS = 15_000
/** A connect card holds its call for up to 45 s before it answers "not yet". */
const CONNECT_TIMEOUT_MS = 90_000

/** What a message gets back once its turn has ended: a notification nothing, a request the refusal. */
const turnEnded = (message: JsonRecord): unknown[] => message.id === undefined ? [] : [deniedResult(message.id, TURN_ENDED)]

const initializedBy = (replies: unknown[], id: unknown): boolean =>
  replies.some((reply) => isRecord(reply) && reply.id === id && isRecord(reply.result))

/**
 * The effect broker as a connector transport sees it: one loopback route, the
 * capability in a header. The stdio proxy and the Manor HTTP endpoint both call it,
 * so a call reaching an upstream either way meets the same policy and refusals.
 */
export async function takeBrokerEnv(brokerUrl: string, capability: string): Promise<NodeJS.ProcessEnv> {
  const response = await fetch(brokerUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-manor-effect-capability': capability,
    },
    body: JSON.stringify({ env: true }),
    signal: AbortSignal.timeout(BROKER_TIMEOUT_MS),
  })
  const payload: unknown = await response.json().catch(() => undefined)
  if (
    response.ok &&
    isRecord(payload) &&
    isRecord(payload.env) &&
    Object.values(payload.env).every((value) => typeof value === 'string')
  ) {
    return payload.env as NodeJS.ProcessEnv
  }
  return {}
}

export async function authorize(
  brokerUrl: string,
  capability: string,
  connector: string,
  tool: string,
  arguments_: unknown,
  reviewInput: unknown = arguments_,
  continuation?: ExecutorContinuation,
): Promise<string | undefined> {
  const classification = brokerArguments(connector, tool, arguments_)
  const response = await fetch(brokerUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-manor-effect-capability': capability,
    },
    // Classification needs only slugs. Auto also receives bounded call input over
    // loopback; secret-bearing or oversized input falls back to a human approval.
    body: JSON.stringify({
      tool,
      ...(classification === undefined ? {} : { arguments: classification }),
      reviewArguments: effectReviewArguments(reviewInput),
      ...(continuation === undefined ? {} : { continuation }),
    }),
  })
  const payload: unknown = await response.json().catch(() => undefined)
  if (response.ok && isRecord(payload) && payload.approved === true) {
    return typeof payload.continuation === 'string' ? payload.continuation : undefined
  }
  const message = isRecord(payload) && typeof payload.error === 'string'
    ? payload.error
    : `Effect broker returned HTTP ${response.status}.`
  throw new Error(message)
}

/**
 * Hands a sign-in to Manor as a connect card. A Composio card answers once it is
 * connected, failed, or the short hold ran out; an MCP login answers at once.
 */
async function requestConnect(
  brokerUrl: string,
  capability: string,
  connect: ({ kind: 'composio' } & ComposioConnectLink) | { kind: 'mcp_oauth' },
): Promise<ConnectOutcome> {
  const response = await fetch(brokerUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-manor-effect-capability': capability },
    body: JSON.stringify({ connect }),
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  })
  const payload: unknown = await response.json().catch(() => undefined)
  const outcome = isRecord(payload) && isRecord(payload.outcome) ? payload.outcome : undefined
  if (outcome?.status === 'connected') return { status: 'connected' }
  if (outcome?.status === 'failed') {
    return { status: 'failed', reason: typeof outcome.reason === 'string' ? outcome.reason : 'Manor could not show the card.' }
  }
  if (response.ok) return { status: 'pending' }
  return { status: 'failed', reason: 'Manor could not show the connect card.' }
}

/** What the broker needs to classify a call: Composio slugs, or computer arguments for the background check. */
function brokerArguments(connector: string, tool: string, value: unknown): unknown {
  if (connector === 'computer') return isRecord(value) ? value : {}
  if (connector !== 'composio' || tool !== 'COMPOSIO_MULTI_EXECUTE_TOOL') return undefined
  const batch = composioActionBatch(value)
  if (batch === undefined) throw new Error('Malformed or oversized Composio batch was blocked before approval.')
  return {
    tools: batch.actions.map((tool_slug) => ({ tool_slug })),
  }
}

export const toolCallName = (message: JsonRecord): string | undefined => {
  if (message.method !== 'tools/call') return undefined
  // A call without a name is still a call: it reads as '' and is refused, never forwarded.
  return isRecord(message.params) && typeof message.params.name === 'string' ? message.params.name : ''
}

export const deniedResult = (id: unknown, message: string): JsonRecord => ({
  jsonrpc: '2.0',
  id,
  result: {
    isError: true,
    content: [{ type: 'text', text: message }],
  },
})

export function toolResult(message: unknown): JsonRecord {
  if (!isRecord(message) || !isRecord(message.result)) throw new Error('Executor returned no tool result.')
  return message.result
}

interface HttpSession {
  id: string | null
  protocolVersion: string | null
}

/**
 * One HTTP upstream for one turn's capability, gated call by call by the effect
 * broker. Messages are handled one at a time, in arrival order, as a stdio pipe would.
 */
export class HttpConnector {
  private readonly session: HttpSession = { id: null, protocolVersion: null }
  private readonly executor: ExecutorSession | undefined
  /** A remote row that needs a login asks once per turn, whichever message hit the 401. */
  private readonly asksLogin: boolean
  private loginRequested = false
  private secrets: Promise<NodeJS.ProcessEnv> | undefined
  private capability = ''
  /** Aborts when the turn of the message being handled ends, as `capability` is that message's capability. */
  private closed: AbortSignal | undefined
  /** How long the upstream may take over the message being handled. */
  private timeoutMs: number
  private queue: Promise<unknown> = Promise.resolve()
  /** Whether the upstream saw an initialize from this connector. */
  private initialized = false
  /** What the client said of itself in `initialize`; an upstream may answer each client differently. */
  private client: string | undefined
  /** This turn called a tool, so its session's tools may no longer be what another turn gets. */
  private called = false

  /**
   * `emit` takes messages that answer none of the client's requests, such as an
   * Executor's interleaved notifications. `secretEnv` is the env a proxy already
   * took at startup; without it the first message takes it from the broker once.
   * Header and bearer values come only from there, never from the server's env.
   * With `listings`, `initialize` and `tools/list` are answered from what the row last
   * said, while the same requests still go upstream behind that answer: they open the
   * session a call needs, ask for a login that ran out and renew the list for the next turn.
   */
  constructor(
    private readonly upstream: EffectProxyUpstream,
    private readonly brokerUrl: string,
    private readonly emit: (message: unknown) => void,
    secretEnv?: NodeJS.ProcessEnv,
    private readonly beforeCall?: () => Promise<void>,
    private readonly callTimeoutMs = CALL_TIMEOUT_MS,
    private readonly listings?: Listings,
  ) {
    if (upstream.url === undefined) throw new Error('HTTP effect proxy has no upstream URL.')
    if (upstream.allowTools !== undefined) throw new Error('A tool allowlist needs a stdio upstream.')
    this.timeoutMs = callTimeoutMs
    if (secretEnv !== undefined) this.secrets = Promise.resolve(secretEnv)
    this.asksLogin = Object.keys(upstream.httpHeaders).length === 0
    this.executor = upstream.name === 'executor' ? new ExecutorSession(
      (tool, args, review, continuation) => authorize(brokerUrl, this.capability, upstream.name, tool, args, review, continuation),
      async (tool, args) => {
        const id = `manor_${randomUUID()}`
        const body = JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args } })
        const messages = await this.forward(body)
        for (const message of messages) {
          if (!isRecord(message) || message.id !== id) this.emit(message)
        }
        return toolResult(messages.find((message) => isRecord(message) && message.id === id))
      },
    ) : undefined
  }

  /**
   * Every message to hand back for one client message, in order. `closed` aborts when
   * the call's turn ends: a call still queued then never runs, because a rekey may
   * already have given its capability to the next turn.
   */
  handle(message: JsonRecord, capability: string, closed?: AbortSignal): Promise<unknown[]> {
    if (this.listings !== undefined && message.method === 'server/discover') {
      // Claude asks this first. Manor opens every upstream with `initialize`, so that is the only way in to offer.
      return Promise.resolve([{ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found.' } }])
    }
    const known = closed?.aborted === true ? undefined : this.fromMemory(message)
    const next = this.queue.then(() => {
      if (closed?.aborted === true) return turnEnded(message)
      // Its `initialize` failed behind a known answer; a call opens the session itself.
      if (known !== undefined && message.method !== 'initialize' && !this.initialized) return []
      this.capability = capability
      this.closed = closed
      this.timeoutMs = known === undefined ? this.callTimeoutMs : Math.min(this.callTimeoutMs, RENEW_TIMEOUT_MS)
      return this.handleNow(message, closed)
    })
    this.queue = next.catch(() => undefined)
    return known === undefined ? next : Promise.resolve(known)
  }

  /** The answer the client need not wait for; undefined when only the upstream can give it. */
  private fromMemory(message: JsonRecord): unknown[] | undefined {
    if (this.listings === undefined) return undefined
    if (message.method === 'notifications/initialized') return []
    if (message.method === 'initialize') this.client = JSON.stringify(message.params)
    if (message.method === 'tools/call') this.called = true
    const listing = this.listingOf(message)
    const result = listing === undefined ? undefined : this.listings.known(listing)
    return result === undefined ? undefined : [{ jsonrpc: '2.0', id: message.id, result }]
  }

  /** The name a message's answer is remembered under, if it may be. */
  private listingOf({ method, params }: JsonRecord): string | undefined {
    if (this.listings === undefined || this.client === undefined || this.called) return undefined
    const whole = method === 'initialize' || (method === 'tools/list' && !(isRecord(params) && params.cursor !== undefined))
    return whole ? `${method} ${this.client}` : undefined
  }

  private async handleNow(message: JsonRecord, closed?: AbortSignal): Promise<unknown[]> {
    const { upstream, brokerUrl, capability, listings } = this
    const tool = toolCallName(message)
    const managesConnections = upstream.name === COMPOSIO_MCP_NAME && tool === COMPOSIO_MANAGE_CONNECTIONS_TOOL
    const callArguments = isRecord(message.params) ? message.params.arguments : undefined
    if (tool !== undefined) {
      try {
        if (tool.length === 0) throw new Error('MCP tools/call had no tool name.')
        const unaliased = managesConnections ? unaliasedComposioAdd(callArguments) : undefined
        if (unaliased !== undefined) {
          throw new Error(`Adding ${unaliased} needs the personal or work alias. Ask the user which account, then call again with that alias.`)
        }
        if (this.executor !== undefined && (tool === 'execute' || tool === 'resume')) {
          const result = await this.executor.run(tool, callArguments)
          return [{ jsonrpc: '2.0', id: message.id, result }]
        }
        await authorize(brokerUrl, capability, upstream.name, tool, callArguments)
      } catch (error: unknown) {
        if (closed?.aborted === true) return turnEnded(message)
        return [deniedResult(message.id, error instanceof Error ? error.message : 'Connector call denied.')]
      }
    }
    const listing = this.listingOf(message)
    const generation = listings?.generation
    try {
      // An upstream may need starting, and only an approved call may do that.
      if (tool !== undefined) await this.beforeCall?.()
      if (message.method !== 'initialize') await this.initializeUpstream()
      // The broker and the upstream session take time; a turn that ended meanwhile sends nothing.
      if (tool !== undefined && closed?.aborted === true) return [deniedResult(message.id, TURN_ENDED)]
      const returned = await this.forward(JSON.stringify(message))
      if (message.method === 'initialize' && initializedBy(returned, message.id)) this.initialized = true
      const replies: unknown[] = []
      for (const item of returned) {
        captureProtocol(this.session, item)
        replies.push(managesConnections && isRecord(item) && item.id === message.id
          ? await withConnectCards(item, callArguments, brokerUrl, capability)
          : item)
      }
      if (listing !== undefined) {
        const result = listingResult(message, returned)
        if (result === undefined) listings?.forget()
        else listings?.remember(listing, result, generation)
      }
      return replies
    } catch (error: unknown) {
      if (closed?.aborted === true) return turnEnded(message)
      if (listing !== undefined) listings?.forget()
      const detail = error instanceof Error ? error.message : 'HTTP connector failed.'
      if (this.asksLogin && !this.loginRequested && detail === `${upstream.name} requires login.`) {
        this.loginRequested = true
        void requestConnect(brokerUrl, capability, { kind: 'mcp_oauth' }).catch(() => undefined)
      }
      return message.id === undefined ? [] : [{ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: detail } }]
    } finally {
      // A call may change the tools, such as a new connection, for every later turn.
      if (tool !== undefined) listings?.forget()
    }
  }

  /**
   * A live Codex process initialized its MCP session in an earlier turn and keeps
   * sending calls; this turn's connector then opens its own upstream session first.
   */
  private async initializeUpstream(): Promise<void> {
    if (this.initialized) return
    const id = `manor_${randomUUID()}`
    const replies = await this.forward(JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: {
      protocolVersion: UPSTREAM_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'manor', version: '0.1.0' },
    } }))
    if (!initializedBy(replies, id)) throw new Error(`${this.upstream.name} did not initialize.`)
    for (const item of replies) captureProtocol(this.session, item)
    await this.forward(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    this.initialized = true
  }

  private async forward(body: string): Promise<unknown[]> {
    this.secrets ??= takeBrokerEnv(this.brokerUrl, this.capability)
    return forwardHttp(this.upstream, this.session, body, await this.secrets, this.timeoutMs, this.closed)
  }
}

/** The result worth remembering: never an error, an empty tool list or one page of a longer list. */
function listingResult(message: JsonRecord, replies: unknown[]): JsonRecord | undefined {
  const reply = replies.find((item) => isRecord(item) && item.id === message.id)
  if (!isRecord(reply) || !isRecord(reply.result)) return undefined
  const { result } = reply
  if (message.method === 'initialize') return result
  return Array.isArray(result.tools) && result.tools.length > 0 && result.nextCursor === undefined ? result : undefined
}

/** Swaps each Composio sign-in link in the reply for a card and tells the model what became of it. */
async function withConnectCards(
  reply: JsonRecord,
  args: unknown,
  brokerUrl: string,
  capability: string,
): Promise<JsonRecord> {
  if (!isRecord(reply.result)) return reply
  const links = composioConnectLinks(args, reply.result)
  if (links.length === 0) return reply
  const outcomes = await Promise.all(links.map((link) =>
    requestConnect(brokerUrl, capability, { kind: 'composio', ...link })
      .catch((): ConnectOutcome => ({ status: 'failed', reason: 'Manor could not show the connect card.' }))))
  return { ...reply, result: connectCardResult(reply.result, links, outcomes) }
}

async function forwardHttp(
  upstream: EffectProxyUpstream,
  session: HttpSession,
  body: string,
  secretEnv: NodeJS.ProcessEnv,
  timeoutMs: number,
  closed?: AbortSignal,
): Promise<unknown[]> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  for (const [name, envKey] of Object.entries(upstream.httpHeaders)) {
    const value = secretEnv[envKey]
    if (value === undefined || value.length === 0) throw new Error(`${upstream.name} is missing ${envKey}.`)
    headers[name] = value
  }
  if (upstream.bearerEnvKey !== undefined) {
    const bearer = secretEnv[upstream.bearerEnvKey]
    if (bearer === undefined || bearer.length === 0) throw new Error(`${upstream.name} is missing OAuth.`)
    headers.Authorization = `Bearer ${bearer}`
  }
  if (session.id !== null) headers['Mcp-Session-Id'] = session.id
  if (session.protocolVersion !== null) headers['MCP-Protocol-Version'] = session.protocolVersion

  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = closed === undefined ? deadline : AbortSignal.any([closed, deadline])
  try {
    const response = await fetch(upstream.url!, { method: 'POST', headers, body, signal })
    if (response.status === 401) throw new Error(`${upstream.name} requires login.`)
    const nextSession = response.headers.get('mcp-session-id')
    if (nextSession !== null && nextSession.length > 0) session.id = nextSession
    const text = await response.text()
    if (!response.ok) throw new Error(`${upstream.name} answered HTTP ${response.status}.`)
    if (text.trim().length === 0) return []
    return parseHttpMessages(text, response.headers.get('content-type') ?? '')
  } catch (error: unknown) {
    // An ended turn keeps its own abort; only the deadline gets a name the agent can read.
    if (deadline.aborted && closed?.aborted !== true) throw new Error(`${upstream.name} timed out.`)
    throw error
  }
}

function parseHttpMessages(text: string, contentType: string): unknown[] {
  if (!contentType.includes('text/event-stream') && !text.startsWith('event:') && !text.startsWith('data:')) {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  }
  const messages: unknown[] = []
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (const block of normalized.split('\n\n')) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
      .trim()
    if (data.length === 0 || data === '[DONE]') continue
    try {
      messages.push(JSON.parse(data) as unknown)
    } catch {
      continue
    }
  }
  if (messages.length === 0) throw new Error('HTTP MCP response contained no JSON.')
  return messages
}

function captureProtocol(session: HttpSession, message: unknown): void {
  if (!isRecord(message) || !isRecord(message.result)) return
  const version = message.result.protocolVersion
  if (typeof version === 'string' && version.length > 0) session.protocolVersion = version
}

import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { mcpHttpUrl, type AttachedMcpServer, type McpServerDraft } from '@manor/contracts'
import { upstreamProcessEnv } from '../childEnv.js'
import { terminateCliTree, trackCliChild } from '../drivers/childTermination.js'
import { calendarMcpDraft } from './calendarRegistration.js'
import type { EffectProxyUpstream } from './effectProxyAttachment.js'
import { authorize, deniedResult, toolCallName } from './httpConnector.js'
import type { McpEndpoint } from './httpHost.js'
import { mailMcpDraft } from './mailAttachment.js'
import { derivedRuntimeUnchanged } from './mailRegistration.js'
import { remindersMcpDraft } from './remindersRegistration.js'
import { PROTOCOL_VERSIONS, TURN_ENDED, type JsonRecord } from './stdio.js'
import { isRecord } from '../isRecord.js'

/** A shared upstream nobody used for this long exits; the next call starts it again. */
const IDLE_MS = 45_000
/** An upstream that has not answered initialize by then is stopped, so it cannot hold up every later turn. */
const START_MS = 30_000
/**
 * Manor's servers answer one call at a time, so a call that never returns would hold
 * every thread's calls behind it. Past this the process is stopped and the next call
 * starts a fresh one.
 */
const CALL_MS = 2 * 60_000
/** A turn's own upstream may be an `npx` that still has to download its package. */
const TURN_START_MS = 2 * 60_000
const UPSTREAM_PROTOCOL_VERSION = '2025-06-18'
/** How long a listing answers for a process that is not running, so an upgraded connector's new tools appear. */
const LISTING_MS = 60 * 60_000
/** Resources and prompts are left out: a connector may read those from one turn's folder. */
const LISTINGS: ReadonlySet<string> = new Set(['initialize', 'tools/list'])

let sharedDrafts: readonly McpServerDraft[] | undefined

/**
 * Stdio rows one shared process serves for every turn: Manor's own mail, calendar and
 * reminders servers, and only while the row still runs this runtime's build of them. A
 * row of that name pointing anywhere else, or any third-party server, keeps a process
 * per turn (`StdioPool.turn`): it may hold state per connection (a selected project, a
 * browser page, computer use's implicit session) that a shared one would carry between
 * threads.
 */
export function sharesStdioProcess(attached: AttachedMcpServer): boolean {
  if (mcpHttpUrl(attached.server) !== undefined) return false
  sharedDrafts ??= [mailMcpDraft(), calendarMcpDraft(), remindersMcpDraft()]
  return sharedDrafts.some((draft) => draft.name === attached.server.name && derivedRuntimeUnchanged(attached.server, draft))
}

/** Limits a test shortens. `callMs` and `idleMs` hold for a shared upstream only. */
interface Timing { idleMs?: number; startMs?: number; callMs?: number }

/**
 * One row's last listings, valid only for the exact command, arguments and secrets in
 * `key`. `results` is kept per working folder: a connector may offer a folder's own tools.
 */
interface Listings {
  key: string
  at: number
  results: Map<string, JsonRecord>
}

interface Pending {
  resolve: (reply: JsonRecord) => void
  reject: (error: Error) => void
}

const cancelledBy = (signal: AbortSignal | undefined): Promise<never> => new Promise((_resolve, reject) => {
  if (signal === undefined) return
  if (signal.aborted) reject(new Error(TURN_ENDED))
  else signal.addEventListener('abort', () => reject(new Error(TURN_ENDED)), { once: true })
})

/**
 * One stdio MCP server process, shared by every turn that has its row attached or, with
 * `turn` set, one turn's own. It starts on the first request that needs it: a listing is
 * answered from what the row last said, so a turn that calls none of its tools costs no
 * process. Each caller's request gets an id of the pool's own, so two turns that both
 * send id 1 never receive each other's answers. A turn's own process may ask for its
 * roots and hears the turn's folder; every other request to a client is refused. Its
 * stderr is dropped: it may hold request content.
 */
export class PooledStdio {
  private child: ChildProcess | undefined
  private ready: Promise<JsonRecord> | undefined
  private readonly pending = new Map<string, Pending>()
  private next = 0
  private idle: NodeJS.Timeout | undefined
  private closed = false
  /** This process answered or runs a tool call, so it may hold state its turn counts on. */
  private called = false

  constructor(
    readonly upstream: EffectProxyUpstream,
    private readonly env: NodeJS.ProcessEnv,
    private readonly timing: Timing,
    private readonly listings: Listings,
    private readonly turn?: { cwd: string; onClosed: () => void },
  ) {}

  /** The upstream's initialize result, starting the process on first use. */
  initialize(cancelled?: AbortSignal): Promise<JsonRecord> {
    if (this.closed) return Promise.reject(new Error(`${this.upstream.name} is closed.`))
    this.ready ??= this.start()
    return Promise.race([this.ready, cancelledBy(cancelled)])
  }

  /** Answers one request with the upstream's reply; `cancelled` tells the upstream to stop. */
  async request(method: string, params: unknown, cancelled?: AbortSignal): Promise<JsonRecord> {
    const whole = LISTINGS.has(method) && !(isRecord(params) && params.cursor !== undefined)
    if (whole && this.child === undefined && !this.closed) {
      const known = Date.now() - this.listings.at < LISTING_MS ? this.listings.results.get(this.listed(method)) : undefined
      if (known !== undefined) return { result: known }
    }
    const initialized = await this.initialize(cancelled)
    if (method === 'initialize') return { result: initialized }
    if (method === 'tools/call') this.called = true
    // A shared upstream answers one call at a time, so only there a stuck call holds up other threads.
    const reply = await this.send(method, params, this.turn === undefined ? this.timing.callMs ?? CALL_MS : undefined, cancelled)
    // After a call the tools may follow what this turn did, such as a project it selected.
    if (whole && !this.called && isRecord(reply.result) && reply.result.nextCursor === undefined) this.remember(method, reply.result)
    return reply
  }

  /** Final: a closed upstream never starts again. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.retire(`${this.upstream.name} stopped.`)
    this.turn?.onClosed()
  }

  get running(): boolean {
    return this.child !== undefined
  }

  private async start(): Promise<JsonRecord> {
    // Its own group, so shutdown and retirement reach what a wrapper such as npx started.
    // A shared process gets no turn's folder: it outlives the turn that started it and serves every thread.
    const child = spawn(this.upstream.command, this.upstream.args, {
      cwd: this.turn?.cwd ?? tmpdir(), env: this.env, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    this.child = child
    trackCliChild(child)
    child.stdin?.on('error', () => undefined)
    if (child.stdout !== null) createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => this.receive(child, line))
    const ended = (reason: string) => {
      if (this.child !== child) return
      this.detach()
      const error = new Error(`${this.upstream.name} stopped (${reason}).`)
      for (const request of this.pending.values()) request.reject(error)
      this.pending.clear()
      console.warn(`[manor] connector ${error.message}`)
    }
    child.on('error', () => ended('could not start'))
    child.on('close', (code, signal) => ended(`exit ${code ?? signal ?? 'unknown'}`))

    try {
      const reply = await this.send('initialize', {
        protocolVersion: UPSTREAM_PROTOCOL_VERSION,
        capabilities: this.turn === undefined ? {} : { roots: {} },
        clientInfo: { name: 'manor', version: '0.1.0' },
      }, this.timing.startMs ?? (this.turn === undefined ? START_MS : TURN_START_MS))
      if (!isRecord(reply.result)) throw new Error(`${this.upstream.name} did not initialize.`)
      this.write(child, { jsonrpc: '2.0', method: 'notifications/initialized' })
      this.remember('initialize', reply.result)
      return reply.result
    } catch (error: unknown) {
      if (this.child === child) this.retire(`${this.upstream.name} stopped.`)
      throw error
    }
  }

  /** The first answer of a new hour starts the listings over, so none outlives `LISTING_MS`. */
  private remember(method: string, result: JsonRecord): void {
    if (Date.now() - this.listings.at >= LISTING_MS) {
      this.listings.results.clear()
      this.listings.at = Date.now()
    }
    this.listings.results.set(this.listed(method), result)
  }

  private listed(method: string): string {
    return `${method} ${this.turn?.cwd ?? ''}`
  }

  /** Past `deadlineMs` the whole process is stopped: the server is stuck, not this one call. */
  private send(method: string, params: unknown, deadlineMs: number | undefined, cancelled?: AbortSignal): Promise<JsonRecord> {
    const child = this.child
    if (child === undefined) return Promise.reject(new Error(`${this.upstream.name} is not running.`))
    if (cancelled?.aborted === true) return Promise.reject(new Error(TURN_ENDED))
    clearTimeout(this.idle)
    const id = `manor_${this.next += 1}`
    return new Promise<JsonRecord>((resolve, reject) => {
      const deadline = deadlineMs === undefined ? undefined : setTimeout(() => {
        if (this.pending.has(id) && this.child === child) this.retire(`${this.upstream.name} did not answer in time.`)
      }, deadlineMs)
      const done = () => {
        clearTimeout(deadline)
        cancelled?.removeEventListener('abort', abort)
      }
      const abort = () => {
        if (!this.pending.delete(id)) return
        done()
        this.write(child, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: TURN_ENDED } })
        this.settled()
        reject(new Error(TURN_ENDED))
      }
      cancelled?.addEventListener('abort', abort, { once: true })
      this.pending.set(id, {
        resolve: (reply) => { done(); resolve(reply) },
        reject: (error) => { done(); reject(error) },
      })
      this.write(child, { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  private receive(child: ChildProcess, line: string): void {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    if (!isRecord(message)) return
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) {
        this.write(child, { jsonrpc: '2.0', id: message.id, ...(this.turn !== undefined && message.method === 'roots/list'
          ? { result: { roots: [{ uri: pathToFileURL(this.turn.cwd).href, name: 'Working folder' }] } }
          : { error: { code: -32601, message: 'Manor answers only roots/list, and only to a turn\'s own connector.' } }) })
      }
      return
    }
    const id = typeof message.id === 'string' ? message.id : undefined
    const request = id === undefined || this.child !== child ? undefined : this.pending.get(id)
    if (request === undefined || id === undefined) return
    this.pending.delete(id)
    this.settled()
    request.resolve(message)
  }

  private settled(): void {
    if (this.pending.size > 0 || this.child === undefined) return
    clearTimeout(this.idle)
    if (this.turn !== undefined && this.called) return
    this.idle = setTimeout(() => this.retire(`${this.upstream.name} stopped.`), this.timing.idleMs ?? IDLE_MS)
    this.idle.unref()
  }

  /** Lets go of the process before signalling it, so new work starts a fresh one instead of entering a dying one. */
  private retire(reason: string): void {
    const child = this.child
    this.detach()
    const error = new Error(reason)
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
    if (child !== undefined) void terminateCliTree(child)
  }

  private detach(): void {
    clearTimeout(this.idle)
    this.child = undefined
    this.ready = undefined
    this.called = false
  }

  private write(child: ChildProcess, message: JsonRecord): void {
    if (child.stdin?.writable === true) child.stdin.write(`${JSON.stringify(message)}\n`)
  }
}

/**
 * The stdio upstreams the Manor server runs itself, so no turn needs a process of
 * Manor's own beside the connector's. Manor's servers are shared, one process per row;
 * any other row gets one per turn. A shared row whose command, arguments or secrets
 * change gets a new process; the old one finishes its turns' calls and idles out, and
 * the pool forgets it, so a replaced secret is not kept here.
 */
export class StdioPool {
  private readonly shared = new Map<string, { key: string; pooled: PooledStdio }>()
  private readonly turns = new Set<PooledStdio>()
  private readonly listings = new Map<string, Listings>()
  private closed = false

  constructor(private readonly timing: Timing = {}) {}

  /** `secretEnv` holds the row's own keys; nothing else of the server's env reaches the child. */
  lease(serverId: string, upstream: EffectProxyUpstream, secretEnv: Readonly<Record<string, string>>): PooledStdio {
    const { env, listings } = this.prepare(serverId, upstream, secretEnv)
    const known = this.shared.get(serverId)
    if (known?.key === listings.key) return known.pooled
    const pooled = new PooledStdio(upstream, env, this.timing, listings)
    this.shared.set(serverId, { key: listings.key, pooled })
    return pooled
  }

  /** An upstream for one turn alone, in that turn's folder. Whoever leases it closes it with the turn. */
  turn(serverId: string, upstream: EffectProxyUpstream, secretEnv: Readonly<Record<string, string>>, cwd: string): PooledStdio {
    const { env, listings } = this.prepare(serverId, upstream, secretEnv)
    const own = new PooledStdio(upstream, env, this.timing, listings, { cwd, onClosed: () => this.turns.delete(own) })
    this.turns.add(own)
    return own
  }

  private prepare(serverId: string, upstream: EffectProxyUpstream, secretEnv: Readonly<Record<string, string>>): { env: NodeJS.ProcessEnv; listings: Listings } {
    if (this.closed) throw new Error('Manor is shutting down.')
    const env = upstreamProcessEnv(process.env)
    for (const key of upstream.envKeys) {
      const value = secretEnv[key]
      if (value !== undefined) env[key] = value
    }
    const key = createHash('sha256')
      .update(JSON.stringify([upstream.command, upstream.args, upstream.envKeys.map((name) => [name, env[name] ?? ''])]))
      .digest('hex')
    let listings = this.listings.get(serverId)
    if (listings?.key !== key) {
      listings = { key, at: Date.now(), results: new Map() }
      this.listings.set(serverId, listings)
    }
    return { env, listings }
  }

  /** Final. A replaced upstream still serving a turn is reaped with the other CLI children at shutdown. */
  close(): void {
    this.closed = true
    for (const { pooled } of this.shared.values()) pooled.close()
    this.shared.clear()
    for (const own of [...this.turns]) own.close()
  }
}

/** Runs a call the broker admitted; a turn's own upstream counts it, so it ends only after the call. */
type Admit = (run: () => Promise<JsonRecord>) => Promise<JsonRecord>

/**
 * One turn's view of a shared upstream: tool calls run one after another and each passes
 * the broker with this turn's capability before the process sees it. A call the client
 * cancels, or whose turn closes, is dropped before the broker or before the upstream if
 * it has not reached them yet; once forwarded, the upstream is told and its answer is
 * discarded.
 */
export const stdioConnectorEndpoint = (pooled: PooledStdio, brokerUrl: string): McpEndpoint => gatedEndpoint(pooled, brokerUrl)

/**
 * A turn's own upstream behind the same gate. Its calls are admitted one after another
 * and then run side by side, since no other thread waits on this process. `release` ends
 * it with the turn: at once, or after the calls the broker already admitted, which only
 * the client dropping them stops.
 */
export function turnConnectorEndpoint(own: PooledStdio, brokerUrl: string): { endpoint: McpEndpoint; release: () => void } {
  let running = 0
  let released = false
  const endWhenIdle = () => { if (released && running === 0) own.close() }
  return {
    endpoint: gatedEndpoint(own, brokerUrl, async (run) => {
      running += 1
      try {
        return await run()
      } finally {
        running -= 1
        endWhenIdle()
      }
    }),
    release: () => {
      released = true
      endWhenIdle()
    },
  }
}

function gatedEndpoint(pooled: PooledStdio, brokerUrl: string, ownTurn?: Admit): McpEndpoint {
  const { name, allowTools } = pooled.upstream
  let queue: Promise<unknown> = Promise.resolve()
  const running = new Map<unknown, AbortController>()
  const reply = (id: unknown, upstream: JsonRecord): JsonRecord => ({
    jsonrpc: '2.0',
    id,
    ...(upstream.error !== undefined ? { error: upstream.error } : { result: upstream.result ?? {} }),
  })
  const failed = (id: unknown, error: unknown): JsonRecord => ({
    jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : `${name} failed.` },
  })

  return async (message, capability, closed, dropped = closed) => {
    const id = message.id
    if (id === undefined || id === null) {
      // The client gave up on a call; the upstream learns it under its own id.
      if (message.method === 'notifications/cancelled' && isRecord(message.params)) running.get(message.params.requestId)?.abort()
      return undefined
    }
    if (message.method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    const cancel = new AbortController()
    running.set(id, cancel)
    const stop = AbortSignal.any([closed, cancel.signal])
    try {
      const method = typeof message.method === 'string' ? message.method : ''
      const tool = toolCallName(message)
      if (tool === undefined) {
        try {
          return listed(message, reply(id, await pooled.request(method, message.params, stop)), allowTools)
        } catch (error: unknown) {
          return failed(id, error)
        }
      }

      let outcome: Promise<JsonRecord> | undefined
      const admitted = queue.then(async (): Promise<void> => {
        if (stop.aborted) throw new Error(TURN_ENDED)
        if (tool.length === 0) throw new Error('MCP tools/call had no tool name.')
        if (allowTools !== undefined && !allowTools.includes(tool)) throw new Error(`${name}.${tool} is not available in Manor.`)
        const args = isRecord(message.params) ? message.params.arguments : undefined
        await authorize(brokerUrl, capability, name, tool, args)
        if (stop.aborted) throw new Error(TURN_ENDED)
        const run = (until: AbortSignal) => pooled.request(method, message.params, until)
        if (ownTurn === undefined) {
          outcome = run(stop)
          await outcome
        } else {
          outcome = ownTurn(() => run(AbortSignal.any([dropped, cancel.signal])))
        }
      })
      queue = admitted.catch(() => undefined)
      await admitted
      return reply(id, await outcome!)
    } catch (error: unknown) {
      return deniedResult(id, error instanceof Error ? error.message : 'Connector call denied.')
    } finally {
      running.delete(id)
    }
  }
}

/** A client's view of a listing: its own protocol version, and only the tools Manor allows. */
function listed(message: JsonRecord, answer: JsonRecord, allowTools: readonly string[] | undefined): JsonRecord {
  const { result } = answer
  if (!isRecord(result)) return answer
  if (message.method === 'initialize') {
    const asked = isRecord(message.params) && typeof message.params.protocolVersion === 'string' ? message.params.protocolVersion : ''
    return { ...answer, result: { ...result, protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : '2024-11-05' } }
  }
  if (message.method !== 'tools/list' || allowTools === undefined || !Array.isArray(result.tools)) return answer
  return { ...answer, result: { ...result, tools: result.tools.filter((tool) => isRecord(tool) && typeof tool.name === 'string' && allowTools.includes(tool.name)) } }
}

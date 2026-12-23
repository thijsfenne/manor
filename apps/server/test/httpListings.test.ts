import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AttachedMcpServer, McpServerConfig } from '@manor/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectProxyUpstream } from '../src/mcp/effectProxyAttachment.js'
import { HttpConnector } from '../src/mcp/httpConnector.js'
import { MCP_CAPABILITY_HEADER, McpHttpHost, connectorEndpoint } from '../src/mcp/httpHost.js'
import { Listings, RowListings } from '../src/mcp/listings.js'

const CAPABILITY_ENV = 'MANOR_EFFECT_CAPABILITY_TEST'
const BEARER = 'MANOR_MCP_BEARER_DESIGN'
const CLIENT = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } }

interface Reply { result?: { tools?: { name: string }[]; isError?: boolean; protocolVersion?: string }; error?: { code: number; message: string } }

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('No port')
  return `http://127.0.0.1:${address.port}`
}

describe('remembered HTTP listings', () => {
  const servers: Server[] = []
  afterEach(() => { for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() } })

  /** An upstream that demands a session it opened and finished initializing, behind the real host and connector. */
  async function setup() {
    const upstream = {
      seen: [] as string[],
      versions: [] as unknown[],
      tools: ['read'],
      nextCursor: undefined as string | undefined,
      status: 200,
      /** Holds every answer to `held` until `release`. */
      held: undefined as string | undefined,
      release: () => undefined as void,
      gate: Promise.resolve(),
    }
    const hold = (method: string) => {
      upstream.held = method
      upstream.gate = new Promise<void>((resolve) => { upstream.release = () => { upstream.held = undefined; resolve() } })
    }
    const sessions = new Map<string, 'open' | 'ready'>()
    const remote = createServer(async (request, response) => {
      const message = await body(request)
      const method = String(message.method)
      const id = request.headers['mcp-session-id']
      upstream.seen.push(method)
      if (upstream.held === method || upstream.held === '*') await upstream.gate
      if (upstream.status !== 200) { response.writeHead(upstream.status).end(); return }
      const state = typeof id === 'string' ? sessions.get(id) : undefined
      const send = (result: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(200, { 'content-type': 'application/json', ...headers })
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
      }
      if (method === 'initialize') {
        const session = `s${sessions.size}`
        sessions.set(session, 'open')
        send({ protocolVersion: '2025-06-18', capabilities: { tools: {} } }, { 'mcp-session-id': session })
        return
      }
      if (method === 'notifications/initialized' && state === 'open') {
        sessions.set(String(id), 'ready')
        response.writeHead(202).end()
        return
      }
      if (state !== 'ready') { response.writeHead(400).end(); return }
      if (method === 'tools/call') { upstream.versions.push(request.headers['mcp-protocol-version']); send({ content: [] }); return }
      send({ tools: upstream.tools.map((name) => ({ name })), nextCursor: upstream.nextCursor })
    })
    const logins: unknown[] = []
    const broker = createServer(async (request, response) => {
      const payload = await body(request)
      if (payload.connect !== undefined) logins.push(payload.connect)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ approved: true }))
    })
    const hostServer = createServer((request, response) => { void host.handle(request, response) })
    servers.push(remote, broker, hostServer)
    const url = `${await listen(remote)}/mcp`
    const brokerUrl = await listen(broker)
    const host = new McpHttpHost(await listen(hostServer))
    const rows = new RowListings()

    let turns = 0
    const turn = (options: { token?: string; url?: string } = {}) => {
      const turnId = `turn_${turns += 1}`
      const server: McpServerConfig = {
        id: 'mcp_design', name: 'design', command: '', args: [], envKeys: [], url: options.url ?? url, description: '',
        writes: true, effectPolicy: 'confirm_writes', tools: [], readOnlyTools: [], schemaChars: 0,
      }
      const secrets = { [BEARER]: options.token ?? 'token-one' }
      const target = effectProxyUpstream({ server, disabledTools: [], runtimeEnv: secrets })
      const attached: AttachedMcpServer = { server, disabledTools: [], runtimeEnv: { [CAPABILITY_ENV]: turnId } }
      const connector = new HttpConnector(target, brokerUrl, () => undefined, secrets, undefined, undefined, rows.of(server.id, [target, secrets]))
      const served = host.serve(attached, CAPABILITY_ENV, connectorEndpoint(connector), turnId)
      const post = async (message: Record<string, unknown>): Promise<Reply> => {
        const response = await fetch(served.server.url!, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [MCP_CAPABILITY_HEADER]: turnId },
          body: JSON.stringify({ jsonrpc: '2.0', ...message }),
        })
        return response.status === 202 ? {} : await response.json() as Reply
      }
      /** What a provider CLI does before its first request; the names of the tools it got, or the error. */
      const start = async (client: unknown = CLIENT): Promise<string[] | string> => {
        const ready = await post({ id: 0, method: 'initialize', params: client })
        if (ready.error !== undefined) return ready.error.message
        await post({ method: 'notifications/initialized' })
        const listed = await post({ id: 1, method: 'tools/list' })
        return listed.result?.tools?.map(({ name }) => name) ?? listed.error?.message ?? 'nothing'
      }
      const call = () => post({ id: 2, method: 'tools/call', params: { name: 'read', arguments: {} } })
      /** Waits until everything sent upstream behind an answer is done; the queue answers this last. */
      const settled = () => connector.handle({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: { cursor: 'end' } }, turnId)
      return { start, call, post, settled, close: () => host.closeTurn(turnId) }
    }
    const asked = () => upstream.seen.splice(0)
    return { upstream, hold, turn, rows, logins, asked }
  }

  const START = ['initialize', 'notifications/initialized', 'tools/list']

  it('answers a later turn before the upstream does, and renews the list behind it', async () => {
    const { upstream, hold, turn, asked } = await setup()
    expect(await turn().start()).toEqual(['read'])
    expect(asked()).toEqual(START)

    upstream.tools = ['read', 'write']
    hold('*')
    const second = turn()
    expect(await second.start()).toEqual(['read'])
    expect(asked().filter((method) => method !== 'initialize')).toEqual([])
    upstream.release()
    await second.settled()
    expect(await turn().start()).toEqual(['read', 'write'])
  })

  it('runs the first call of such a turn in a session the upstream opened for it', async () => {
    const { upstream, turn, asked } = await setup()
    await turn().start()
    asked()
    const second = turn()
    await second.start()
    expect(await second.call()).toMatchObject({ id: 2, result: { content: [] } })
    expect(asked()).toEqual([...START, 'tools/call'])
    expect(upstream.versions).toEqual(['2025-06-18'])
  })

  it('asks again for another secret, another address and another client', async () => {
    const { hold, upstream, turn, asked } = await setup()
    await turn().start()
    const elsewhere = createServer((_request, response) => { response.writeHead(500).end() })
    servers.push(elsewhere)
    expect(await turn({ url: `${await listen(elsewhere)}/mcp` }).start()).toBe('design answered HTTP 500.')
    await turn().start()
    asked()
    for (const [options, client] of [[{ token: 'token-two' }, CLIENT], [{ token: 'token-two' }, { ...CLIENT, protocolVersion: '2025-06-18' }]] as const) {
      hold('initialize')
      let answered = false
      const starting = turn(options).start(client).then((tools) => { answered = true; return tools })
      await vi.waitFor(() => expect(upstream.seen).toContain('initialize'))
      expect(answered).toBe(false)
      upstream.release()
      expect(await starting).toEqual(['read'])
      asked()
    }
  })

  it('remembers no failure, empty list or first page', async () => {
    const { upstream, turn } = await setup()
    upstream.status = 503
    expect(await turn().start()).toBe('design answered HTTP 503.')
    upstream.status = 200
    upstream.tools = []
    expect(await turn().start()).toEqual([])
    upstream.tools = ['page-one']
    upstream.nextCursor = 'more'
    expect(await turn().start()).toEqual(['page-one'])
    upstream.nextCursor = undefined
    upstream.tools = ['read']
    expect(await turn().start()).toEqual(['read'])
  })

  it('still asks for a login that ran out at the start of the turn, and forgets the list', async () => {
    const { upstream, hold, turn, logins } = await setup()
    await turn().start()
    upstream.status = 401
    hold('initialize')
    const second = turn()
    expect(await second.start()).toEqual(['read'])
    upstream.release()
    await vi.waitFor(() => expect(logins).toEqual([{ kind: 'mcp_oauth' }]))
    expect(await turn().start()).toBe('design requires login.')
    await vi.waitFor(() => expect(logins).toHaveLength(2))
    expect((await second.call()).error?.message).toBe('design requires login.')
    expect(logins).toHaveLength(2)
  })

  it('opens the session again for a call when the one behind the answer failed', async () => {
    const { upstream, hold, turn, asked } = await setup()
    await turn().start()
    asked()
    upstream.status = 503
    hold('initialize')
    const second = turn()
    await second.start()
    upstream.release()
    await second.settled()
    // The upstream never opened a session, so it hears neither the notification nor the renewal.
    expect(asked()).toEqual(['initialize', 'initialize'])
    upstream.status = 200
    expect(await second.call()).toMatchObject({ result: { content: [] } })
  })

  it('serves no list from before a tool call, in that turn or a later one', async () => {
    const { upstream, turn } = await setup()
    const first = turn()
    await first.start()
    expect((await first.call()).error).toBeUndefined()
    upstream.tools = ['read', 'project_tool']
    expect((await first.post({ id: 3, method: 'tools/list' })).result?.tools).toHaveLength(2)
    // What the calling session lists may be its own, so the next turn asks for itself.
    upstream.tools = ['read', 'write']
    expect(await turn().start()).toEqual(['read', 'write'])
  })

  it('keeps no list asked for before another turn\'s call and answered after it', async () => {
    const { upstream, hold, turn } = await setup()
    const calling = turn()
    await calling.start()
    hold('tools/list')
    const listing = turn()
    await listing.start()
    await vi.waitFor(() => expect(upstream.seen.filter((method) => method === 'tools/list')).toHaveLength(2))
    await calling.call()
    upstream.release()
    await listing.settled()
    upstream.tools = ['changed']
    expect(await turn().start()).toEqual(['changed'])
  })

  it('asks a connector again that was changed, tested or removed in Settings', async () => {
    const { upstream, hold, rows, turn } = await setup()
    await turn().start()
    hold('tools/list')
    const second = turn()
    await second.start()
    await vi.waitFor(() => expect(upstream.seen.filter((method) => method === 'tools/list')).toHaveLength(2))
    rows.clear()
    upstream.release()
    await second.settled()
    upstream.tools = ['changed']
    expect(await turn().start()).toEqual(['changed'])
  })

  it('clears what a turn that is still starting already holds', () => {
    const rows = new RowListings()
    const held = rows.of('design', 'target')
    held.remember('tools/list', { tools: [] })
    const { generation } = held
    rows.clear()
    held.remember('tools/list', { tools: [] }, generation)
    expect(held.known('tools/list')).toBeUndefined()
  })

  it('keeps the list when a turn ends before it was renewed', async () => {
    const { upstream, hold, turn } = await setup()
    await turn().start()
    hold('*')
    const second = turn()
    await second.start()
    second.close()
    expect(await turn().start()).toEqual(['read'])
    upstream.release()
  })

  it('tells Claude at once that an upstream is opened with initialize', async () => {
    const { turn, asked } = await setup()
    expect((await turn().post({ id: 'probe', method: 'server/discover' })).error?.code).toBe(-32601)
    expect(asked()).toEqual([])
  })
})

describe('Listings', () => {
  afterEach(() => { vi.useRealTimers() })

  it('forgets a listing after an hour', () => {
    vi.useFakeTimers()
    const listings = new Listings('row')
    vi.advanceTimersByTime(59 * 60_000)
    listings.remember('tools/list', { tools: [] })
    expect(listings.known('tools/list')).toEqual({ tools: [] })
    vi.advanceTimersByTime(60_000)
    expect(listings.known('tools/list')).toBeUndefined()
    listings.remember('initialize', {})
    expect(listings.known('tools/list')).toBeUndefined()
  })
})

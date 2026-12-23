import { mkdtempSync, readFileSync, existsSync, realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { McpServerConfig } from '@manor/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { EffectCapabilities, InvalidEffectCapabilityError } from '../src/effectCapability.js'
import { needsProxyProcess, type EffectProxyUpstream } from '../src/mcp/effectProxyAttachment.js'
import { calendarMcpDraft } from '../src/mcp/calendarRegistration.js'
import { mailMcpDraft } from '../src/mcp/mailAttachment.js'
import { remindersMcpDraft } from '../src/mcp/remindersRegistration.js'
import { MCP_CAPABILITY_HEADER, McpHttpHost } from '../src/mcp/httpHost.js'
import { StdioPool, sharesStdioProcess, stdioConnectorEndpoint, turnConnectorEndpoint } from '../src/mcp/stdioPool.js'

// A stdio MCP server that logs what reaches it, answers with its pid, and can hang or crash on request.
const FAKE = `
const fs = require('fs')
let asked
const out = (x) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...x }) + '\\n')
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  const p = m.params || {}
  fs.appendFileSync(process.env.FAKE_LOG, process.pid + ' ' + m.method + ' ' + (p.name || p.requestId || '') + '\\n')
  if (m.id === 'roots') return out({ id: asked, result: { content: [{ type: 'text', text: JSON.stringify(m.result || m.error.code) }] } })
  if (m.id === undefined) return
  if (m.method === 'initialize' && process.env.FAKE_HANG === '1') return
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake' } } })
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: [{ name: 'send' }, { name: 'slow' }, { name: 'crash' }] } })
  if (m.method === 'resources/list') return out({ id: m.id, result: { resources: [{ uri: 'file://' + process.cwd(), name: 'here' }] } })
  if (p.name === 'slow') return
  if (p.name === 'roots') { asked = m.id; return out({ id: 'roots', method: 'roots/list' }) }
  if (p.name === 'late') return setTimeout(() => out({ id: m.id, result: { content: [{ type: 'text', text: 'finished' }] } }), 400)
  if (p.name === 'cwd') return out({ id: m.id, result: { content: [{ type: 'text', text: process.cwd() }] } })
  if (p.name === 'crash') { process.stderr.write('lost ' + process.env.FAKE_TOKEN + '\\n'); process.exit(3) }
  out({ id: m.id, result: { content: [{ type: 'text', text: process.pid + ':' + process.env.FAKE_TOKEN + ((p.arguments || {}).marker ? ':' + p.arguments.marker : '') }] } })
})`

const row: McpServerConfig = {
  id: 'mcp_mail', name: 'mail', command: process.execPath, args: ['-e', FAKE], envKeys: ['FAKE_TOKEN', 'FAKE_LOG', 'FAKE_HANG'],
  description: '', writes: true, effectPolicy: 'confirm_writes', tools: ['send', 'slow', 'crash'], readOnlyTools: [], schemaChars: 0,
}
const upstream: EffectProxyUpstream = { name: 'mail', command: row.command, args: row.args, envKeys: row.envKeys, httpHeaders: {} }
const CAPABILITY_ENV = 'MANOR_EFFECT_CAPABILITY_TEST'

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

type Reply = { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } }

type Timing = { idleMs?: number; startMs?: number; callMs?: number }

async function poolHarness(cleanup: (() => void)[], timing: Timing = {}) {
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'manor-pool-')), 'calls.log')
  const capabilities = new EffectCapabilities()
  const brokered: string[] = []
  const broker = createServer(async (request, response) => {
    const payload = await body(request)
    response.setHeader('content-type', 'application/json')
    try {
      const effect = capabilities.take(String(request.headers['x-manor-effect-capability']), String(payload.tool))
      brokered.push(`${effect.chatId}:${String(payload.tool)}`)
      response.end(JSON.stringify({ approved: true }))
    } catch (error) {
      response.writeHead(error instanceof InvalidEffectCapabilityError ? 404 : 403)
      response.end(JSON.stringify({ error: 'Not found.' }))
    }
  })
  const host = new McpHttpHost('')
  const hostServer = createServer((request, response) => { void host.handle(request, response) })
  const pool = new StdioPool(timing)
  cleanup.push(() => { pool.close(); broker.close(); hostServer.close() })
  const brokerUrl = await listen(broker)
  const origin = await listen(hostServer)

  const mount = (chatId: string, turnId: string, token = 'secret-one', hang = '0') => {
    const capability = capabilities.issue({ chatId, agentId: 'sage', turnId, canApprove: true }, row)
    const pooled = pool.lease(row.id, upstream, { FAKE_TOKEN: token, FAKE_LOG: log, FAKE_HANG: hang })
    host.serve({ server: row, disabledTools: [], runtimeEnv: { [CAPABILITY_ENV]: capability } }, CAPABILITY_ENV, stdioConnectorEndpoint(pooled, brokerUrl), turnId)
    return { capability, pooled }
  }
  /** The same row as a third-party connector: a process of this turn alone. */
  const mountOwn = (chatId: string, turnId: string, options: { token?: string; cwd?: string; allowTools?: string[] } = {}) => {
    const capability = capabilities.issue({ chatId, agentId: 'sage', turnId, canApprove: true }, row)
    const own = pool.turn(row.id, { ...upstream, ...(options.allowTools === undefined ? {} : { allowTools: options.allowTools }) },
      { FAKE_TOKEN: options.token ?? 'secret-one', FAKE_LOG: log, FAKE_HANG: '0' }, options.cwd ?? tmpdir())
    const { endpoint, release } = turnConnectorEndpoint(own, brokerUrl)
    host.serve({ server: row, disabledTools: [], runtimeEnv: { [CAPABILITY_ENV]: capability } }, CAPABILITY_ENV, endpoint, turnId, release)
    return { capability, own }
  }
  const post = async (capability: string | undefined, message: Record<string, unknown>, signal?: AbortSignal) => {
    const response = await fetch(`${origin}/mcp/mail`, {
      method: 'POST',
      ...(signal === undefined ? {} : { signal }),
      headers: { 'content-type': 'application/json', ...(capability === undefined ? {} : { [MCP_CAPABILITY_HEADER]: capability }) },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    })
    return { status: response.status, reply: (response.status === 202 ? {} : await response.json()) as Reply }
  }
  const call = (capability: string | undefined, name: string, id = 1, marker?: string) =>
    post(capability, { id, method: 'tools/call', params: { name, arguments: marker === undefined ? {} : { marker } } })
  const seen = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
  return { host, pool, capabilities, brokered, mount, mountOwn, post, call, seen }
}

describe('StdioPool', () => {
  const cleanup: (() => void)[] = []
  afterEach(() => { for (const step of cleanup.splice(0)) step() })

  const setup = (timing?: Timing) => poolHarness(cleanup, timing)

  it('serves every thread from one process, each call as its own thread', async () => {
    const { brokered, mount, call, post, seen } = await setup()
    const a = mount('chat_a', 'turn_a')
    const b = mount('chat_b', 'turn_b')
    expect(a.pooled).toBe(b.pooled)

    expect((await post(a.capability, { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).reply)
      .toMatchObject({ id: 1, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'fake' } } })
    const [first, second] = await Promise.all([call(a.capability, 'send', 1, 'from-a'), call(b.capability, 'send', 1, 'from-b')])
    const [pidA, , markA] = first.reply.result?.content[0]?.text.split(':') ?? []
    const [pidB, , markB] = second.reply.result?.content[0]?.text.split(':') ?? []
    expect([pidA === pidB, markA, markB]).toEqual([true, 'from-a', 'from-b'])
    expect(brokered.sort()).toEqual(['chat_a:send', 'chat_b:send'])
    expect(seen().filter((line) => line.endsWith('initialize '))).toHaveLength(1)
  })

  it('tells a shared process no turn\'s folder', async () => {
    const { mount, call } = await setup()
    expect((await call(mount('chat_a', 'turn_a').capability, 'roots')).reply.result?.content[0]?.text).toBe('-32601')
  })

  it('refuses a write without a capability or with one the broker never issued', async () => {
    const { brokered, mount, call, seen } = await setup()
    const a = mount('chat_a', 'turn_a')
    expect((await call(undefined, 'send')).status).toBe(404)
    expect((await call(`${a.capability}x`, 'send')).status).toBe(404)
    expect(brokered).toEqual([])
    expect(seen()).toEqual([])
  })

  it('cancels a running call and drops a queued one when the turn closes', async () => {
    const { host, brokered, mount, call, seen } = await setup()
    const a = mount('chat_a', 'turn_a')
    const slow = call(a.capability, 'slow', 1)
    const queued = call(a.capability, 'send', 2)
    for (let i = 0; i < 100 && !seen().some((line) => line.endsWith('tools/call slow')); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    host.closeTurn('turn_a')
    expect((await slow).reply.result).toEqual({ isError: true, content: [{ type: 'text', text: 'This turn has ended.' }] })
    expect((await queued).reply.result).toEqual({ isError: true, content: [{ type: 'text', text: 'This turn has ended.' }] })
    expect(brokered).toEqual(['chat_a:slow'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(seen().some((line) => / notifications\/cancelled manor_\d+$/.test(line))).toBe(true)
    expect(seen().some((line) => line.endsWith('tools/call send'))).toBe(false)
  })

  it('reports a crash without the secret and starts again on the next call', async () => {
    const { mount, call } = await setup()
    const a = mount('chat_a', 'turn_a', 'tok-very-secret')
    const crashed = await call(a.capability, 'crash')
    expect(crashed.reply.result).toEqual({ isError: true, content: [{ type: 'text', text: 'mail stopped (exit 3).' }] })
    const again = await call(a.capability, 'send', 2)
    expect(again.reply.result?.content[0]?.text).toMatch(/^\d+:tok-very-secret$/)
  })

  it('keeps rows with other secrets apart and stops an idle process', async () => {
    const { mount, call, seen } = await setup({ idleMs: 50 })
    const a = mount('chat_a', 'turn_a', 'one')
    const b = mount('chat_b', 'turn_b', 'two')
    expect(a.pooled).not.toBe(b.pooled)
    const before = (await call(a.capability, 'send')).reply.result?.content[0]?.text
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(a.pooled.running).toBe(false)
    const after = (await call(a.capability, 'send', 2)).reply.result?.content[0]?.text
    expect(after?.split(':')[0]).not.toBe(before?.split(':')[0])
    expect(seen().filter((line) => line.endsWith('initialize '))).toHaveLength(2)
  })

  it('drops a queued call the client cancelled before it reached the broker', async () => {
    const { brokered, mount, call, post, seen } = await setup()
    const a = mount('chat_a', 'turn_a')
    const slow = call(a.capability, 'slow', 1)
    const queued = call(a.capability, 'send', 2)
    for (let i = 0; i < 100 && !seen().some((line) => line.endsWith('tools/call slow')); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    await post(a.capability, { method: 'notifications/cancelled', params: { requestId: 2 } })
    await post(a.capability, { method: 'notifications/cancelled', params: { requestId: 1 } })
    expect((await queued).reply.result?.content[0]?.text).toBe('This turn has ended.')
    expect((await slow).reply.result?.content[0]?.text).toBe('This turn has ended.')
    expect(brokered).toEqual(['chat_a:slow'])
  })

  it('stops an upstream that never initializes and tries again on the next call', async () => {
    const { mount, call, seen } = await setup({ startMs: 300 })
    const a = mount('chat_a', 'turn_a', 'one', '1')
    expect((await call(a.capability, 'send')).reply.result?.isError).toBe(true)
    expect(a.pooled.running).toBe(false)
    expect((await call(a.capability, 'send', 2)).reply.result?.isError).toBe(true)
    expect(seen().filter((line) => line.endsWith('initialize '))).toHaveLength(2)
  })

  it('stops a process stuck on one call and starts a fresh one for the next', async () => {
    const { mount, call, seen } = await setup({ callMs: 200 })
    const a = mount('chat_a', 'turn_a')
    const first = (await call(a.capability, 'send', 1)).reply.result?.content[0]?.text
    expect((await call(a.capability, 'slow', 2)).reply.result).toEqual({ isError: true, content: [{ type: 'text', text: 'mail did not answer in time.' }] })
    expect(a.pooled.running).toBe(false)
    const next = (await call(a.capability, 'send', 3)).reply.result?.content[0]?.text
    expect(next?.split(':')[0]).not.toBe(first?.split(':')[0])
    expect(seen().filter((line) => line.endsWith('initialize '))).toHaveLength(2)
  })

  it('never starts a process again once the pool closed', async () => {
    const { pool, mount, call } = await setup()
    const a = mount('chat_a', 'turn_a')
    expect((await call(a.capability, 'send')).reply.result?.isError).toBeUndefined()
    pool.close()
    expect((await call(a.capability, 'send', 2)).reply.result?.content[0]?.text).toBe('mail is closed.')
    expect(a.pooled.running).toBe(false)
    expect(() => pool.lease(row.id, upstream, {})).toThrow('Manor is shutting down.')
  })
})

describe('a turn\'s own connector process', () => {
  const cleanup: (() => void)[] = []
  afterEach(() => { for (const step of cleanup.splice(0)) step() })
  const setup = (timing?: Timing) => poolHarness(cleanup, timing)
  const text = (answer: { reply: Reply }) => answer.reply.result?.content[0]?.text ?? ''
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 250 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(done()).toBe(true)
  }
  const list = { id: 9, method: 'tools/list' }

  it('starts none for a turn that only lists tools it listed before', async () => {
    const { mountOwn, call, post, host, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    const listed = (await post(a.capability, list)).reply
    host.closeTurn('turn_a')
    const b = mountOwn('chat_b', 'turn_b')
    expect((await post(b.capability, { id: 0, method: 'server/discover' })).reply.error).toMatchObject({ code: -32601 })
    await post(b.capability, { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    expect((await post(b.capability, list)).reply).toEqual(listed)
    expect(b.own.running).toBe(false)
    expect(seen().filter((line) => line.endsWith('initialize '))).toHaveLength(1)
    expect(text(await call(b.capability, 'send'))).toMatch(/^\d+:secret-one$/)
  })

  it('never shows one turn what a connector read from another turn\'s folder', async () => {
    const { mountOwn, post, call } = await setup()
    const folders = ['a', 'b'].map((name) => realpathSync(mkdtempSync(path.join(tmpdir(), `manor-turn-${name}-`))))
    const [a, b] = folders.map((cwd, at) => mountOwn(`chat_${at}`, `turn_${at}`, { cwd }))
    const resources = { id: 8, method: 'resources/list' }
    for (const [at, turn] of [a!, b!].entries()) {
      expect((await post(turn.capability, resources)).reply.result).toEqual({ resources: [{ uri: `file://${folders[at]}`, name: 'here' }] })
      expect(text(await call(turn.capability, 'roots'))).toContain(`file://${folders[at]}"`)
    }
  })

  it('asks again for the tools of another folder, and not for the same one', async () => {
    const { mountOwn, post, seen } = await setup()
    const folder = mkdtempSync(path.join(tmpdir(), 'manor-turn-'))
    await post(mountOwn('chat_a', 'turn_a').capability, list)
    await post(mountOwn('chat_b', 'turn_b', { cwd: folder }).capability, list)
    await post(mountOwn('chat_b', 'turn_c', { cwd: folder }).capability, list)
    expect(seen().filter((line) => line.endsWith('tools/list '))).toHaveLength(2)
  })

  it('keeps no tool list a turn asked for after it called the connector', async () => {
    const { mountOwn, post, call, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    await call(a.capability, 'send')
    await post(a.capability, list)
    await post(mountOwn('chat_b', 'turn_b').capability, list)
    expect(seen().filter((line) => line.endsWith('tools/list '))).toHaveLength(2)
  })

  it('asks the connector again when its secret changed', async () => {
    const { mountOwn, post, seen } = await setup()
    await post(mountOwn('chat_a', 'turn_a').capability, list)
    await post(mountOwn('chat_a', 'turn_b', { token: 'secret-two' }).capability, list)
    expect(seen().filter((line) => line.endsWith('tools/list '))).toHaveLength(2)
  })

  it('gives two turns two processes, each with its own capability, secret and folder', async () => {
    const { brokered, mountOwn, call } = await setup()
    const folder = mkdtempSync(path.join(tmpdir(), 'manor-turn-'))
    const a = mountOwn('chat_a', 'turn_a', { token: 'for-a', cwd: folder })
    const b = mountOwn('chat_b', 'turn_b', { token: 'for-b' })
    const [first, second] = await Promise.all([call(a.capability, 'send'), call(b.capability, 'send')])
    const [pidA, tokenA] = text(first).split(':')
    const [pidB, tokenB] = text(second).split(':')
    expect(pidA).not.toBe(pidB)
    expect([tokenA, tokenB]).toEqual(['for-a', 'for-b'])
    expect(text(await call(a.capability, 'cwd', 2))).toBe(realpathSync(folder))
    expect(brokered.sort()).toEqual(['chat_a:cwd', 'chat_a:send', 'chat_b:send'])
  })

  it('keeps the process between two calls and ends it with the turn', async () => {
    const { host, mountOwn, call } = await setup({ idleMs: 50 })
    const a = mountOwn('chat_a', 'turn_a')
    const pid = Number(text(await call(a.capability, 'send')).split(':')[0])
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(Number(text(await call(a.capability, 'send', 2)).split(':')[0])).toBe(pid)
    host.closeTurn('turn_a')
    await until(() => !alive(pid))
    expect((await call(a.capability, 'send', 3)).status).toBe(404)
  })

  it('stops an unused process that only listed tools', async () => {
    const { mountOwn, post } = await setup({ idleMs: 50 })
    const a = mountOwn('chat_a', 'turn_a')
    await post(a.capability, list)
    await until(() => !a.own.running)
  })

  it('finishes an approved call when the turn closes, drops the one still waiting, then ends', async () => {
    const { host, brokered, mountOwn, call, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    const pid = Number(text(await call(a.capability, 'send')).split(':')[0])
    const late = call(a.capability, 'late', 2)
    await until(() => seen().some((line) => line.endsWith('tools/call late')))
    host.closeTurn('turn_a')
    expect(a.own.running).toBe(true)
    expect(text(await late)).toBe('finished')
    await until(() => !alive(pid))
    expect((await call(a.capability, 'send', 3)).status).toBe(404)
    expect(brokered).toEqual(['chat_a:send', 'chat_a:late'])
  })

  it('stops a running call when the provider process is gone, and ends with the turn', async () => {
    const { host, mountOwn, call, post, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    const pid = Number(text(await call(a.capability, 'send')).split(':')[0])
    const provider = new AbortController()
    const slow = post(a.capability, { id: 2, method: 'tools/call', params: { name: 'slow', arguments: {} } }, provider.signal).catch(() => 'dropped')
    await until(() => seen().some((line) => line.endsWith('tools/call slow')))
    host.closeTurn('turn_a')
    expect(alive(pid)).toBe(true)
    provider.abort()
    expect(await slow).toBe('dropped')
    await until(() => !alive(pid))
    expect(seen().some((line) => / notifications\/cancelled manor_\d+$/.test(line))).toBe(true)
  })

  it('ends with the server, also in the middle of a call', async () => {
    const { pool, mountOwn, call, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    const pid = Number(text(await call(a.capability, 'send')).split(':')[0])
    const slow = call(a.capability, 'slow', 2)
    await until(() => seen().some((line) => line.endsWith('tools/call slow')))
    pool.close()
    expect((await slow).reply.result?.isError).toBe(true)
    await until(() => !alive(pid))
    expect(() => pool.turn(row.id, upstream, {}, tmpdir())).toThrow('Manor is shutting down.')
  })

  it('refuses a write the broker does not admit before the process sees it', async () => {
    const { capabilities, brokered, mountOwn, call, seen } = await setup()
    const a = mountOwn('chat_a', 'turn_a')
    expect((await call(undefined, 'send')).status).toBe(404)
    capabilities.closeTurn('turn_a')
    expect((await call(a.capability, 'send')).reply.result?.isError).toBe(true)
    expect([brokered, seen()]).toEqual([[], []])
  })

  it('shows and forwards only the tools Manor allows', async () => {
    const { brokered, mountOwn, call, post } = await setup()
    const a = mountOwn('chat_a', 'turn_a', { allowTools: ['send'] })
    expect((await post(a.capability, list)).reply.result).toEqual({ tools: [{ name: 'send' }] })
    expect(text(await call(a.capability, 'crash'))).toBe('mail.crash is not available in Manor.')
    expect(brokered).toEqual([])
  })
})

describe('needsProxyProcess', () => {
  const attached = (name: string, url?: string) => ({ server: { ...row, name, ...(url === undefined ? {} : { url }) }, disabledTools: [] })
  it('keeps the proxy only for rows whose protocol it answers', () => {
    expect(['executor', 'codex-computer'].map((name) => needsProxyProcess(attached(name)))).toEqual([true, true])
    expect(['computer', 'supabase', 'mail'].map((name) => needsProxyProcess(attached(name)))).toEqual([false, false, false])
    expect([needsProxyProcess(attached('figma', 'https://example.test/mcp')), needsProxyProcess(attached('executor', 'https://example.test/mcp'))]).toEqual([false, true])
  })
})

describe('sharesStdioProcess', () => {
  const attached = (draft: { name: string; command: string; args: string[] }) => ({ server: { ...row, ...draft }, disabledTools: [] })
  it('shares only Manor\'s own stdio servers on this runtime', () => {
    const own = [mailMcpDraft(), calendarMcpDraft(), remindersMcpDraft()]
    expect(own.map((draft) => sharesStdioProcess(attached(draft)))).toEqual(own.map(() => true))
    expect(sharesStdioProcess(attached({ ...mailMcpDraft(), args: ['/elsewhere/mailMcp.mjs'] }))).toBe(false)
    expect(sharesStdioProcess(attached({ name: 'mail', command: 'npx', args: ['some-mail-mcp'] }))).toBe(false)
    expect(sharesStdioProcess(attached({ name: 'supabase', command: 'npx', args: ['@supabase/mcp-server-supabase'] }))).toBe(false)
    expect(sharesStdioProcess({ ...attached(mailMcpDraft()), server: { ...attached(mailMcpDraft()).server, url: 'https://example.test/mcp' } })).toBe(false)
  })
})

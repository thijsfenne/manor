import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPaperListing, createPaperWaker, paperEndpoint } from '../src/mcp/paperOnDemand.js'
import type { JsonRecord } from '../src/mcp/stdio.js'

const stored = {
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'paper' } },
  tools: { tools: [{ name: 'write_html' }] },
}
const live = {
  initialize: { ...stored.initialize, serverInfo: { name: 'paper-live' } },
  tools: { tools: [{ name: 'get_basic_info' }] },
}
const called = { content: [{ type: 'text', text: 'done' }] }

const request = (method: string, id?: number, params?: JsonRecord): JsonRecord => ({
  jsonrpc: '2.0',
  method,
  ...(id === undefined ? {} : { id }),
  ...(params === undefined ? {} : { params }),
})
const toolCall = (id: number) => request('tools/call', id, { name: 'write_html', arguments: {} })

async function body(incoming: IncomingMessage): Promise<JsonRecord> {
  const chunks: Buffer[] = []
  for await (const chunk of incoming) chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRecord
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('No port')
  return `http://127.0.0.1:${address.port}`
}

const servers: Server[] = []
let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'manor-paper-'))
  file = path.join(folder, 'state', 'paper-tools.json')
})

afterEach(async () => {
  for (const server of servers.splice(0)) server.close()
  await rm(folder, { recursive: true, force: true })
})

/** A fake Paper and broker; `app.open` stands for the desktop app running. */
async function setup({ open = false, listed = true, approve = true, nextCursor = false } = {}) {
  const app = { open, starts: 0 }
  const received: unknown[] = []
  const upstream = createServer(async (incoming, response) => {
    const message = await body(incoming)
    received.push(message.method)
    if (message.id === undefined) {
      response.writeHead(202).end()
      return
    }
    const result = message.method === 'initialize'
      ? live.initialize
      : message.method === 'tools/list'
        ? { ...live.tools, ...(nextCursor ? { nextCursor: 'more' } : {}) }
        : called
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  const broker = createServer((_incoming, response) => {
    response.writeHead(approve ? 200 : 403, { 'content-type': 'application/json' })
    response.end(JSON.stringify(approve ? { approved: true } : { error: 'denied' }))
  })
  servers.push(upstream, broker)
  if (listed) {
    const seed = createPaperListing(file)
    await seed.remember(request('initialize', 1), { result: stored.initialize })
    await seed.remember(request('tools/list', 2), { result: stored.tools })
  }

  const listening = async () => app.open
  const wake = createPaperWaker({
    listening,
    start: async () => {
      app.starts += 1
      app.open = true
    },
  })
  const endpoint = paperEndpoint(
    { name: 'paper', command: '', args: [], envKeys: [], url: `${await listen(upstream)}/mcp`, httpHeaders: {} },
    await listen(broker),
    {},
    { listening, wake, listing: createPaperListing(file) },
  )
  const send = (message: JsonRecord) => endpoint(message, 'held', new AbortController().signal)
  return { app, received, send }
}

describe('paperEndpoint', () => {
  it('answers from the stored listing while Paper is closed', async () => {
    const { app, received, send } = await setup()
    expect(await send(request('initialize', 1))).toEqual({
      jsonrpc: '2.0', id: 1, result: { ...stored.initialize, capabilities: { tools: {} } },
    })
    expect(await send(request('notifications/initialized'))).toBeUndefined()
    expect(await send(request('tools/list', 2))).toEqual({ jsonrpc: '2.0', id: 2, result: stored.tools })
    expect(await send(request('ping', 3))).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
    expect(await send(request('resources/list', 4))).toMatchObject({ id: 4, error: { code: -32601 } })
    expect(await send(request('initialize', 5, { protocolVersion: '2025-03-26' }))).toMatchObject({
      result: { protocolVersion: '2025-03-26' },
    })
    expect(received).toEqual([])
    expect(app.starts).toBe(0)
  })

  it('starts Paper for an approved tool call and opens its own upstream session', async () => {
    const { app, received, send } = await setup()
    expect(await send(toolCall(5))).toEqual({ jsonrpc: '2.0', id: 5, result: called })
    expect(app.starts).toBe(1)
    expect(received).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
  })

  it('refuses a call without a name before it can start Paper', async () => {
    const { app, received, send } = await setup()
    expect(await send(request('tools/call', 7))).toMatchObject({ id: 7, result: { isError: true } })
    expect(app.starts).toBe(0)
    expect(received).toEqual([])
  })

  it('answers with the reason when the first start fails', async () => {
    const endpoint = paperEndpoint(
      { name: 'paper', command: '', args: [], envKeys: [], url: 'http://127.0.0.1:9/mcp', httpHeaders: {} },
      'http://127.0.0.1:9',
      {},
      { listening: async () => false, wake: () => Promise.reject(new Error('no Paper here')), listing: createPaperListing(file) },
    )
    expect(await endpoint(request('initialize', 1), 'held', new AbortController().signal)).toEqual({
      jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'no Paper here' },
    })
  })

  it('does not start Paper for a denied call', async () => {
    const { app, received, send } = await setup({ approve: false })
    expect(await send(toolCall(6))).toEqual({
      jsonrpc: '2.0', id: 6, result: { isError: true, content: [{ type: 'text', text: 'denied' }] },
    })
    expect(app.starts).toBe(0)
    expect(received).toEqual([])
  })

  it('starts Paper once to learn its tools when nothing is stored', async () => {
    const { app, send } = await setup({ listed: false })
    expect(await send(request('initialize', 1))).toEqual({ jsonrpc: '2.0', id: 1, result: live.initialize })
    expect(await send(request('tools/list', 2))).toEqual({ jsonrpc: '2.0', id: 2, result: live.tools })
    expect(app.starts).toBe(1)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(live)
    expect(await createPaperListing(file).read()).toEqual(live)
  })

  it('forwards while Paper is open and refreshes the listing', async () => {
    const { app, received, send } = await setup({ open: true })
    await send(request('initialize', 1))
    expect(await send(request('tools/list', 2))).toEqual({ jsonrpc: '2.0', id: 2, result: live.tools })
    expect(received).toEqual(['initialize', 'tools/list'])
    expect(await createPaperListing(file).read()).toEqual(live)
    expect(app.starts).toBe(0)
  })

  it('does not store one page of a longer tool list', async () => {
    const { send } = await setup({ open: true, nextCursor: true })
    await send(request('tools/list', 2))
    expect((await createPaperListing(file).read())?.tools).toEqual(stored.tools)
  })
})

describe('createPaperListing', () => {
  it('reads a corrupt file as nothing stored', async () => {
    for (const text of ['{"initialize":', '{"initialize":{},"tools":{}}']) {
      await writeFile(path.join(folder, 'corrupt.json'), text)
      expect(await createPaperListing(path.join(folder, 'corrupt.json')).read()).toBeUndefined()
    }
  })
})

describe('createPaperWaker', () => {
  it('shares one start between concurrent calls', async () => {
    let open = false
    let starts = 0
    const wake = createPaperWaker({ listening: async () => open, start: async () => { starts += 1; open = true } })
    await Promise.all([wake(), wake()])
    expect(starts).toBe(1)
  })

  it('gives up after waitMs, and the next call starts again', async () => {
    let starts = 0
    const wake = createPaperWaker({ listening: async () => false, start: async () => { starts += 1 }, waitMs: 20, pollMs: 5 })
    await expect(wake()).rejects.toThrow('Paper Desktop did not start. Start it, then try again.')
    await expect(wake()).rejects.toThrow('Paper Desktop did not start.')
    expect(starts).toBe(2)
  })

  it('rejects with the error start gave', async () => {
    const failure = new Error('not installed')
    const wake = createPaperWaker({ listening: async () => false, start: () => Promise.reject(failure) })
    await expect(wake()).rejects.toBe(failure)
  })
})

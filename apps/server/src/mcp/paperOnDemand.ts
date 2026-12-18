import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { EffectProxyUpstream } from './effectProxyAttachment.js'
import { HttpConnector, toolCallName } from './httpConnector.js'
import { connectorEndpoint, type McpEndpoint } from './httpHost.js'
import { PAPER_DESKTOP_URL } from './paperAttachment.js'
import { PROTOCOL_VERSIONS, type JsonRecord } from './stdio.js'
import { isRecord } from '../isRecord.js'

const CONNECT_TIMEOUT_MS = 500
const START_TIMEOUT_MS = 10_000

interface Listing {
  initialize: JsonRecord
  tools: JsonRecord
}

async function loadListing(file: string): Promise<Listing | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!isRecord(value) || !isRecord(value.initialize) || !isRecord(value.tools) || !Array.isArray(value.tools.tools)) return undefined
    return { initialize: value.initialize, tools: value.tools }
  } catch {
    return undefined
  }
}

/** Paper's last `initialize` and `tools/list` results, kept in `file` so they survive a restart. */
export function createPaperListing(file: string) {
  let loading: Promise<{ current: Partial<Listing>; saved: string | undefined }> | undefined
  let writing = Promise.resolve()
  const load = () => (loading ??= loadListing(file).then((stored) => ({
    current: { ...stored },
    saved: stored === undefined ? undefined : JSON.stringify(stored),
  })))

  const read = async (): Promise<Listing | undefined> => {
    const { initialize, tools } = (await load()).current
    return initialize === undefined || tools === undefined ? undefined : { initialize, tools }
  }

  return {
    read,
    async remember(message: JsonRecord, reply: JsonRecord | undefined): Promise<void> {
      const key = message.method === 'initialize' ? 'initialize' : message.method === 'tools/list' ? 'tools' : undefined
      const result = reply?.result
      if (key === undefined || !isRecord(result)) return
      const paged = isRecord(message.params) && message.params.cursor !== undefined
      if (key === 'tools' && (paged || result.nextCursor !== undefined || !Array.isArray(result.tools))) return
      const state = await load()
      state.current[key] = result
      // One write at a time, because every turn shares this listing and its temp file.
      writing = writing.then(async () => {
        const listing = await read()
        if (listing === undefined) return
        const text = JSON.stringify(listing)
        if (text === state.saved) return
        try {
          await mkdir(path.dirname(file), { recursive: true })
          // Its own temp name: a second Manor server on this Mac shares the folder.
          const temp = `${file}.${process.pid}.tmp`
          await writeFile(temp, text)
          await rename(temp, file)
          state.saved = text
        } catch (error: unknown) {
          console.warn(`[manor] could not save Paper's tool list: ${error instanceof Error ? error.message : 'write failed'}`)
        }
      })
      await writing
    },
  }
}

/** Starts Paper unless it already listens, then waits until it does. Concurrent calls share one wake. */
export function createPaperWaker({ listening, start, waitMs = 20_000, pollMs = 250 }: {
  listening: () => Promise<boolean>
  start: () => Promise<void>
  waitMs?: number
  pollMs?: number
}): () => Promise<void> {
  let waking: Promise<void> | undefined
  const wake = async () => {
    if (await listening()) return
    const deadline = Date.now() + waitMs
    await start()
    while (!(await listening())) {
      if (Date.now() >= deadline) throw new Error('Paper Desktop did not start. Start it, then try again.')
      await delay(pollMs)
    }
  }
  return () => (waking ??= wake().finally(() => { waking = undefined }))
}

/** Whether something accepts connections on Paper's port; sends nothing to it. */
export function paperListening(): Promise<boolean> {
  const { hostname, port } = new URL(PAPER_DESKTOP_URL)
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: Number(port) })
    const settle = (open: boolean) => {
      clearTimeout(timer)
      socket.destroy()
      resolve(open)
    }
    const timer = setTimeout(() => settle(false), CONNECT_TIMEOUT_MS)
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

export function startPaper(): Promise<void> {
  if (process.platform !== 'darwin') {
    return Promise.reject(new Error('Manor can start Paper Desktop only on a Mac. Start it, then try again.'))
  }
  return new Promise((resolve, reject) => {
    // `-g` keeps the app in the background, so starting it does not take focus.
    execFile('/usr/bin/open', ['-g', '-a', 'Paper'], { timeout: START_TIMEOUT_MS }, (error) => {
      if (error === null) resolve()
      else reject(new Error('Manor could not start Paper Desktop. Check that it is installed, then try again.'))
    })
  })
}

/**
 * Paper's connector with the app started on demand: only an approved tool call starts
 * Paper (or the first use ever, to learn its tools), everything else is answered while
 * it is closed from what it said last time, and Manor never quits Paper.
 */
export function paperEndpoint(
  upstream: EffectProxyUpstream,
  brokerUrl: string,
  secretEnv: NodeJS.ProcessEnv | undefined,
  paper: {
    listening: () => Promise<boolean>
    wake: () => Promise<void>
    listing: ReturnType<typeof createPaperListing>
  },
): McpEndpoint {
  const forward = connectorEndpoint(new HttpConnector(upstream, brokerUrl, () => undefined, secretEnv, paper.wake))
  return async (message, capability, closed) => {
    if (toolCallName(message) === undefined && !(await paper.listening())) {
      const stored = await paper.listing.read()
      if (stored !== undefined) return closedReply(message, stored)
      try {
        await paper.wake()
      } catch (error: unknown) {
        return failure(message.id, -32000, error instanceof Error ? error.message : 'Paper Desktop did not start.')
      }
    }
    const reply = await forward(message, capability, closed)
    await paper.listing.remember(message, reply)
    return reply
  }
}

/** An error answer for a request; a notification gets none. */
function failure(id: unknown, code: number, message: string): JsonRecord | undefined {
  return id === undefined || id === null ? undefined : { jsonrpc: '2.0', id, error: { code, message } }
}

function closedReply({ id, method, params }: JsonRecord, stored: Listing): JsonRecord | undefined {
  if (id === undefined || id === null) return undefined
  if (method === 'initialize') {
    // The stored version is the one the last client agreed on; this client gets its own when Manor knows it.
    const asked = isRecord(params) ? params.protocolVersion : undefined
    const protocolVersion = typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked) ? asked : stored.initialize.protocolVersion
    // Only tools are advertised, so the client asks for nothing else while Paper is closed.
    return { jsonrpc: '2.0', id, result: { ...stored.initialize, protocolVersion, capabilities: { tools: {} } } }
  }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: stored.tools }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  return failure(id, -32601, 'Paper Desktop is closed. It starts when a tool is called.')
}

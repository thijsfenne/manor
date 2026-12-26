import type { IncomingMessage } from 'node:http'
import { WIRE_VERSION, wireVersionOf } from '@manor/contracts'
import type { WebSocket } from 'ws'

/** Often enough that a client's own silence limit (45 seconds) never ends the socket. */
const HEARTBEAT_MS = 20_000

export const UPDATE_APP = 'Update the Manor app on this phone. This version no longer works with your Mac, where your chats are safe. Copy unsent text before you update.'
export const RELOAD_WINDOW = 'Manor was updated. Reload this window to keep working. Copy unsent text first.'

/**
 * What a client from before the wire version draws. Its contract is frozen in the builds
 * people have, so these frames are written out in its own names and never follow ours.
 */
function firstFrames(browser: boolean, text: string): object[] {
  const greeting = [
    { type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION },
    { type: 'notice', kind: 'error', text },
  ]
  // A window keeps what it shows, so text typed in it can still be copied.
  if (browser) return greeting
  // The phone would go on showing the list it kept from last time. One row takes its place.
  const row = { id: 'update-manor', name: 'Update the Manor app', color: '#8a8a8a', character: '', driver: 'claude', allowedTools: [], role: '' }
  return [...greeting, { type: 'roster', agents: [row] }, { type: 'directory', projects: [], chats: [], workHandoffs: [] }]
}

function answer(raw: string, text: string): object | undefined {
  let frame: unknown
  try {
    frame = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof frame !== 'object' || frame === null) return undefined
  const { type, requestId, chatId } = frame as Record<string, unknown>
  if (type === 'ping') return { type: 'ack', requestId }
  // A chat it opens says it too, so no screen is left waiting for its messages.
  if (type === 'open_chat' && typeof chatId === 'string') {
    const note = { id: 'update-manor', chatId, ts: Date.now(), type: 'system_note', kind: 'error', text }
    return { type: 'snapshot', chatId, events: [note], usage: {} }
  }
  if (typeof requestId === 'string') return { type: 'notice', kind: 'error', text, requestId }
  return type === 'send_message' ? { type: 'notice', kind: 'error', text } : undefined
}

/**
 * Takes a socket whose client speaks another version of the contract, and says whether it
 * did. That client is told to update, and nothing it asks is carried out: read by the
 * wrong contract, a request could be done by half.
 */
export function turnsAway(socket: WebSocket, request: IncomingMessage): boolean {
  const theirs = wireVersionOf(request.url)
  if (theirs === WIRE_VERSION) return false
  const browser = request.headers['user-agent']?.startsWith('Mozilla/') === true
  const text = browser ? RELOAD_WINDOW : UPDATE_APP
  const send = (frame: object) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame))
  }
  // A client that names a version reads the one in `host_capabilities` and says the rest itself.
  const older = theirs === 1
  for (const frame of older ? firstFrames(browser, text) : [{ type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION }]) send(frame)
  let alive = true
  socket.on('pong', () => { alive = true })
  const pulse = setInterval(() => {
    if (!alive) { socket.terminate(); return }
    alive = false
    socket.ping()
    send({ type: 'heartbeat' })
  }, HEARTBEAT_MS)
  pulse.unref()
  socket.on('close', () => clearInterval(pulse))
  socket.on('error', () => clearInterval(pulse))
  socket.on('message', (raw) => {
    const reply = answer(raw.toString(), text)
    if (reply !== undefined && (older || (reply as { type: string }).type === 'ack')) send(reply)
  })
  return true
}

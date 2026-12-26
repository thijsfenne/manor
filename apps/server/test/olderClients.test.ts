import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { WIRE_VERSION } from '@manor/contracts'
import { afterEach, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { RELOAD_WINDOW, UPDATE_APP, turnsAway } from '../src/olderClients.js'

const open: { close(): void }[] = []
afterEach(() => { for (const one of open.splice(0)) one.close() })

type Frame = { type: string; [key: string]: unknown }

/** A client on a server that only turns clients away; `served` counts the ones it let through. */
async function connect(query: string, userAgent = 'Manor/1 CFNetwork/3860 Darwin/27.0') {
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  let served = 0
  wss.on('connection', (socket, request) => { if (!turnsAway(socket, request)) served += 1 })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws${query}`, { headers: { 'user-agent': userAgent } })
  open.push({ close: () => { socket.terminate(); wss.close(); server.close() } })
  const frames: Frame[] = []
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Frame))
  await new Promise((resolve) => socket.once('open', resolve))
  /** Every frame up to the answer to a ping sent now. */
  const settled = async () => {
    const requestId = `ping-${Math.random()}`
    socket.send(JSON.stringify({ type: 'ping', requestId }))
    await expect.poll(() => frames.some((frame) => frame.type === 'ack' && frame.requestId === requestId)).toBe(true)
    return frames.splice(0).filter((frame) => frame.type !== 'ack')
  }
  return { send: (message: object) => socket.send(JSON.stringify(message)), settled, served: () => served }
}

it('tells a phone from before the wire version to update, in the names that phone reads', async () => {
  const phone = await connect('?token=t&directory=patch')
  const greeting = await phone.settled()
  expect(greeting.map((frame) => frame.type)).toEqual(['host_capabilities', 'notice', 'roster', 'directory'])
  expect(greeting[1]).toMatchObject({ kind: 'error', text: UPDATE_APP })
  // The old name of the list: its contract refuses a roster without it.
  expect(greeting[2]!.agents).toMatchObject([{ name: 'Update the Manor app' }])

  phone.send({ type: 'open_chat', chatId: 'c1' })
  phone.send({ type: 'create_chat', requestId: 'r1' })
  phone.send({ type: 'send_message', chatId: 'c1', text: 'Hello' })
  phone.send({ type: 'register_push_token', token: 'x' })
  expect(await phone.settled()).toMatchObject([
    { type: 'snapshot', chatId: 'c1', events: [{ type: 'system_note', text: UPDATE_APP }] },
    { type: 'notice', requestId: 'r1', text: UPDATE_APP },
    { type: 'notice', text: UPDATE_APP },
  ])
  expect(phone.served()).toBe(0)
})

it('asks a window left open across the update to reload, and leaves its lists alone', async () => {
  const page = await connect('', 'Mozilla/5.0 (Macintosh)')
  expect(await page.settled()).toMatchObject([{ type: 'host_capabilities' }, { type: 'notice', text: RELOAD_WINDOW }])
})

it('only names its version to a client that knows about versions, and serves one that matches', async () => {
  const newer = await connect(`?wire=${WIRE_VERSION + 1}`)
  newer.send({ type: 'send_message', chatId: 'c1', text: 'Hello' })
  expect(await newer.settled()).toEqual([{ type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION }])
  const same = await connect(`?wire=${WIRE_VERSION}`)
  await expect.poll(same.served).toBe(1)
})

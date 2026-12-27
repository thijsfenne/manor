import { once } from 'node:events'
import type { AddressInfo, Socket } from 'node:net'
import { WebSocket, WebSocketServer } from 'ws'
import { expect, it, onTestFinished } from 'vitest'
import { createSocketPings } from '../src/socketPings.js'

it('keeps a client whose answer waits behind a long upload, and drops one that went silent', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  onTestFinished(() => { for (const client of server.clients) client.terminate(); server.close() })
  await once(server, 'listening')
  const clients = new Set<WebSocket>()
  const pings = createSocketPings(clients)
  let connection!: Socket
  let received = 0
  server.on('connection', (socket, request) => {
    clients.add(socket)
    connection = request.socket
    pings.watch(socket, request.socket)
    socket.on('message', () => { received += 1 })
  })
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, { autoPong: false })
  await once(client, 'open')
  // One large message, a part of it per round: no pong can go out before it is whole.
  const raw = (client as unknown as { _socket: Socket })._socket
  const part = Buffer.alloc(1_000)
  const frame = Buffer.from([0x82, 0xfe, 0x0f, 0xa0, 0, 0, 0, 0])
  for (const chunk of [Buffer.concat([frame, part]), part, part, part]) {
    const before = connection.bytesRead
    raw.write(chunk)
    await expect.poll(() => connection.bytesRead).toBe(before + chunk.length)
    pings.round()
    expect(clients.size).toBe(1)
  }
  await expect.poll(() => received).toBe(1)

  pings.round()
  expect(clients.size).toBe(0)
  await once(client, 'close')
})

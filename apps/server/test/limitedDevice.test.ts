import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import WebSocket from 'ws'
import { freePort, serverDir, withoutCheckoutSettings } from './serverProcess.js'
import { WIRE_VERSION, parsePairingLink } from '@manor/contracts'
import { createWorkspaceConnection, type ConnectionStatus, type SocketAdapter } from '@manor/client-runtime/connection'
import { OWNER_ONLY_REFUSAL, SCOPE_REFUSAL } from '../src/deviceScope.js'
import { UPDATE_APP } from '../src/olderClients.js'

/**
 * A phone limited to one bot, end to end: the real server process with the mock
 * driver, an owner socket on the local access token and a limited socket on a device
 * token from a real pairing link. It proves the server, not the phone, keeps the rest of
 * the house from that device: refused requests, and a live stream that carries none of
 * the other conversations while they run.
 */
let server: ChildProcess | undefined
let home: string | undefined
const sockets: WebSocket[] = []
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.terminate()
  server?.kill('SIGKILL')
  if (home !== undefined) rmSync(home, { recursive: true, force: true })
})



type Frame = { type: string; [key: string]: unknown }

/** A socket that keeps every frame it got, and waits for one that matches. */
function client(url: string, headers: Record<string, string> = {}) {
  const socket = new WebSocket(url, { headers })
  sockets.push(socket)
  const frames: Frame[] = []
  const waiters: { match: (frame: Frame) => boolean; resolve: (frame: Frame) => void }[] = []
  socket.on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as Frame
    frames.push(frame)
    for (const waiter of [...waiters]) {
      if (!waiter.match(frame)) continue
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(frame)
    }
  })
  const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)))
  return {
    frames,
    closed,
    send: (message: object) => socket.send(JSON.stringify(message)),
    next: (match: (frame: Frame) => boolean, what: string, ms = 15_000) => new Promise<Frame>((resolve, reject) => {
      const seen = frames.find(match)
      if (seen !== undefined) { resolve(seen); return }
      const timer = setTimeout(() => reject(new Error(`No ${what} within ${ms} ms`)), ms)
      waiters.push({ match, resolve: (frame) => { clearTimeout(timer); resolve(frame) } })
    }),
  }
}

const dmOf = (frame: Frame, botId: string) =>
  (frame.chats as { id: string; kind: string; memberIds: string[] }[]).find((chat) => chat.kind === 'dm' && chat.memberIds[0] === botId)?.id

const botReply = (chatId: string) => (frame: Frame) =>
  frame.type === 'event' && frame.chatId === chatId && (frame.event as { type: string }).type === 'bot_message'

it('keeps a phone limited to one bot inside its DM, shares that DM with the owner, and shuts it out once the bot is gone', async () => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'manor-limited-device-')))
  const dataDir = path.join(home, '.manor')
  const port = await freePort()
  let log = ''
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(path.join(dataDir, '.env'), `MANOR_PORT=${port}\n`)
  server = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: serverDir,
    env: { ...withoutCheckoutSettings(), PATH: process.env.PATH ?? '', HOME: home, MANOR_DATA_DIR: dataDir, MANOR_DRIVER: 'mock', MANOR_EFFECT_MODE: 'confirm', MANOR_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout?.on('data', (chunk) => { log += String(chunk) })
  server.stderr?.on('data', (chunk) => { log += String(chunk) })
  await expect.poll(async () => {
    if (server?.exitCode !== null) throw new Error(`The server stopped during its start:\n${log}`)
    try { return (await fetch(`http://127.0.0.1:${port}/health`)).ok } catch { return false }
  }, { timeout: 25_000, interval: 200 }).toBe(true)

  const ownerToken = readFileSync(path.join(dataDir, 'local-access-token'), 'utf8').trim()
  // A Host that is not loopback, as a phone's own request would carry: a link on
  // loopback opens nothing on a phone, so the server makes none for it.
  const owner = client(`ws://127.0.0.1:${port}/ws?wire=${WIRE_VERSION}&token=${ownerToken}`, { host: `manor.test:${port}` })

  // Two bots, each with a DM the owner talks in.
  await owner.next((frame) => frame.type === 'roster', 'first roster')
  const bot = { color: '#8B7EC8', driver: 'claude', allowedTools: [], mcpServers: [], memoryScope: false }
  owner.send({ type: 'save_bot', requestId: 'save-a', bot: { ...bot, name: 'Juniper', character: 'You are Juniper.', isCos: true } })
  owner.send({ type: 'save_bot', requestId: 'save-b', bot: { ...bot, name: 'Marlow', character: 'You are Marlow.', isCos: false } })
  const roster = await owner.next((frame) => frame.type === 'roster' && (frame.bots as unknown[]).length === 2, 'roster with two bots')
  const bots = roster.bots as { id: string; name: string }[]
  const limitedBot = bots.find((entry) => entry.name === 'Juniper')!.id
  const otherBot = bots.find((entry) => entry.name === 'Marlow')!.id

  owner.send({ type: 'create_chat', kind: 'dm', memberIds: [limitedBot], openingMessage: { text: 'Owner note for the limited bot' } })
  owner.send({ type: 'create_chat', kind: 'dm', memberIds: [otherBot], openingMessage: { text: 'Owner secret for the other bot' } })
  const listed = await owner.next((frame) => frame.type === 'directory' && dmOf(frame, limitedBot) !== undefined && dmOf(frame, otherBot) !== undefined, 'both DMs')
  const limitedDm = dmOf(listed, limitedBot)!
  const otherDm = dmOf(listed, otherBot)!
  await owner.next(botReply(limitedDm), 'first reply in the limited DM')
  await owner.next(botReply(otherDm), 'first reply in the other DM')

  // Settings → Phone with Limit to: a one-time link whose device reaches one bot.
  owner.send({ type: 'create_pairing_link', requestId: 'link', botId: limitedBot, personName: 'Guest Person' })
  const link = await owner.next((frame) => frame.type === 'pairing_link', 'pairing link')
  const code = parsePairingLink(String(link.link))!.code
  const paired = await fetch(`http://127.0.0.1:${port}/pair`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Guest phone' }),
  })
  expect(paired.status).toBe(200)
  const { token: guestToken } = await paired.json() as { token: string }

  // The owner's device list names the limit.
  const access = await owner.next((frame) => frame.type === 'phone_access' &&
    (frame.access as { devices: { botId?: string }[] }).devices.some((device) => device.botId === limitedBot), 'limited device in the list')
  expect((access.access as { devices: { personName?: string }[] }).devices[0]?.personName).toBe('Guest Person')

  const guest = client(`ws://127.0.0.1:${port}/ws?wire=${WIRE_VERSION}&token=${guestToken}`)
  const scope = await guest.next((frame) => frame.type === 'device_scope', 'device scope')
  // The same DM the owner talks in: one conversation, one memory.
  expect(scope).toEqual({ type: 'device_scope', botId: limitedBot, chatId: limitedDm })
  const guestRoster = await guest.next((frame) => frame.type === 'roster', 'guest roster')
  expect((guestRoster.bots as { id: string }[]).map((entry) => entry.id)).toEqual([limitedBot])
  const guestListing = await guest.next((frame) => frame.type === 'directory', 'guest directory')
  expect((guestListing.chats as { id: string }[]).map((chat) => chat.id)).toEqual([limitedDm])
  expect(guestListing.projects).toEqual([])
  expect(guestListing.workHandoffs).toEqual([])

  // The app's own connection, on this version, goes live and gets its listing.
  const statuses: ConnectionStatus[] = []
  const received: string[] = []
  const app = createWorkspaceConnection({
    url: `ws://127.0.0.1:${port}/ws`,
    auth: { getToken: () => guestToken },
    sockets: { openState: WebSocket.OPEN, create: (url) => new WebSocket(url) as unknown as SocketAdapter },
    onStatus: (status) => statuses.push(status),
    onMessage: (message) => received.push(message.type),
  })
  try {
    await expect.poll(() => statuses.includes('host_outdated') || received.includes('directory')).toBe(true)
    expect(statuses).not.toContain('host_outdated')
    expect(statuses.at(-1)).toBe('live')
  } finally {
    app.dispose()
  }

  // It learns the server's version and nothing else about the Mac.
  expect(await guest.next((frame) => frame.type === 'host_capabilities', 'host capabilities'))
    .toEqual({ type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION })

  // A build from before the wire version is still told to update, and gets nothing of the DM.
  const older = client(`ws://127.0.0.1:${port}/ws?token=${guestToken}`)
  expect(await older.next((frame) => frame.type === 'notice', 'update notice')).toMatchObject({ kind: 'error', text: UPDATE_APP })
  older.send({ type: 'open_chat', chatId: limitedDm })
  const turnedAway = await older.next((frame) => frame.type === 'snapshot', 'update note')
  expect(turnedAway.events).toMatchObject([{ type: 'system_note', text: UPDATE_APP }])

  // Both sides learn at once that two people write there, before the guest wrote a word.
  const sharedIds = (frame: Frame) => (frame.chats as { id: string; shared?: true }[]).filter((chat) => chat.shared === true).map((chat) => chat.id)
  const marked = await owner.next((frame) => frame.type === 'directory' && sharedIds(frame).length > 0, 'shared DM in the list')
  expect(sharedIds(marked)).toEqual([limitedDm])

  // Refused: another bot's chat, the workspace lists, Sessions, mail, settings, search.
  const refused = [
    { type: 'open_chat', chatId: otherDm },
    { type: 'send_message', chatId: otherDm, text: 'Let me in' },
    { type: 'create_chat', kind: 'dm', memberIds: [otherBot], openingMessage: { text: 'A DM of my own' } },
    { type: 'create_chat', mode: 'single', title: 'A Session', openingMessage: { text: 'Start work' } },
    { type: 'accept_work_handoff', handoffId: 'any' },
    { type: 'mail_load', refresh: true },
    { type: 'mail_open', requestId: 'mail-open', threadId: 'thread-1' },
    { type: 'get_phone_access' },
    { type: 'create_pairing_link' },
    { type: 'save_house_settings', settings: {} },
    { type: 'search', query: 'secret' },
    { type: 'list_vault' },
    { type: 'get_bot_notes', botId: otherBot },
    { type: 'save_bot', bot: { ...bot, name: 'Intruder', character: 'x', isCos: false } },
    // A push address it never registered, such as the owner's.
    { type: 'unregister_push_token', token: 'ExponentPushToken[owner-address]' },
  ]
  for (const [index, message] of refused.entries()) {
    const requestId = `refused-${index}`
    // A frame without a request id gets its notice without one; the next notice is its answer.
    const before = guest.frames.length
    guest.send({ ...message, requestId })
    const answer = await guest.next((frame) => frame.requestId === requestId ||
      (frame.type === 'notice' && frame.requestId === undefined && guest.frames.indexOf(frame) >= before), `answer to ${message.type}`, 5_000)
    expect(answer, message.type).toMatchObject({ type: 'notice', kind: 'error', text: SCOPE_REFUSAL })
  }

  // Allowed: its DM, with what the owner said there, and a message the bot hears as the guest's.
  guest.send({ type: 'open_chat', chatId: limitedDm })
  const snapshot = await guest.next((frame) => frame.type === 'snapshot' && frame.chatId === limitedDm, 'snapshot of her DM')
  expect(JSON.stringify(snapshot.events)).toContain('Owner note for the limited bot')

  const repliesBefore = owner.frames.filter(botReply(limitedDm)).length
  guest.send({ type: 'send_message', chatId: limitedDm, text: 'Hello from the guest' })
  const heard = await guest.next((frame) => botReply(limitedDm)(frame) && JSON.stringify(frame).includes('Hello from the guest'), 'reply to the guest')
  // The mock bot quotes the model text: the guest's name rides in front of the words.
  expect(JSON.stringify(heard)).toContain('Guest Person wrote this message on their own phone')
  // The owner's DM is that same chat: the guest's message and the reply reach the owner.
  await owner.next((frame) => frame.type === 'event' && frame.chatId === limitedDm &&
    (frame.event as { type: string; text?: string }).type === 'user_message' && (frame.event as { text?: string }).text === 'Hello from the guest', 'guest message on the owner socket')
  await expect.poll(() => owner.frames.filter(botReply(limitedDm)).length).toBeGreaterThan(repliesBefore)

  // Both people see who wrote what: each message in the shared DM names its sender, by
  // first name for the owner. The owner's DM with another bot stays without names.
  const sent = (chatId: string, text: string) => (frame: Frame) => frame.type === 'event' && frame.chatId === chatId &&
    (frame.event as { type: string; text?: string }).type === 'user_message' && (frame.event as { text?: string }).text === text
  const guestMessage = await owner.next(sent(limitedDm, 'Hello from the guest'), 'guest message')
  expect((guestMessage.event as { sender?: unknown }).sender).toEqual({ name: 'Guest Person', guest: true })
  owner.send({ type: 'save_profile', requestId: 'profile', profile: { name: 'Owner Example' } })
  await owner.next((frame) => frame.type === 'profile' && (frame.profile as { name: string }).name === 'Owner Example', 'saved profile')
  owner.send({ type: 'send_message', chatId: limitedDm, text: 'Hello from the owner' })
  const ownerMessage = await guest.next(sent(limitedDm, 'Hello from the owner'), 'owner message on the guest socket')
  expect((ownerMessage.event as { sender?: unknown }).sender).toEqual({ name: 'Owner' })

  // A request for approval in the shared DM: the guest sees it and cannot answer it, the owner can.
  owner.send({ type: 'send_message', chatId: limitedDm, text: 'mock lease card codex-computer' })
  const asked = await guest.next((frame) => frame.type === 'event' && (frame.event as { type: string }).type === 'user_input_request', 'approval card')
  const { requestId, questions } = asked.event as { requestId: string; questions: { id: string; desktopOnly?: boolean }[] }
  expect(questions[0]!.desktopOnly).toBe(true)
  const approval = { type: 'answer_user_input', chatId: limitedDm, requestId, answers: { [questions[0]!.id]: 'Allow once' } }
  guest.send(approval)
  expect(await guest.next((frame) => frame.type === 'notice' && frame.requestId === requestId, 'refused approval')).toMatchObject({ text: OWNER_ONLY_REFUSAL })
  owner.send(approval)
  await owner.next((frame) => botReply(limitedDm)(frame) && JSON.stringify(frame).includes('Allowed: codex-computer'), 'reply after the owner approved')

  // The live stream: the owner talks to the other bot while the guest is connected.
  owner.send({ type: 'send_message', chatId: otherDm, text: 'Second secret for the other bot' })
  await owner.next((frame) => botReply(otherDm)(frame) && JSON.stringify(frame).includes('Second secret'), 'other reply on the owner socket')
  const unshared = await owner.next(sent(otherDm, 'Second secret for the other bot'), 'owner message in the other DM')
  expect(unshared.event).not.toHaveProperty('sender')
  // One more heartbeat-free round trip, so anything broadcast meanwhile has reached the guest.
  guest.send({ type: 'ping', requestId: 'flush' })
  await guest.next((frame) => frame.type === 'ack' && frame.requestId === 'flush', 'ping ack')

  const everything = JSON.stringify(guest.frames)
  expect(everything).not.toContain(otherDm)
  expect(everything).not.toContain(otherBot)
  expect(everything).not.toContain('secret for the other bot')
  expect(everything).not.toContain('Second secret')
  const kinds = new Set(guest.frames.map((frame) => frame.type))
  for (const kind of kinds) {
    expect(['device_scope', 'host_capabilities', 'roster', 'directory', 'notice', 'ack', 'heartbeat', 'snapshot', 'event', 'delta', 'turn_state', 'turn_background', 'turn_status', 'turn_context', 'turn_runtime', 'usage', 'chat_overrides']).toContain(kind)
  }

  // Diagnostics describe the whole house: the owner reads them, the limited device does not.
  const diagnostics = (token: string) => fetch(`http://127.0.0.1:${port}/diagnostics`, { headers: { authorization: `Bearer ${token}` } })
  expect((await diagnostics(guestToken)).status).toBe(401)
  expect((await diagnostics(ownerToken)).status).toBe(200)

  // The owner removes the bot: the open socket closes and a new one is turned away.
  owner.send({ type: 'delete_bot', requestId: 'delete', botId: limitedBot })
  expect(await guest.closed).toBe(1008)
  expect(await client(`ws://127.0.0.1:${port}/ws?wire=${WIRE_VERSION}&token=${guestToken}`).closed).toBe(1008)
}, 90_000)

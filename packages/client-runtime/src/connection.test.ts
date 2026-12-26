import { WIRE_VERSION, type Chat, type ClientMessage, type DirectoryMessage, type ServerMessage, type ThreadEvent } from '@manor/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChatMessage } from './commands'
import {
  ANSWER_MS,
  FILL_FIRST_PAUSE_MS,
  FILL_PAUSE_MS,
  OFFLINE_AFTER_MS,
  SLOW_ANSWER_MS,
  connectionBackoffMs,
  createWorkspaceConnection,
  openChatRequest,
  parseServerMessage,
  withMediaOrigin,
  type SocketAdapter,
  type SocketFactory,
} from './connection'
import { UNLINKED_SRC } from './unlinkedMedia'

class FakeSocket implements SocketAdapter {
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((frame: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []

  constructor(readonly url: string) {}

  open() {
    this.readyState = 1
    this.onopen?.()
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }

  send(payload: string) {
    this.sent.push(payload)
  }

  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
}

function fakeSockets() {
  const sockets: FakeSocket[] = []
  const factory: SocketFactory = {
    openState: 1,
    create: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
  }
  return { factory, sockets }
}

afterEach(() => vi.useRealTimers())

describe('workspace connection', () => {
  it('sends only while live and forwards validated non-heartbeat messages', () => {
    const { factory, sockets } = fakeSockets()
    const statuses: string[] = []
    const messages: unknown[] = []
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      sockets: factory,
      onStatus: (status) => statuses.push(status),
      onMessage: (message) => messages.push(message),
    })
    const openChat: ClientMessage = { type: 'open_chat', chatId: 'chat-1' }

    expect(connection.send(openChat)).toBe(false)
    sockets[0]?.open()
    expect(connection.send(openChat)).toBe(true)
    sockets[0]?.receive({ type: 'heartbeat' })
    sockets[0]?.receive({ type: 'chat_created', chatId: 'chat-1' })

    expect(statuses).toEqual(['connecting', 'live'])
    expect(sockets[0]?.sent).toEqual([JSON.stringify(openChat)])
    expect(messages).toEqual([{ type: 'chat_created', chatId: 'chat-1' }])
    connection.dispose()
  })

  it('says which side to update, sends nothing meanwhile and carries on once the server matches', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const statuses: string[] = []
    const messages: ServerMessage[] = []
    const onOpen = vi.fn()
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      sockets: factory,
      onStatus: (status) => statuses.push(status),
      onMessage: (message) => messages.push(message),
      onOpen,
    })
    expect(new URL(sockets[0]!.url).searchParams.get('wire')).toBe(String(WIRE_VERSION))
    sockets[0]!.open()
    // A server from before the version names none.
    sockets[0]!.receive({ type: 'host_capabilities', externalBrowser: null })
    sockets[0]!.receive({ type: 'chat_created', chatId: 'chat-1' })
    expect(statuses.at(-1)).toBe('host_outdated')
    expect(messages).toEqual([])
    expect(connection.send({ type: 'open_chat', chatId: 'chat-1' })).toBe(false)

    // It holds across a restart of the server, and a server gone even further says so.
    sockets[0]!.close()
    vi.advanceTimersByTime(connectionBackoffMs(0))
    sockets.at(-1)!.open()
    expect(statuses.at(-1)).toBe('host_outdated')
    sockets.at(-1)!.receive({ type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION + 1 })
    expect(statuses.at(-1)).toBe('outdated')

    onOpen.mockClear()
    sockets.at(-1)!.receive({ type: 'host_capabilities', externalBrowser: null, wire: WIRE_VERSION })
    expect(statuses.at(-1)).toBe('live')
    expect(onOpen).toHaveBeenCalledOnce()
    expect(connection.send({ type: 'open_chat', chatId: 'chat-1' })).toBe(true)
    connection.dispose()
  })

  it('refreshes rejected auth and reconnects with bounded backoff', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const rejected = vi.fn()
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      auth: { getToken: () => 'token', onRejected: rejected },
      sockets: factory,
      onStatus: () => undefined,
      onMessage: () => undefined,
    })

    sockets[0]?.close()
    expect(rejected).toHaveBeenCalledOnce()
    expect(sockets).toHaveLength(1)
    vi.advanceTimersByTime(connectionBackoffMs(0))
    expect(sockets).toHaveLength(2)
    connection.dispose()
  })

  it('tells the caller once when an explicit reconnect drops a live socket', () => {
    const { factory, sockets } = fakeSockets()
    const closed = vi.fn()
    const statuses: string[] = []
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      sockets: factory,
      onStatus: (status) => statuses.push(status),
      onMessage: () => undefined,
      onClose: closed,
    })

    sockets[0]?.open()
    connection.reconnect()
    expect(sockets[0]?.readyState).toBe(3)
    expect(closed).toHaveBeenCalledOnce()
    // Already down: the socket's own close said so, and a reconnect adds nothing.
    sockets[1]?.close()
    connection.reconnect()
    expect(closed).toHaveBeenCalledTimes(2)
    sockets[2]?.open()
    expect(statuses).toEqual(['connecting', 'live', 'connecting', 'live'])
    connection.dispose()
  })

  it('asks only for newer events of a thread this socket was sent whole', () => {
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const thread = { events: [{ id: 'evt_000001' }, { id: 'evt_000002' }] as ThreadEvent[] }

    sockets[0]?.open()
    expect(openChatRequest('chat-1', thread, connection.holds('chat-1'))).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true })
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {} })
    expect(openChatRequest('chat-1', thread, connection.holds('chat-1'))).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true, after: 'evt_000002', count: 2 })
    expect(openChatRequest('chat-1', { events: [] }, connection.holds('chat-1'))).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true })
    // A frame this build could not read may have been one of its events.
    sockets[0]?.onmessage?.({ data: '{"type":"event","chatId":"chat-1"}' })
    expect(connection.holds('chat-1')).toBe(false)
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {} })
    // A new socket missed whatever happened while it was down.
    connection.reconnect()
    sockets[1]?.open()
    expect(connection.holds('chat-1')).toBe(false)
    connection.dispose()
  })

  it('counts a stored copy only up to its first picture without a link', () => {
    const sync = { epoch: 'run-1', rev: 3 }
    const said = (id: string, src?: string) => ({ id, ts: 1, type: 'user_message', text: id, mentions: [], ...(src === undefined ? {} : { images: [{ name: 'a.png', src }] }) }) as ThreadEvent
    const copy = [said('e1'), said('e2', '/media/linked'), said('e3', UNLINKED_SRC), said('e4')]
    expect(openChatRequest('chat-1', { events: copy, older: true }, false, sync)).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true, after: 'e2', count: 2, from: 'e1', sync })
    // Nothing before it to continue from: the newest stretch comes whole.
    expect(openChatRequest('chat-1', { events: copy.slice(2), older: true }, false, sync)).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true })
  })

  it('keeps the rewrite position of a thread across a reconnect, and drops it with a frame it could not read', () => {
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const thread = { events: [{ id: 'evt_000001' }, { id: 'evt_000002' }] as ThreadEvent[] }
    const sync = { epoch: 'run-1', rev: 3 }
    const request = () => openChatRequest('chat-1', thread, connection.holds('chat-1'), connection.syncOf('chat-1'))

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {}, sync })
    expect(request()).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true, after: 'evt_000002', count: 2, sync })
    connection.reconnect()
    sockets[1]?.open()
    expect(connection.holds('chat-1')).toBe(false)
    expect(request()).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true, after: 'evt_000002', count: 2, sync })
    // A server that sends no position leaves a copy from before a reconnect unusable, as before.
    sockets[1]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {} })
    connection.reconnect()
    sockets[2]?.open()
    expect(request()).toEqual({ type: 'open_chat', chatId: 'chat-1', newestFirst: true })
    sockets[2]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {}, sync })
    sockets[2]?.onmessage?.({ data: '{"type":"event","chatId":"chat-1"}' })
    expect(connection.syncOf('chat-1')).toBeUndefined()
    connection.dispose()
  })

  it('asks for each earlier stretch of a thread that came newest first, once, after a pause, until it is whole', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const said = (index: number) => ({ id: `evt_00000${index}`, ts: index, type: 'user_message', text: 'said', mentions: [] })
    const asked = (socket: FakeSocket | undefined) => socket?.sent.map((payload) => JSON.parse(payload) as ClientMessage).filter((message) => message.type === 'load_older')

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(7), said(8)], usage: {}, older: true })
    // The newest stretch gets a moment to be drawn before the first earlier one is read.
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS - 1)
    expect(asked(sockets[0])).toEqual([])
    vi.advanceTimersByTime(1)
    expect(asked(sockets[0])).toEqual([{ type: 'load_older', chatId: 'chat-1', before: 'evt_000007' }])
    sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000007', events: [said(4), said(5), said(6)], older: true })
    // The same stretch heard twice is asked for once.
    sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000007', events: [said(4), said(5), said(6)], older: true })
    vi.advanceTimersByTime(FILL_PAUSE_MS)
    sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000004', events: [said(1), said(2), said(3)] })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked(sockets[0])?.map((message) => message.type === 'load_older' && message.before)).toEqual(['evt_000007', 'evt_000004'])

    // A stretch still waiting when its socket is replaced is never sent on the new one.
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-2', events: [said(8)], usage: {}, older: true })

    // A partial copy continued on a new socket goes on from the first event it holds.
    connection.reconnect()
    sockets[1]?.open()
    const request = openChatRequest('chat-1', { events: [said(4), said(5)] as ThreadEvent[], older: true }, false, { epoch: 'run-1', rev: 1 })
    expect(request).toMatchObject({ type: 'open_chat', newestFirst: true, after: 'evt_000005', count: 2, from: 'evt_000004' })
    connection.send(request)
    sockets[1]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], after: 'evt_000005', usage: {}, older: true })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked(sockets[0])).toHaveLength(2)
    expect(asked(sockets[1])).toEqual([{ type: 'load_older', chatId: 'chat-1', before: 'evt_000004' }])

    // A fresh newest stretch starts the fill over, even from a stretch this socket asked for before.
    sockets[1]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000004', events: [said(1), said(2), said(3)] })
    sockets[1]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(4), said(5)], usage: {}, older: true })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked(sockets[1])?.map((message) => message.type === 'load_older' && message.before)).toEqual(['evt_000004', 'evt_000004'])
    connection.dispose()
  })

  it('follows only the answer to its latest ask, and lets a reopened copy start its fill again unless an ask waits', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const said = (index: number) => ({ id: `evt_00000${index}`, ts: index, type: 'user_message', text: 'said', mentions: [] })
    const asked = () => sockets[0]?.sent.map((payload) => JSON.parse(payload) as ClientMessage).flatMap((message) => message.type === 'load_older' ? [message.before] : [])
    const reopen = (...indexes: number[]) => {
      const request = openChatRequest('chat-1', { events: indexes.map(said) as ThreadEvent[], older: true }, false, { epoch: 'run-1', rev: 1 })
      expect(request).toMatchObject({ from: `evt_00000${indexes[0]}` })
      connection.send(request)
      sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], after: `evt_00000${indexes.at(-1)}`, usage: {}, older: true })
    }

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(8), said(9)], usage: {}, older: true })
    // A continuation, then a fresh newest stretch, land while the first ask waits: it goes out once.
    reopen(8, 9)
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(8), said(9)], usage: {}, older: true })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toEqual(['evt_000008'])

    // A fresh newest stretch while that ask travels: its answer comes too late to lead anywhere.
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(9)], usage: {}, older: true })
    sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000008', events: [said(5), said(6), said(7)], older: true })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toEqual(['evt_000008', 'evt_000009'])

    // That ask fails on the Mac. Opening the copy again asks for it again.
    sockets[0]?.receive({ type: 'notice', kind: 'error', text: 'That request (load_older) failed: busy' })
    reopen(9)
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toEqual(['evt_000008', 'evt_000009', 'evt_000009'])

    // Reopened while the next ask waits for its pause, the fill goes on as it was.
    sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_000009', events: [said(6), said(7), said(8)], older: true })
    reopen(6, 7, 8, 9)
    vi.advanceTimersByTime(FILL_PAUSE_MS)
    expect(asked()).toEqual(['evt_000008', 'evt_000009', 'evt_000009', 'evt_000006'])
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toHaveLength(4)
    connection.dispose()
  })

  it('shares an open already in flight for the same chat, until its snapshot or a new socket', () => {
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const opens = (socket: FakeSocket | undefined) => socket?.sent.filter((payload) => payload.includes('"open_chat"')).length
    const open = openChatRequest('chat-1', undefined, false)

    sockets[0]?.open()
    expect(connection.send(open)).toBe(true)
    expect(connection.send(open)).toBe(true)
    expect(opens(sockets[0])).toBe(1)
    // A different ask for the same chat goes out.
    connection.send(openChatRequest('chat-1', { events: [{ id: 'evt_000001' }] as ThreadEvent[] }, true))
    expect(opens(sockets[0])).toBe(2)
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {} })
    connection.send(open)
    expect(opens(sockets[0])).toBe(3)

    connection.reconnect()
    sockets[1]?.open()
    connection.send(open)
    expect(opens(sockets[1])).toBe(1)
    connection.dispose()
  })

  it('holds every fill while an open waits for its thread, and asks again once that thread has landed', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const said = (index: number) => ({ id: `evt_00000${index}`, ts: index, type: 'user_message', text: 'said', mentions: [] })
    const asked = () => sockets[0]?.sent.map((payload) => JSON.parse(payload) as ClientMessage).filter((message) => message.type === 'load_older')

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said(7)], usage: {}, older: true })
    // An open sent while the fill's ask still waits for its pause takes that ask back.
    connection.send(openChatRequest('chat-2', undefined, false, undefined))
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toEqual([])
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-2', events: [said(9)], usage: {} })
    vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
    expect(asked()).toEqual([{ type: 'load_older', chatId: 'chat-1', before: 'evt_000007' }])
    connection.dispose()
  })

  it('stops holding fills for an open that got no answer, and sends that open again', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const said = { id: 'evt_000007', ts: 7, type: 'user_message', text: 'said', mentions: [] }
    const sent = (type: ClientMessage['type']) => sockets[0]?.sent.map((payload) => JSON.parse(payload) as ClientMessage).filter((message) => message.type === type)
    const open = openChatRequest('chat-2', undefined, false, undefined)

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [said], usage: {}, older: true })
    connection.send(open)
    vi.advanceTimersByTime(1_999)
    connection.send(open)
    expect(sent('load_older')).toEqual([])
    expect(sent('open_chat')).toHaveLength(1)

    vi.advanceTimersByTime(1 + FILL_FIRST_PAUSE_MS)
    expect(sent('load_older')).toEqual([{ type: 'load_older', chatId: 'chat-1', before: 'evt_000007' }])
    connection.send(open)
    expect(sent('open_chat')).toHaveLength(2)
    connection.dispose()
  })

  it('takes a position read back from disk for the next open, unless it already has one for the chat', () => {
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const copy = { events: [{ id: 'evt_000004', ts: 4, type: 'user_message', text: 'said', mentions: [] }] as ThreadEvent[], older: true as const }

    sockets[0]?.open()
    connection.restoreSync('chat-1', { epoch: 'run-1', rev: 4 })
    expect(openChatRequest('chat-1', copy, false, connection.syncOf('chat-1'))).toMatchObject({ after: 'evt_000004', from: 'evt_000004', sync: { epoch: 'run-1', rev: 4 } })
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], after: 'evt_000004', usage: {}, sync: { epoch: 'run-1', rev: 9 } })
    connection.restoreSync('chat-1', { epoch: 'run-1', rev: 4 })
    expect(connection.syncOf('chat-1')).toEqual({ epoch: 'run-1', rev: 9 })
    connection.dispose()
  })

  // The copy missed events before that broadcast, and the count check alone can match by chance.
  it('drops the position of a thread when a broadcast lands on a copy the new socket was not sent', () => {
    const { factory, sockets } = fakeSockets()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: () => undefined, onMessage: () => undefined })
    const sync = { epoch: 'run-1', rev: 3 }
    const said = { type: 'event', chatId: 'chat-1', event: { id: 'evt_000005', ts: 5, type: 'user_message', text: 'later', mentions: [] } } as const

    sockets[0]?.open()
    sockets[0]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {}, sync })
    sockets[0]?.receive(said)
    expect(connection.syncOf('chat-1')).toEqual(sync)
    connection.reconnect()
    sockets[1]?.open()
    expect(connection.syncOf('chat-1')).toEqual(sync)
    sockets[1]?.receive(said)
    expect(connection.syncOf('chat-1')).toBeUndefined()
    connection.dispose()
  })

  it('rebuilds each directory patch into a whole directory that keeps unchanged chats', () => {
    const { factory, sockets } = fakeSockets()
    const messages: ServerMessage[] = []
    const invalid = vi.fn()
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      auth: { getToken: () => 'token' },
      sockets: factory,
      onStatus: () => undefined,
      onMessage: (message) => messages.push(message),
      onInvalidMessage: invalid,
    })
    const chat = (id: string, title = id): Chat => ({
      id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
      memberIds: [], botIds: [], title, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
      settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
    })
    const patch = { type: 'directory_patch', listing: 'boot.2', projects: { changed: [] }, chats: { changed: [chat('b', 'Renamed')] }, workHandoffs: { changed: [] } }

    // A patch with no listing under it cannot be applied.
    sockets[0]?.receive(patch)
    expect(invalid).toHaveBeenCalledOnce()
    expect(new URL(sockets[0]!.url).searchParams.get('directory')).toBe('patch')
    expect(new URL(sockets[0]!.url).searchParams.get('token')).toBe('token')
    expect(new URL(sockets[0]!.url).searchParams.has('since')).toBe(false)
    sockets[0]?.open()
    sockets[0]?.receive({ type: 'directory', listing: 'boot.1', projects: [], chats: [chat('a'), chat('b')], workHandoffs: [] })
    sockets[0]?.receive(patch)
    const [first, second] = messages as DirectoryMessage[]
    expect(second).toEqual({ type: 'directory', listing: 'boot.2', projects: [], chats: [chat('a'), chat('b', 'Renamed')], workHandoffs: [] })
    expect(second?.chats[0]).toBe(first?.chats[0])
    expect(second?.projects).toBe(first?.projects)
    // A new socket names the listing the client holds, and the server patches from it.
    connection.reconnect()
    expect(new URL(sockets[1]!.url).searchParams.get('since')).toBe('boot.2')
    sockets[1]?.open()
    sockets[1]?.receive({ ...patch, listing: 'boot.3', chats: { changed: [chat('a', 'Again')] } })
    expect(messages.at(-1)).toEqual({ type: 'directory', listing: 'boot.3', projects: [], chats: [chat('a', 'Again'), chat('b', 'Renamed')], workHandoffs: [] })
    expect(invalid).toHaveBeenCalledOnce()
    // A patch it could not read leaves the copy behind: no later patch lands on it, and
    // the next socket asks for the whole listing instead of naming it.
    sockets[1]?.receive({ ...patch, listing: 'boot.4', chats: { changed: [{ id: 'b' }] } })
    // Only the sidebar is behind then: a chat copy read since keeps its position.
    sockets[1]?.receive({ type: 'snapshot', chatId: 'chat-1', events: [], usage: {}, sync: { epoch: 'run-1', rev: 1 } })
    sockets[1]?.receive({ ...patch, listing: 'boot.5', chats: { changed: [chat('a', 'Later')] } })
    expect(messages.filter((message) => message.type === 'directory')).toHaveLength(3)
    expect(invalid).toHaveBeenCalledTimes(3)
    expect(connection.syncOf('chat-1')).toEqual({ epoch: 'run-1', rev: 1 })
    connection.reconnect()
    expect(new URL(sockets[2]!.url).searchParams.has('since')).toBe(false)
    connection.dispose()
  })

  it('lets a silent socket go after forty-five seconds without waiting for its close event', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const closed = vi.fn()
    const statuses: string[] = []
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      sockets: factory,
      onStatus: (status) => statuses.push(status),
      onMessage: () => undefined,
      onClose: closed,
    })

    sockets[0]?.open()
    // A peer that is gone: closing it never reports back, until long after.
    const lateClose = sockets[0]!.close.bind(sockets[0])
    const close = vi.fn()
    sockets[0]!.close = close
    vi.advanceTimersByTime(44_999)
    sockets[0]?.receive({ type: 'heartbeat' })
    vi.advanceTimersByTime(44_999)
    expect(closed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(closed).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(connection.send({ type: 'open_chat', chatId: 'chat-1' })).toBe(false)
    vi.advanceTimersByTime(connectionBackoffMs(0))
    expect(sockets).toHaveLength(2)
    sockets[1]?.open()
    lateClose()
    vi.advanceTimersByTime(OFFLINE_AFTER_MS)
    expect(closed).toHaveBeenCalledOnce()
    expect(sockets).toHaveLength(2)
    expect(statuses).toEqual(['connecting', 'live', 'connecting', 'live'])
    connection.dispose()
  })

  it('abandons an attempt that has not opened after ten seconds and tries again, without a refresh', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const rejected = vi.fn()
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', auth: { getToken: () => 'token', onRejected: rejected }, sockets: factory, onStatus: () => undefined, onMessage: () => undefined })

    sockets[0]!.close = () => undefined
    vi.advanceTimersByTime(9_999)
    expect(sockets).toHaveLength(1)
    vi.advanceTimersByTime(1 + connectionBackoffMs(0))
    expect(sockets).toHaveLength(2)
    expect(rejected).not.toHaveBeenCalled()
    // A late open from the abandoned attempt changes nothing.
    sockets[0]?.open()
    expect(connection.send({ type: 'open_chat', chatId: 'chat-1' })).toBe(false)
    connection.dispose()
  })

  it('reads a server restart as connecting, never offline', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const statuses: string[] = []
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: (status) => statuses.push(status), onMessage: () => undefined })

    sockets[0]?.open()
    sockets[0]?.close()
    // Refused while the server starts: 0.5 s, 1 s and 2 s later.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      vi.advanceTimersByTime(connectionBackoffMs(attempt))
      sockets.at(-1)?.close()
    }
    vi.advanceTimersByTime(connectionBackoffMs(3))
    sockets.at(-1)?.open()
    vi.advanceTimersByTime(OFFLINE_AFTER_MS)
    expect(statuses).toEqual(['connecting', 'live', 'connecting', 'live'])
    connection.dispose()
  })

  it('shows a real outage as offline once and keeps retrying at most five seconds apart', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const statuses: string[] = []
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', sockets: factory, onStatus: (status) => statuses.push(status), onMessage: () => undefined })

    sockets[0]?.open()
    sockets[0]?.close()
    for (let attempt = 0; attempt < 4; attempt += 1) {
      vi.advanceTimersByTime(connectionBackoffMs(attempt))
      sockets.at(-1)?.close()
    }
    // 7.5 s down so far.
    vi.advanceTimersByTime(OFFLINE_AFTER_MS - 7_501)
    expect(statuses.at(-1)).toBe('connecting')
    vi.advanceTimersByTime(1)
    expect(statuses.at(-1)).toBe('offline')
    for (let attempt = 4; attempt < 12; attempt += 1) {
      vi.advanceTimersByTime(connectionBackoffMs(attempt))
      sockets.at(-1)?.close()
    }
    expect(connectionBackoffMs(12)).toBe(5_000)
    expect(statuses).toEqual(['connecting', 'live', 'connecting', 'offline'])
    vi.advanceTimersByTime(5_000)
    sockets.at(-1)?.open()
    expect(statuses).toEqual(['connecting', 'live', 'connecting', 'offline', 'live'])
    connection.dispose()
  })

  it('waits for a token that is still being refreshed, and drops one a newer attempt overtook', async () => {
    const { factory, sockets } = fakeSockets()
    const pending: ((token: string) => void)[] = []
    const connection = createWorkspaceConnection({
      url: 'wss://manor.test/ws',
      auth: { getToken: () => new Promise<string>((resolve) => { pending.push(resolve) }) },
      sockets: factory,
      onStatus: () => undefined,
      onMessage: () => undefined,
    })

    expect(sockets).toHaveLength(0)
    connection.reconnect()
    pending[1]?.('fresh')
    pending[0]?.('stale')
    await Promise.resolve()
    expect(sockets.map((socket) => new URL(socket.url).searchParams.get('token'))).toEqual(['fresh'])
    connection.reconnect()
    connection.dispose()
    pending[2]?.('after dispose')
    await Promise.resolve()
    expect(sockets).toHaveLength(1)
  })

  it('tries again when a token never arrives', () => {
    vi.useFakeTimers()
    const { factory, sockets } = fakeSockets()
    const asked = vi.fn(() => new Promise<string>(() => undefined))
    const connection = createWorkspaceConnection({ url: 'wss://manor.test/ws', auth: { getToken: asked }, sockets: factory, onStatus: () => undefined, onMessage: () => undefined })

    vi.advanceTimersByTime(10_000 + connectionBackoffMs(0))
    expect(asked).toHaveBeenCalledTimes(2)
    expect(sockets).toHaveLength(0)
    connection.dispose()
  })

  describe('resume', () => {
    function resumable() {
      const { factory, sockets } = fakeSockets()
      const statuses: string[] = []
      const messages: ServerMessage[] = []
      const onOpen = vi.fn()
      const onClose = vi.fn()
      const connection = createWorkspaceConnection({
        url: 'wss://manor.test/ws',
        sockets: factory,
        onStatus: (status) => statuses.push(status),
        onMessage: (message) => messages.push(message),
        onOpen,
        onClose,
      })
      sockets[0]?.open()
      const probeOf = (socket: FakeSocket | undefined) => {
        const sent = socket?.sent.map((payload) => JSON.parse(payload) as ClientMessage).find((message) => message.type === 'ping')
        return sent?.type === 'ping' ? sent.requestId : undefined
      }
      return { connection, sockets, statuses, messages, onOpen, onClose, probeOf }
    }

    it('keeps a socket that answers its probe first and drops the fresh one unseen', () => {
      const { connection, sockets, statuses, messages, onOpen, onClose, probeOf } = resumable()
      connection.resume()
      expect(sockets).toHaveLength(2)
      sockets[0]?.receive({ type: 'chat_created', chatId: 'chat-1' })
      sockets[0]?.receive({ type: 'ack', requestId: probeOf(sockets[0]) })

      expect(sockets[1]?.readyState).toBe(3)
      expect(sockets[0]?.readyState).toBe(1)
      expect(messages).toEqual([{ type: 'chat_created', chatId: 'chat-1' }])
      expect(statuses).toEqual(['connecting', 'live'])
      expect(onOpen).toHaveBeenCalledOnce()
      expect(onClose).not.toHaveBeenCalled()
      connection.dispose()
    })

    it('replaces a socket that stays silent with the fresh one as soon as it opens, without leaving live', () => {
      const { connection, sockets, statuses, onOpen, onClose } = resumable()
      connection.resume()
      sockets[1]?.open()

      expect(sockets[0]?.readyState).toBe(3)
      expect(onClose).toHaveBeenCalledOnce()
      expect(onOpen).toHaveBeenCalledTimes(2)
      expect(statuses).toEqual(['connecting', 'live'])
      expect(connection.send({ type: 'open_chat', chatId: 'chat-1' })).toBe(true)
      expect(sockets[1]?.sent).toEqual([JSON.stringify({ type: 'open_chat', chatId: 'chat-1' })])
      // A late answer on the replaced socket changes nothing.
      sockets[0]?.receive({ type: 'chat_created', chatId: 'late' })
      expect(onOpen).toHaveBeenCalledTimes(2)
      connection.dispose()
    })

    it('lets the fresh socket carry on when the old one closes mid-race, and retries only if it fails too', () => {
      vi.useFakeTimers()
      const { connection, sockets, statuses, onClose } = resumable()
      connection.resume()
      sockets[0]?.close()
      expect(onClose).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(connectionBackoffMs(0))
      expect(sockets).toHaveLength(2)
      expect(statuses).toEqual(['connecting', 'live'])

      sockets[1]?.close()
      expect(statuses).toEqual(['connecting', 'live', 'connecting'])
      vi.advanceTimersByTime(connectionBackoffMs(0))
      expect(sockets).toHaveLength(3)
      connection.dispose()
    })

    it('keeps an unanswered socket while the fresh one fails, and replaces it at the deadline', () => {
      vi.useFakeTimers()
      const { connection, sockets, statuses, onClose } = resumable()
      connection.resume()
      // A refused handshake: the old socket's probe may still be answered.
      sockets[1]?.close()
      expect(sockets[0]?.readyState).toBe(1)
      expect(statuses).toEqual(['connecting', 'live'])
      vi.advanceTimersByTime(10_000)
      expect(sockets[0]?.readyState).toBe(3)
      expect(onClose).toHaveBeenCalledOnce()
      expect(sockets).toHaveLength(3)
      expect(statuses).toEqual(['connecting', 'live', 'connecting'])
      connection.dispose()
    })

    it('applies the fresh socket\'s first patch to the listing it named, not what the old one heard since', () => {
      const { connection, sockets, messages } = resumable()
      const chat = (id: string, title = id): Chat => ({
        id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
        memberIds: [], botIds: [], title, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
        settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
      })
      sockets[0]?.receive({ type: 'directory', listing: 'boot.1', projects: [], chats: [chat('a')], workHandoffs: [] })
      connection.resume()
      expect(new URL(sockets[1]!.url).searchParams.get('since')).toBe('boot.1')
      sockets[0]?.receive({ type: 'directory', listing: 'boot.2', projects: [], chats: [chat('a'), chat('x')], workHandoffs: [] })
      sockets[1]?.open()
      sockets[1]?.receive({ type: 'directory_patch', listing: 'boot.3', projects: { changed: [] }, chats: { changed: [chat('a', 'Renamed')] }, workHandoffs: { changed: [] } })
      expect(messages.at(-1)).toEqual({ type: 'directory', listing: 'boot.3', projects: [], chats: [chat('a', 'Renamed')], workHandoffs: [] })
      connection.dispose()
    })

    it('opens at once when the connection is down instead of waiting out its backoff', () => {
      vi.useFakeTimers()
      const { connection, sockets } = resumable()
      sockets[0]?.close()
      connection.resume()
      expect(sockets).toHaveLength(2)
      expect(sockets[1]?.sent).toEqual([])
      connection.dispose()
    })
  })

  describe.each([40, 150, 400])('after the user\'s message, at a round trip of %i ms', (rtt) => {
    const listing = { type: 'directory', listing: 'a.1', projects: [], chats: [], workHandoffs: [] }
    const snapshot = (length: number) => ({ type: 'snapshot', chatId: 'chat-1', usage: {}, events: [{ id: 'evt_1', ts: 1, type: 'user_message', text: 'x'.repeat(length), mentions: [] }] })

    /** A server that answers pings after a round trip and beats, on sockets that open after three. */
    function linked() {
      vi.useFakeTimers()
      const { factory, sockets } = fakeSockets()
      const link = { dead: new Set<FakeSocket>(), serverUp: true, delay: 0 }
      const opened: number[] = []
      const connection = createWorkspaceConnection({
        url: 'wss://manor.test/ws',
        sockets: {
          ...factory,
          create: (url) => {
            const socket = factory.create(url) as FakeSocket
            const send = socket.send.bind(socket)
            socket.send = (payload) => {
              send(payload)
              const message = JSON.parse(payload) as ClientMessage
              if (message.type !== 'ping') return
              setTimeout(() => { if (!link.dead.has(socket)) socket.receive({ type: 'ack', requestId: message.requestId }) }, rtt + link.delay)
            }
            setTimeout(() => {
              if (socket.readyState !== 0) return
              if (!link.serverUp) return socket.close()
              socket.open()
              socket.receive(listing)
              setInterval(() => { if (!link.dead.has(socket)) socket.receive({ type: 'heartbeat' }) }, 20_000)
            }, 3 * rtt)
            return socket
          },
        },
        onStatus: () => undefined,
        onMessage: () => undefined,
        onOpen: () => opened.push(Date.now()),
      })
      vi.advanceTimersByTime(30_000)
      const say = (text = 'hello') => connection.send({ type: 'send_message', chatId: 'chat-1', text })
      const messages = () => sockets.flatMap((socket) => socket.sent).filter((payload) => payload.includes('"send_message"')).length
      return { connection, sockets, link, opened, say, messages }
    }

    it('replaces a socket that died silently, and never sends the message again', () => {
      const { connection, sockets, link, opened, say, messages } = linked()
      link.dead.add(sockets[0]!)
      const at = Date.now()
      expect(say()).toBe(true)
      vi.advanceTimersByTime(20_000)
      expect(opened).toHaveLength(2)
      // The few milliseconds are what sending the message itself may take.
      expect(opened[1]! - at - ANSWER_MS - 3 * rtt).toBeLessThan(20)
      expect(messages()).toBe(1)
      connection.dispose()
    })

    it('leaves a new chat to the silence limit, whose status tells its screen the request was lost', () => {
      const { connection, sockets, link } = linked()
      link.dead.add(sockets[0]!)
      connection.send(createChatMessage({ kind: 'dm', botId: 'ada' }, { text: 'hello', images: [] }))
      vi.advanceTimersByTime(20_000)
      expect(sockets).toHaveLength(1)
      connection.dispose()
    })

    it('leaves a clean close and a server restart to the retry', () => {
      const { connection, sockets, link, opened, say, messages } = linked()
      let at = Date.now()
      say()
      sockets[0]?.close()
      vi.advanceTimersByTime(10_000)
      expect(opened.slice(1)).toEqual([at + connectionBackoffMs(0) + 3 * rtt])
      expect(sockets).toHaveLength(2)

      at = Date.now()
      say()
      link.serverUp = false
      sockets[1]?.close()
      setTimeout(() => { link.serverUp = true }, 4_000)
      vi.advanceTimersByTime(10_000)
      expect(opened).toHaveLength(3)
      // Every attempt is a retry: no racer beside them.
      expect(sockets.slice(2).filter((socket) => socket.readyState === 1)).toHaveLength(1)
      expect(messages()).toBe(2)
      connection.dispose()
    })

    it('drops the check with its socket, so retries keep their own pace', () => {
      const attempts = (message: boolean) => {
        const { connection, sockets, link, say } = linked()
        link.serverUp = false
        if (message) say()
        sockets[0]?.close()
        const counts = Array.from({ length: 40 }, () => {
          vi.advanceTimersByTime(100)
          return sockets.length
        })
        connection.dispose()
        vi.useRealTimers()
        return counts
      }
      expect(attempts(true)).toEqual(attempts(false))
    })

    it('opens no second socket while a slow link answers', () => {
      const { connection, sockets, link, say } = linked()
      link.delay = ANSWER_MS - rtt - 100
      for (let index = 0; index < 10; index += 1) {
        say()
        vi.advanceTimersByTime(700)
      }
      vi.advanceTimersByTime(40_000)
      expect(sockets).toHaveLength(1)
      connection.dispose()
    })

    it('gives a large message the time a slow upload takes', () => {
      const { connection, sockets, link, say } = linked()
      // 300 KB at 100 kbit/s, with a short message right behind it.
      link.delay = 300_000 / 12.5
      say('x'.repeat(300_000))
      vi.advanceTimersByTime(1_000)
      say()
      vi.advanceTimersByTime(30_000)
      expect(sockets).toHaveLength(1)
      connection.dispose()
    })

    it('counts what the text weighs on the wire, not its characters', () => {
      const { connection, sockets, link, say } = linked()
      // 100,000 characters of three bytes each at 100 kbit/s.
      link.delay = 300_000 / 12.5
      say('\u4f60'.repeat(100_000))
      vi.advanceTimersByTime(30_000)
      // A text file travels as raw text too.
      connection.send({ type: 'send_message', chatId: 'chat-1', text: 'read this', files: [{ name: 'a.md', mime: 'text/markdown', content: '\u4f60'.repeat(100_000) }] })
      vi.advanceTimersByTime(30_000)
      expect(sockets).toHaveLength(1)
      connection.dispose()
    })

    it('forgets a large upload that is long done, whatever message carried it', () => {
      const { connection, sockets, link, say } = linked()
      connection.send(createChatMessage({ kind: 'dm', botId: 'ada' }, { text: 'x'.repeat(500_000), images: [] }))
      vi.advanceTimersByTime(120_000)
      link.dead.add(sockets[0]!)
      say()
      vi.advanceTimersByTime(ANSWER_MS + 20)
      expect(sockets).toHaveLength(2)
      connection.dispose()
    })

    it('stops waiting for a thread the server never sends', () => {
      const { connection, sockets, link, say } = linked()
      connection.send({ type: 'open_chat', chatId: 'chat-1' })
      // Just after a heartbeat, which would otherwise renew the wait.
      vi.advanceTimersByTime(131_500)
      link.dead.add(sockets[0]!)
      say()
      vi.advanceTimersByTime(ANSWER_MS + 20)
      expect(sockets).toHaveLength(2)
      connection.dispose()
    })

    it('keeps a slow socket that still answers the first ping once a fresh one is on its way', () => {
      const { connection, sockets, link, opened, say } = linked()
      link.delay = ANSWER_MS - rtt + rtt / 2
      say()
      vi.advanceTimersByTime(ANSWER_MS + 5)
      expect(sockets).toHaveLength(2)
      vi.advanceTimersByTime(20_000)
      expect(opened).toHaveLength(1)
      expect(sockets[0]?.readyState).toBe(1)
      expect(sockets[0]?.sent.filter((payload) => payload.includes('"ping"'))).toHaveLength(1)
      connection.dispose()
    })

    it('waits longer while a thread or an older stretch is on its way', () => {
      const { connection, sockets, link, say } = linked()
      connection.send({ type: 'open_chat', chatId: 'chat-1' })
      link.delay = SLOW_ANSWER_MS - rtt - 100
      say()
      vi.advanceTimersByTime(SLOW_ANSWER_MS - 100)
      sockets[0]?.receive({ ...snapshot(10), older: true })
      vi.advanceTimersByTime(FILL_FIRST_PAUSE_MS)
      expect(sockets[0]?.sent.at(-1)).toContain('load_older')
      link.delay = 20_000
      say()
      vi.advanceTimersByTime(21_000)
      expect(sockets).toHaveLength(1)

      // Once the stretch is in, silence counts from the short limit again.
      sockets[0]?.receive({ type: 'older_events', chatId: 'chat-1', before: 'evt_1', events: [] })
      link.dead.add(sockets[0]!)
      say()
      vi.advanceTimersByTime(ANSWER_MS + 20)
      expect(sockets).toHaveLength(2)
      connection.dispose()
    })

    it('knows a slow link by its last large answer, and covers a large frame nobody asked for', () => {
      const { connection, sockets, link, say } = linked()
      connection.send({ type: 'open_chat', chatId: 'chat-1' })
      vi.advanceTimersByTime(20_000 / 12.5)
      sockets[0]?.receive(snapshot(20_000))
      link.delay = 90_000 / 12.5
      say()
      vi.advanceTimersByTime(20_000)
      expect(sockets).toHaveLength(1)
      connection.dispose()
    })
  })
})

describe('withMediaOrigin', () => {
  it('points stored image links at the server behind the socket and leaves data URLs alone', () => {
    const snapshot = withMediaOrigin({
      type: 'snapshot',
      chatId: 'c',
      usage: {},
      events: [
        { id: 'evt_000001', ts: 1, type: 'user_message', text: '', mentions: [], images: [{ name: 'a.png', src: '/media/c/evt_000001/0/sig', width: 2, height: 1 }], documents: [{ id: 'd', name: 'brief.pdf', mime: 'application/pdf', size: 4, extraction: { status: 'complete' }, text: '', src: '/media/c/evt_000001/d0/sig' }] },
        { id: 'evt_000002', ts: 2, type: 'bot_message', botId: 'a', turnId: 't', text: '', images: [{ name: 'b.png', dataUrl: 'data:image/png;base64,AAAA' }] },
        { id: 'evt_000003', ts: 3, type: 'file_delivery', botId: 'a', turnId: 't', file: { id: 'f', name: 'q3.xlsx', mime: 'application/zip', size: 4, src: '/media/c/evt_000003/f0/sig' } },
      ],
    }, 'wss://manor.example.ts.net/ws?token=secret')
    if (snapshot.type !== 'snapshot') throw new Error('not a snapshot')
    const [linked, inline, delivered] = snapshot.events
    expect(delivered?.type === 'file_delivery' && delivered.file.src).toBe('https://manor.example.ts.net/media/c/evt_000003/f0/sig')
    expect(linked?.type === 'user_message' && linked.images?.[0]?.src).toBe('https://manor.example.ts.net/media/c/evt_000001/0/sig')
    expect(linked?.type === 'user_message' && linked.documents?.[0]?.src).toBe('https://manor.example.ts.net/media/c/evt_000001/d0/sig')
    expect(inline?.type === 'bot_message' && inline.images?.[0]?.dataUrl).toBe('data:image/png;base64,AAAA')
  })

  it('points a result\'s screenshots in the directory at the same server', () => {
    const report = { result: 'Done.', evidence: [{ id: 'evidence_1', name: 'card.png', src: '/media/w/evidence_1/e/sig' }] }
    // Only the fields the link rewrite reads; the rest of a directory passes through as is.
    const message = { type: 'directory', workHandoffs: [{ id: 'h', goalReport: report }] } as unknown as ServerMessage
    const directory = withMediaOrigin(message, 'ws://127.0.0.1:43180/ws')
    if (directory.type !== 'directory') throw new Error('not a directory')
    expect(directory.workHandoffs[0]?.goalReport?.evidence?.[0]?.src).toBe('http://127.0.0.1:43180/media/w/evidence_1/e/sig')
    const patch = withMediaOrigin({ type: 'directory_patch', workHandoffs: { changed: [{ id: 'h', goalReport: report }] } } as unknown as ServerMessage, 'ws://127.0.0.1:43180/ws')
    if (patch.type !== 'directory_patch') throw new Error('not a directory patch')
    expect(patch.workHandoffs.changed[0]?.goalReport?.evidence?.[0]?.src).toBe('http://127.0.0.1:43180/media/w/evidence_1/e/sig')
  })

  it('points an opened mail\'s attachment links at the same server', () => {
    const mail = { id: 'm', from: { name: '', address: 'a@b.example' }, to: [], cc: [], at: 1, text: '', truncated: false, mine: false, attachments: [{ name: 'a.pdf', kb: 3, src: '/mail/attachment/t/m/0/sig' }] }
    const answer = withMediaOrigin({
      type: 'mail_thread',
      requestId: 'r',
      threadId: 't',
      result: { status: 'ready', thread: { threadId: 't', subject: 's', messages: [mail], reply: { to: '', cc: '', subject: '' } } },
    }, 'ws://127.0.0.1:43180/ws')
    expect(answer.type === 'mail_thread' && answer.result.status === 'ready' && answer.result.thread.messages[0]?.attachments[0]?.src)
      .toBe('http://127.0.0.1:43180/mail/attachment/t/m/0/sig')
  })
})

describe('parseServerMessage', () => {
  // 09-28: an older phone refused one unknown `file_delivery` event and dropped the
  // whole snapshot, so the chat stayed on "Gesprek laden…".
  it('keeps a snapshot whose only fault is an event type this build does not know', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const known = { id: 'evt_000001', ts: 1, type: 'user_message', text: 'hi', mentions: [] }
    const future = { id: 'evt_000002', ts: 2, type: 'event_from_a_newer_server', botId: 'a' }
    const snapshot = { type: 'snapshot', chatId: 'c', usage: {}, events: [known, future] }
    const parsed = parseServerMessage(JSON.stringify(snapshot))
    expect(parsed?.type === 'snapshot' && parsed.events.map((event) => event.id)).toEqual(['evt_000001'])
    expect(parseServerMessage(JSON.stringify({ ...snapshot, chatId: 7 }))).toBeNull()
  })
})

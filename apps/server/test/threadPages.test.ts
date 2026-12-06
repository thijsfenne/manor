import { WebSocket } from 'ws'
import { describe, expect, it, vi } from 'vitest'
import type { ServerMessage, ThreadEvent } from '@manor/contracts'
import { ChatModule } from '../src/chatModule.js'
import type { DraftEvent } from '../src/store.js'
import { createChatMedia } from '../src/chatMedia.js'
import { MAX_SOCKET_BACKLOG_BYTES, sendSocketPayload, socketKind } from '../src/socketSend.js'
import { MAX_STRETCH_BYTES, NEWEST_BYTES, stretchStart, wireSize } from '../src/threadPages.js'

const id = (index: number) => `evt_${String(index + 1).padStart(6, '0')}`
const text = (chars: number, seed: number) => `${'thread '.repeat(Math.ceil(chars / 7))}`.slice(0, chars - 4) + String(seed % 10_000).padStart(4, '0')
const picture = (bytes: number) => `data:image/jpeg;base64,/9j/${'A'.repeat(bytes - 27)}`

/**
 * A busy project thread at the size of the one that stalled the phone: about 13,000
 * events, 36 MB stored with its pictures, 8 MB on the wire once they travel as links.
 * Each turn is the user's message (one in four with a picture), three tool calls, three
 * notes, the reply and its result.
 */
function bigThread(turns = 1_080): ThreadEvent[] {
  const events: ThreadEvent[] = []
  const push = (event: DraftEvent) => events.push({ ...event, id: id(events.length), ts: 1_000 + events.length } as ThreadEvent)
  for (let turn = 0; turn < turns; turn += 1) {
    const turnId = `turn-${turn}`
    push({ type: 'user_message', text: text(500, turn), mentions: [], dispatchState: 'completed',
      ...(turn % 26 < 7 ? { images: [{ name: `shot-${turn}.jpg`, dataUrl: picture(100_000) }] } : {}) })
    for (let call = 0; call < 3; call += 1) {
      push({ type: 'tool_use', agentId: 'smith', turnId, toolCallId: `${turnId}-${call}`, tool: 'Read', subject: `/tmp/${turn}-${call}.md`, detail: text(360, call) })
      push({ type: 'tool_result', agentId: 'smith', turnId, toolCallId: `${turnId}-${call}`, tool: 'Read', outcome: 'success', subject: text(120, call) })
    }
    for (let note = 0; note < 3; note += 1) push({ type: 'system_note', kind: 'info', text: text(650, note) })
    push({ type: 'agent_message', agentId: 'smith', turnId, messageId: `${turnId}-reply`, text: text(1_600, turn) })
    push({ type: 'turn_result', agentId: 'smith', turnId, driver: 'claude', usage: { inputTokens: 40_000, outputTokens: 1_200 }, contextTokens: 60_000 + turn,
      fileChanges: Array.from({ length: 8 }, (_, file) => ({ path: `apps/bench/${turn}/file-${file}.ts`, status: 'edited', added: 3, removed: 1, edits: [] })) })
  }
  return events
}

/** The chat module over a thread held in memory, with what goes out passed through the media links as on the socket. */
function serving(events: ThreadEvent[], activeTurn?: { turnId: string; agentId: string; startedAt: number }) {
  const store = {
    getChat: async () => undefined,
    loadEvents: async () => events,
    loadEventsBefore: async (_chatId: string, before: string, limit: number) => {
      const end = events.map((event) => event.id).lastIndexOf(before)
      if (end < 0) return undefined
      const start = Math.max(0, end - limit)
      return { events: events.slice(start, end), more: start > 0 }
    },
    loadThread: async () => ({ events, sync: { epoch: 'test', rev: 0 } }),
  } as unknown as ConstructorParameters<typeof ChatModule>[0]['store']
  const orchestrator = {
    overrides: async () => ({}),
    activeTurn: () => activeTurn,
  } as unknown as ConstructorParameters<typeof ChatModule>[0]['orchestrator']
  const media = createChatMedia({ loadEvents: async () => events, loadDocument: async () => undefined })
  const chat = new ChatModule({ store, orchestrator, agents: () => [], broadcast: () => {}, broadcastDirectory: async () => {}, noteThread: media.noteThread })
  return async (message: Parameters<ChatModule['handle']>[0]): Promise<{ message: ServerMessage; payload: string }> => {
    let answer: ServerMessage | undefined
    await chat.handle(message, (reply) => { answer = reply }, () => {})
    if (answer === undefined) throw new Error('no reply')
    const outgoing = media.forClient(answer)
    return { message: outgoing, payload: JSON.stringify(outgoing) }
  }
}

describe('a long thread taken newest first', () => {
  it('reaches back about its budget and to the start of that turn', () => {
    const events = bigThread(40)
    const start = stretchStart(events, events.length, 20_000)
    expect(events[start]?.type).toBe('user_message')
    const size = events.slice(start).reduce((total, event) => total + wireSize(event), 0)
    expect(size).toBeGreaterThanOrEqual(20_000)
    // Never more than one turn past the budget: a turn here is under 7 KB on the wire.
    expect(size).toBeLessThan(20_000 + 7_000)
    // The running turn comes whole, however far back it began.
    const from = events.findIndex((event) => 'turnId' in event && event.turnId === 'turn-3')
    expect(stretchStart(events, events.length, 20_000, from)).toBe(from - 1)
    expect(stretchStart(events, events.length, 1_000_000)).toBe(0)
    expect(stretchStart([], 0, 1_000)).toBe(0)
  })

  it('never lets one stretch pass its cap, and always holds at least one event', () => {
    const huge = (index: number, megabytes = 3): ThreadEvent => ({ id: id(index), ts: index, type: 'system_note', kind: 'info', text: 'x'.repeat(megabytes * 1024 * 1024) })
    const events = [huge(0), huge(1), huge(2)]
    expect(stretchStart(events, 3, NEWEST_BYTES)).toBe(2)
    expect(stretchStart(events, 3, NEWEST_BYTES, 0)).toBe(2)
    expect(stretchStart([huge(0, 5)], 1, NEWEST_BYTES)).toBe(0)
    expect(MAX_STRETCH_BYTES * 2).toBeLessThanOrEqual(MAX_SOCKET_BACKLOG_BYTES)
  })

  it('arrives in stretches far below the socket cap that add up to the whole thread in order', async () => {
    const events = bigThread()
    expect(events.length).toBeGreaterThan(12_900)
    const ask = serving(events)

    const whole = await ask({ type: 'open_chat', chatId: 'chat' })
    // What a client that takes the thread at once is sent: over the cap on its own.
    expect(Buffer.byteLength(whole.payload)).toBeGreaterThan(MAX_SOCKET_BACKLOG_BYTES)

    const sizes: number[] = []
    const first = await ask({ type: 'open_chat', chatId: 'chat', newestFirst: true })
    if (first.message.type !== 'snapshot') throw new Error('expected a snapshot')
    expect(first.message.older).toBe(true)
    sizes.push(Buffer.byteLength(first.payload))
    let held = first.message.events
    let older = first.message.older
    while (older === true) {
      const page = await ask({ type: 'load_older', chatId: 'chat', before: held[0]!.id })
      if (page.message.type !== 'older_events') throw new Error('expected older events')
      // Each stretch starts a turn, though it was read in windows rather than whole.
      expect(page.message.events[0]?.type).toBe('user_message')
      sizes.push(Buffer.byteLength(page.payload))
      held = [...page.message.events, ...held]
      older = page.message.older
    }
    expect(held.map((event) => event.id)).toEqual(events.map((event) => event.id))
    // The newest stretch is a small fraction of the thread, and no stretch comes near the cap.
    expect(sizes[0]).toBeLessThan(NEWEST_BYTES * 1.5)
    expect(Math.max(...sizes)).toBeLessThan(MAX_SOCKET_BACKLOG_BYTES / 2)
    expect(sizes.length).toBeLessThan(10)
  })

  it('keeps a slow socket open while live frames flow during the open, where the thread at once drops it', async () => {
    const events = bigThread()
    const ask = serving(events)
    // A socket that drains nothing until the client has its answer, then all of it.
    const socket = () => {
      const fake = { readyState: WebSocket.OPEN, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn() }
      fake.send.mockImplementation((payload: string) => { fake.bufferedAmount += Buffer.byteLength(payload) })
      return fake
    }
    const frame = JSON.stringify({ type: 'delta', chatId: 'dm', turnId: 't', messageId: 'm', text: 'a streamed word '.repeat(200) })
    const frames = 300

    const slow = socket()
    const whole = await ask({ type: 'open_chat', chatId: 'chat' })
    sendSocketPayload(slow, whole.payload, socketKind(whole.message))
    for (let sent = 0; sent < frames; sent += 1) sendSocketPayload(slow, frame)
    expect(slow.terminate).toHaveBeenCalled()

    const paged = socket()
    let answer = await ask({ type: 'open_chat', chatId: 'chat', newestFirst: true })
    for (;;) {
      sendSocketPayload(paged, answer.payload, socketKind(answer.message))
      for (let sent = 0; sent < frames; sent += 1) sendSocketPayload(paged, frame)
      expect(paged.terminate).not.toHaveBeenCalled()
      expect(paged.bufferedAmount).toBeLessThan(MAX_SOCKET_BACKLOG_BYTES)
      // The client asks for the next stretch only once this one has arrived.
      paged.bufferedAmount = 0
      const { message } = answer
      if ((message.type !== 'snapshot' && message.type !== 'older_events') || message.older !== true) break
      answer = await ask({ type: 'load_older', chatId: 'chat', before: message.events[0]!.id })
    }
  })

  it('brings the running turn whole, continues a held copy, and answers a stale copy with the newest stretch', async () => {
    const events = bigThread(200)
    const ask = serving(events, { turnId: 'turn-150', agentId: 'smith', startedAt: 1 })
    const first = await ask({ type: 'open_chat', chatId: 'chat', newestFirst: true })
    if (first.message.type !== 'snapshot') throw new Error('expected a snapshot')
    expect(first.message.events.some((event) => 'turnId' in event && event.turnId === 'turn-150')).toBe(true)
    expect(first.message.events[0]?.type).toBe('user_message')

    const last = events.length - 1
    const continued = await ask({ type: 'open_chat', chatId: 'chat', newestFirst: true, after: events[last - 2]!.id, count: last - 1 })
    expect(continued.message).toMatchObject({ type: 'snapshot', after: events[last - 2]!.id, events: [{ id: events[last - 1]!.id }, { id: events[last]!.id }] })
    expect(continued.message.type === 'snapshot' && continued.message.older).toBeUndefined()

    const stale = await ask({ type: 'load_older', chatId: 'chat', before: 'evt_999999' })
    expect(stale.message).toMatchObject({ type: 'snapshot', older: true })
    expect(stale.message.type === 'snapshot' && stale.message.after).toBeUndefined()
  })

  it('sends a short thread whole, as before', async () => {
    const events = bigThread(3)
    const ask = serving(events)
    const answer = await ask({ type: 'open_chat', chatId: 'chat', newestFirst: true })
    expect(answer.message).toMatchObject({ type: 'snapshot' })
    expect(answer.message.type === 'snapshot' && answer.message.older).toBeUndefined()
    expect(answer.message.type === 'snapshot' && answer.message.events.length).toBe(events.length)
  })
})

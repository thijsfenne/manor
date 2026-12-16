import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat, ClientMessage, EventSync, ServerMessage, ThreadEvent } from '@manor/contracts'
import { createWorkspaceStore } from './quietState'
import { createThreadDiskCache, type ThreadDiskBackend } from './threadDiskCache'
import { createThreadOpener } from './threadOpener'
import { selectChat } from './workspaceActions'
import { emptyWorkspace, reduce } from './workspaceState'

const SYNC: EventSync = { epoch: 'e1', rev: 5 }
const LAST_TS = 3_000

const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: LAST_TS, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
  ...extra,
})

const events = (chatId: string): ThreadEvent[] => [1_000, 2_000, LAST_TS].map((ts) => ({
  id: `${chatId}-${ts}`, ts, type: 'user_message', text: `Said at ${ts}`, mentions: [],
}))

const snapshot = (chatId: string): ServerMessage => ({ type: 'snapshot', chatId, events: events(chatId), usage: {}, overrides: {}, sync: SYNC })

const listing = (chats: Chat[], runningTurns: Record<string, string[]> = {}): ServerMessage => ({ type: 'directory', projects: [], chats, workHandoffs: [], runningTurns })

/** Lets the disk reads an open started run to their end. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

async function workspace(chats: Chat[], { onDisk = [] as string[], requireFresh = true, running = {} as Record<string, string[]> } = {}) {
  const stored = new Map<string, string>()
  const backend: ThreadDiskBackend = {
    keys: async () => [...stored.keys()],
    get: async (chatId) => stored.get(chatId) ?? null,
    put: async (chatId, payload) => void stored.set(chatId, payload),
    del: async (chatId) => void stored.delete(chatId),
  }
  for (const chatId of onDisk) {
    await createThreadDiskCache(backend, 8).write(chatId, { events: events(chatId), usage: {}, overrides: {} }, SYNC)
  }
  const cache = createThreadDiskCache(backend, 8)
  // The cache has read what the disk holds once any read answers.
  await cache.read('none')

  const store = createWorkspaceStore(reduce(emptyWorkspace, listing(chats, running)))
  const sent: ClientMessage[] = []
  const synced = new Map<string, EventSync>()
  const opener = createThreadOpener({
    cache,
    store,
    setWorkspace: store.update,
    connection: () => ({
      holds: () => false,
      syncOf: (chatId) => synced.get(chatId),
      restoreSync: (chatId, sync) => void (synced.has(chatId) || synced.set(chatId, sync)),
    }),
    send: (message) => {
      sent.push(message)
      return true
    },
    requireFresh,
  })
  const open = (chatId: string) => opener.open(chatId, (state) => selectChat(state, chatId))
  return { opener, open, store, sent, stored, synced }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('opening a chat', () => {
  it('draws the disk copy and asks the server only for what came after it', async () => {
    const { open, store, sent } = await workspace([chat('a')], { onDisk: ['a'] })
    open('a')
    await settled()

    expect(store.get().openChatId).toBe('a')
    expect(store.get().threads.a?.events).toHaveLength(3)
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'a', newestFirst: true, after: `a-${LAST_TS}`, count: 3, sync: SYNC }])
  })

  it('draws a copy its press read ahead in the same task as the click', async () => {
    const { opener, open, store, sent } = await workspace([chat('a')], { onDisk: ['a'] })
    opener.prefetch('a')
    await settled()
    expect(sent).toEqual([])
    expect(store.get().threads.a).toBeUndefined()

    open('a')
    expect(store.get().openChatId).toBe('a')
    expect(store.get().threads.a?.hasSnapshot).toBe(true)
    expect(sent).toHaveLength(1)
  })

  it('draws the copy for a click that came while its press was still reading', async () => {
    const { opener, open, store, sent } = await workspace([chat('a')], { onDisk: ['a'] })
    opener.prefetch('a')
    open('a')
    await settled()

    expect(store.get().openChatId).toBe('a')
    expect(sent.at(-1)).toMatchObject({ type: 'open_chat', chatId: 'a', after: `a-${LAST_TS}`, sync: SYNC })
  })

  it('waits for the server rather than show a copy the listing says is behind', async () => {
    const { open, store, sent } = await workspace([chat('a', { lastMessageAt: LAST_TS + 1 })], { onDisk: ['a'] })
    open('a')
    await settled()

    expect(store.get().threads.a).toBeUndefined()
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'a', newestFirst: true }])
  })

  it('shows a copy that is behind where freshness is not required, and lets the rest follow', async () => {
    const { open, store, sent } = await workspace([chat('a', { lastMessageAt: LAST_TS + 1 })], { onDisk: ['a'], requireFresh: false })
    open('a')
    await settled()

    expect(store.get().threads.a?.events).toHaveLength(3)
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'a', newestFirst: true, after: `a-${LAST_TS}`, count: 3, sync: SYNC }])
  })

  it('waits for the server while a turn runs, whose live part no copy holds', async () => {
    const { open, store, sent } = await workspace([chat('a')], { onDisk: ['a'], requireFresh: false, running: { a: ['turn-1'] } })
    open('a')
    await settled()

    expect(store.get().threads.a).toBeUndefined()
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'a', newestFirst: true }])
  })

  it('leaves the stage to the chat the user moved on to', async () => {
    const { open, store, sent } = await workspace([chat('a'), chat('b')], { onDisk: ['a'] })
    open('a')
    open('b')
    await settled()

    expect(store.get().threads.a).toBeUndefined()
    expect(store.get().pendingChatId).toBe('b')
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'b', newestFirst: true }])
  })

  it('never shows the copy of an archived chat or of one outside a limited device', async () => {
    const archived = await workspace([chat('a', { archivedAt: 5 })], { onDisk: ['a'] })
    archived.open('a')
    await settled()
    expect(archived.store.get().threads.a).toBeUndefined()

    const scoped = await workspace([chat('a'), chat('b')], { onDisk: ['a'] })
    scoped.store.update((state) => reduce(state, { type: 'device_scope', agentId: 'smith', chatId: 'b' }))
    scoped.open('a')
    await settled()
    expect(scoped.store.get().threads.a).toBeUndefined()
  })

  it('only selects when the open is already asked for', async () => {
    const { opener, store, sent } = await workspace([chat('a')])
    opener.open('a', (state) => selectChat(state, 'a'), false)
    await settled()

    expect(store.get().pendingChatId).toBe('a')
    expect(sent).toEqual([])
  })
})

describe('a press ahead of the click', () => {
  it('asks the server for a chat with no copy without handing it an empty stage', async () => {
    const { opener, store, sent } = await workspace([chat('a')])
    opener.prefetch('a')
    expect(sent).toEqual([{ type: 'open_chat', chatId: 'a', newestFirst: true }])

    store.update((state) => reduce(state, snapshot('a')))
    expect(store.get().threads.a?.hasSnapshot).toBe(true)
    expect(store.get().openChatId).toBeNull()
  })

  it('asks nothing for a thread that is already in memory', async () => {
    const { opener, store, sent } = await workspace([chat('a')], { onDisk: ['a'] })
    store.update((state) => reduce(selectChat(state, 'a'), snapshot('a')))
    opener.prefetch('a')
    await settled()

    expect(sent).toEqual([])
  })
})

describe('keeping the disk copies', () => {
  it('saves a thread once after a burst of messages, and prunes what a listing no longer names', async () => {
    const { opener, store, stored, synced } = await workspace([chat('a'), chat('b')])
    vi.useFakeTimers()
    synced.set('a', SYNC)
    store.update((state) => reduce(selectChat(state, 'a'), snapshot('a')))

    opener.heard(snapshot('a'))
    opener.heard({ type: 'event', chatId: 'a', event: { id: 'r1', ts: LAST_TS, type: 'turn_result', agentId: 'smith', turnId: 't1' } })
    expect(stored.has('a')).toBe(false)
    await vi.advanceTimersByTimeAsync(250)
    expect(stored.has('a')).toBe(true)

    opener.heard(listing([chat('b')]))
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.has('a')).toBe(false)
  })

  it('keeps no copy of a thread whose position the connection lost', async () => {
    const { opener, store, stored } = await workspace([chat('a')], { onDisk: ['a'] })
    store.update((state) => reduce(selectChat(state, 'a'), snapshot('a')))
    opener.save('a')
    await settled()

    expect(stored.has('a')).toBe(false)
  })

  it('writes nothing after it is disposed', async () => {
    const { opener, store, stored, synced } = await workspace([chat('a')])
    vi.useFakeTimers()
    synced.set('a', SYNC)
    store.update((state) => reduce(selectChat(state, 'a'), snapshot('a')))
    opener.heard(snapshot('a'))
    opener.dispose()
    await vi.advanceTimersByTimeAsync(250)

    expect(stored.has('a')).toBe(false)
  })
})

import { emptyWorkspace, reduce } from '@manor/client-runtime/state'
import { UNLINKED_SRC } from '@manor/client-runtime/unlinked-media'
import type { Chat, DirectoryMessage, ServerMessage, ThreadEvent } from '@manor/contracts'
import { describe, expect, it } from 'vitest'

import { createBootRecorder, createBootSnapshotStore, keepsOpenChat, MAX_SNAPSHOT_LENGTH, threadMessage, withoutEndedTurns, type SnapshotFile } from './bootSnapshot'

const ORIGIN = 'wss://mac.test/ws'

const chat = (id: string): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
})
const directory = (listing: string): DirectoryMessage => ({ type: 'directory', listing, projects: [], chats: [chat('a')], workHandoffs: [] })

function memoryFile(content: string | null = null, size?: number) {
  const file = {
    content,
    get exists() {
      return file.content !== null
    },
    get size() {
      return size ?? file.content?.length ?? 0
    },
    text: () => (file.content === null ? Promise.reject(new Error('missing')) : Promise.resolve(file.content)),
    write: (next: string) => {
      file.content = next
    },
    delete: () => {
      file.content = null
    },
  }
  return file satisfies SnapshotFile
}

function recorded(...messages: ServerMessage[]) {
  const recorder = createBootRecorder()
  for (const message of messages) recorder.record(message)
  return recorder
}

describe('boot snapshot', () => {
  it('keeps the newest listing, roster and profile, and nothing else', () => {
    const recorder = recorded(
      directory('boot.1'),
      { type: 'roster', agents: [] },
      { type: 'heartbeat' },
      { type: 'house_settings', settings: { disabledModels: [] } } as unknown as ServerMessage,
      directory('boot.2'),
    )
    expect(recorder.latest().map((message) => message.type === 'directory' ? message.listing : message.type)).toEqual(['roster', 'boot.2'])
  })

  it('reads back what it wrote for the same Mac, with the listing to name as since and the open chat\'s position', async () => {
    const file = memoryFile()
    const events: ThreadEvent[] = [{ id: 'e1', ts: 1, type: 'agent_message', turnId: 't1', agentId: 'a1', messageId: 'm1', text: 'Hi' }]
    const sync = { epoch: 'boot', rev: 3 }
    createBootSnapshotStore(file).write([
      ...recorded(directory('boot.7'), { type: 'roster', agents: [] }).latest(),
      threadMessage('chat-1', { events, usage: {}, overrides: {} }, sync),
    ], ORIGIN)

    const store = createBootSnapshotStore(file)
    await store.prefetch()
    const snapshot = store.take(ORIGIN)
    expect(snapshot?.directory?.listing).toBe('boot.7')
    expect(snapshot?.synced.get('chat-1')).toEqual(sync)
    expect(snapshot?.messages.map((message) => message.type)).toEqual(['directory', 'roster', 'snapshot'])
    expect(file.content).not.toContain('token')
  })

  it('brings back the agent a limited phone belongs to, so a shared DM knows its own bubbles before the Mac answers', async () => {
    const file = memoryFile()
    const scope: ServerMessage = { type: 'device_scope', agentId: 'a1', chatId: 'a' }
    createBootSnapshotStore(file).write(recorded(scope, directory('boot.1')).latest(), ORIGIN)
    const store = createBootSnapshotStore(file)
    await store.prefetch()
    expect(store.take(ORIGIN)?.messages[0]).toEqual(scope)
  })

  it('writes again only when something changed', () => {
    const file = memoryFile()
    const writes: string[] = []
    const store = createBootSnapshotStore({ ...file, get exists() { return file.exists }, write: (content) => writes.push(content) })
    const events: ThreadEvent[] = []
    const listing = directory('boot.1')
    store.write([listing, threadMessage('chat-1', { events, usage: {}, overrides: {} }, undefined)], ORIGIN)
    store.write([listing, threadMessage('chat-1', { events, usage: {}, overrides: {} }, undefined)], ORIGIN)
    expect(writes).toHaveLength(1)
    store.write([listing, threadMessage('chat-1', { events: [...events], usage: {}, overrides: {} }, undefined)], ORIGIN)
    expect(writes).toHaveLength(2)
  })

  it('drops a copy for another Mac, an unreadable one, and one outside the contract', async () => {
    const other = memoryFile()
    createBootSnapshotStore(other).write([directory('boot.1')], ORIGIN)
    const elsewhere = createBootSnapshotStore(other)
    await elsewhere.prefetch()
    expect(elsewhere.take('wss://other.test/ws')).toBeNull()
    expect(other.exists).toBe(false)

    const broken = memoryFile('{"format":1,')
    const unreadable = createBootSnapshotStore(broken)
    await unreadable.prefetch()
    expect(unreadable.take(ORIGIN)).toBeNull()
    expect(broken.exists).toBe(false)

    const stale = memoryFile(JSON.stringify({ format: 3, origin: ORIGIN, messages: [{ type: 'directory', listing: 'old' }] }))
    const outside = createBootSnapshotStore(stale)
    await outside.prefetch()
    expect(outside.take(ORIGIN)).toBeNull()
    expect(stale.exists).toBe(false)

    const huge = memoryFile('{}', MAX_SNAPSHOT_LENGTH * 3 + 1)
    let reads = 0
    const tooLong = createBootSnapshotStore({ ...huge, get exists() { return huge.exists }, get size() { return huge.size }, text: () => { reads += 1; return huge.text() } })
    await tooLong.prefetch()
    expect(tooLong.take(ORIGIN)).toBeNull()
    expect(reads).toBe(0)
    expect(huge.exists).toBe(false)
  })

  it('drops a copy of another format, even one whose messages still fit the contract', async () => {
    const file = memoryFile()
    createBootSnapshotStore(file).write([directory('boot.1')], ORIGIN)
    file.content = file.content!.replace('"format":3', '"format":2')
    const store = createBootSnapshotStore(file)
    await store.prefetch()
    expect(store.take(ORIGIN)).toBeNull()
    expect(file.exists).toBe(false)
  })

  it('drops a copy from before Cursor became Grok Build, so the Mac sends the moved chats whole', async () => {
    const before = (driver: string) => memoryFile(JSON.stringify({
      format: 3, origin: ORIGIN,
      messages: [directory('boot.1'), { type: 'snapshot', chatId: 'chat-1', events: [], usage: {}, overrides: { a1: { driver, model: 'grok-4.6' } } }],
    }))
    const taken = async (file: SnapshotFile) => {
      const store = createBootSnapshotStore(file)
      await store.prefetch()
      return store.take(ORIGIN)
    }
    const old = before('cursor')
    expect(await taken(old)).toBeNull()
    expect(old.exists).toBe(false)
    expect((await taken(before('grok')))?.messages).toHaveLength(2)
  })

  it('hands nothing over when the read had not finished by the time it was asked for', async () => {
    const file = memoryFile()
    createBootSnapshotStore(file).write([directory('boot.1')], ORIGIN)
    const store = createBootSnapshotStore(file)
    const reading = store.prefetch()
    expect(store.take(ORIGIN)).toBeNull()
    await reading
    expect(store.take(ORIGIN)).toBeNull()
  })

  it('keeps no signed link: the listing is sent whole again, and a chat with a picture keeps its messages', async () => {
    const file = memoryFile()
    const listing: DirectoryMessage = {
      ...directory('boot.1'),
      projects: [{ id: 'p', name: 'Manor', createdAt: 1, repoIconSrc: '/media/project-icon/sig/p' } as unknown as DirectoryMessage['projects'][number]],
    }
    const events = [{ id: 'e1', ts: 1, type: 'agent_message', turnId: 't1', agentId: 'a1', messageId: 'm1', text: 'Hi', images: [{ name: 'a.png', src: '/media/chat-1/e1/i0/sig' }] }] as unknown as ThreadEvent[]
    createBootSnapshotStore(file).write([listing, threadMessage('chat-1', { events, usage: {}, overrides: {} }, { epoch: 'boot', rev: 1 })], ORIGIN)
    expect(file.content).not.toContain('/media/')

    const store = createBootSnapshotStore(file)
    await store.prefetch()
    const snapshot = store.take(ORIGIN)
    expect(snapshot?.messages.map((message) => message.type)).toEqual(['directory', 'snapshot'])
    expect(snapshot?.directory).toBeUndefined()
    expect(snapshot?.messages[1]).toMatchObject({ chatId: 'chat-1', events: [{ id: 'e1', text: 'Hi', images: [{ name: 'a.png', src: UNLINKED_SRC }] }] })
    expect(snapshot?.synced.get('chat-1')).toEqual({ epoch: 'boot', rev: 1 })
  })

  it('leaves out a chat that would lose its links only while a turn runs in it', () => {
    const chat = (images?: { name: string; src: string }[]) => threadMessage('chat-1', {
      events: [{ id: 'e1', ts: 1, type: 'user_message', text: 'Hi', mentions: [], ...(images === undefined ? {} : { images }) }] as ThreadEvent[], usage: {}, overrides: {},
    }, { epoch: 'boot', rev: 1 })
    const pictured = chat([{ name: 'a.png', src: '/media/chat-1/e1/i0/sig' }])
    const running = { 'chat-1': { runningTurns: ['t1'] } }
    expect(keepsOpenChat(pictured, running)).toBe(false)
    expect(keepsOpenChat(pictured, {})).toBe(true)
    expect(keepsOpenChat(chat(), running)).toBe(true)
  })

  it('saves the listing without a turn that ended after the Mac sent it, so its chat draws at the next start', () => {
    const listing: DirectoryMessage = { ...directory('boot.1'), chats: [chat('chat-1'), chat('chat-2')], runningTurns: { 'chat-1': ['t1'], 'chat-2': ['t2'] } }
    const saved = withoutEndedTurns(listing, { 'chat-1': { runningTurns: [] }, 'chat-2': { runningTurns: ['t2'] } })
    expect(saved).toEqual({ ...listing, runningTurns: { 'chat-2': ['t2'] } })
    expect(reduce(emptyWorkspace, saved).activity['chat-1']?.runningTurns ?? []).toEqual([])
    expect(reduce(emptyWorkspace, listing).activity['chat-1']?.runningTurns).toEqual(['t1'])
    expect(withoutEndedTurns(saved, { 'chat-2': { runningTurns: ['t2'] } })).toBe(saved)
  })

  it('leaves out what is too long to read back quickly, the open chat first, and keeps the listing', async () => {
    const file = memoryFile()
    const events: ThreadEvent[] = [{ id: 'e1', ts: 1, type: 'agent_message', turnId: 't1', agentId: 'a1', messageId: 'm1', text: 'x'.repeat(MAX_SNAPSHOT_LENGTH) }]
    const chatTooLong = threadMessage('chat-1', { events, usage: {}, overrides: {} }, undefined)
    createBootSnapshotStore(file).write([{ type: 'roster', agents: [] }, directory('boot.1'), chatTooLong], ORIGIN)
    let store = createBootSnapshotStore(file)
    await store.prefetch()
    expect(store.take(ORIGIN)?.messages.map((message) => message.type)).toEqual(['roster', 'directory'])

    const roster = { type: 'roster', agents: [{ id: 'x'.repeat(MAX_SNAPSHOT_LENGTH) }] } as unknown as ServerMessage & { type: 'roster' }
    createBootSnapshotStore(file).write([roster, directory('boot.1'), chatTooLong], ORIGIN)
    store = createBootSnapshotStore(file)
    await store.prefetch()
    expect(store.take(ORIGIN)?.messages.map((message) => message.type)).toEqual(['directory'])
  })

  it('clears the copy when the Mac is forgotten, including one already read', async () => {
    const file = memoryFile()
    createBootSnapshotStore(file).write([directory('boot.1')], ORIGIN)
    const store = createBootSnapshotStore(file)
    await store.prefetch()
    store.clear()
    expect(file.exists).toBe(false)
    expect(store.take(ORIGIN)).toBeNull()
  })
})

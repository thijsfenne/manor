import { describe, expect, it } from 'vitest'
import type { EventSync, ThreadEvent } from '@manor/contracts'
import {
  MAX_DISK_ENTRY_BYTES,
  createThreadDiskCache,
  decodeCachedThread,
  encodeCachedThread,
  isDiskCacheFreshForChat,
  type CacheableThread,
  type ThreadDiskBackend,
} from './threadDiskCache'
import { UNLINKED_SRC, hasUnlinkedMedia } from './unlinkedMedia'

const SYNC: EventSync = { epoch: 'e1', rev: 5 }

function threadOf(count: number, textLength = 40): CacheableThread {
  const events: ThreadEvent[] = Array.from({ length: count }, (_, index) => ({
    id: `evt-${index}`,
    ts: 1_700_000_000_000 + index * 1000,
    type: 'user_message',
    text: `Message ${index} ${'x'.repeat(textLength)}`,
    mentions: [],
  }))
  return { events, usage: {}, overrides: {} }
}

const LINK = 'http://127.0.0.1:43199/media/abc/secret'

/** A user's picture and document, a picture a tool read, one the agent sent and a delivered file, each with its signed link. */
const withMedia: CacheableThread = {
  events: [
    { id: 'evt-0', ts: 1, type: 'user_message', text: 'Before', mentions: [] },
    { id: 'evt-1', ts: 2, type: 'user_message', text: 'Look at this', mentions: [], images: [{ name: 'photo.png', src: LINK, width: 640, height: 480 }], documents: [{ id: 'd1', name: 'plan.pdf', mime: 'application/pdf', size: 4, extraction: { status: 'complete' }, text: 'The plan', src: LINK }] },
    { id: 'evt-2', ts: 3, type: 'tool_use', agentId: 'a1', turnId: 't1', tool: 'Read', targets: ['/tmp/shot.png'], images: [{ target: '/tmp/shot.png', src: LINK }] },
    { id: 'evt-3', ts: 4, type: 'agent_message', agentId: 'a1', turnId: 't1', text: 'Done', images: [{ name: 'after.png', src: LINK }] },
    { id: 'evt-4', ts: 5, type: 'file_delivery', agentId: 'a1', turnId: 't1', file: { id: 'f1', name: 'report.pdf', mime: 'application/pdf', size: 9, src: LINK } },
  ],
  usage: {},
  overrides: {},
}

const withToken: CacheableThread = {
  ...threadOf(1),
  events: threadOf(1).events.map((event) => Object.assign(event, { token: 'secret' })),
}

function memoryBackend() {
  const stored = new Map<string, string>()
  let puts = 0
  const backend: ThreadDiskBackend = {
    keys: async () => [...stored.keys()],
    get: async (chatId) => stored.get(chatId) ?? null,
    put: async (chatId, payload) => {
      puts += 1
      stored.set(chatId, payload)
    },
    del: async (chatId) => void stored.delete(chatId),
  }
  return { backend, stored, puts: () => puts }
}

describe('a thread as its disk copy', () => {
  it('keeps a thread with pictures and files, and none of their links', () => {
    const encoded = encodeCachedThread('chat-1', withMedia, SYNC)!
    expect(encoded).not.toContain('/media/')
    expect(encoded).not.toContain('secret')

    const { events } = decodeCachedThread(encoded, 'chat-1')!.snapshot
    expect(events.map((event) => event.id)).toEqual(withMedia.events.map((event) => event.id))
    expect(events.map(hasUnlinkedMedia)).toEqual([false, true, true, true, true])
    // A picture's own size stays, so its place does not change when the link comes.
    expect(events[1]).toMatchObject({ images: [{ name: 'photo.png', src: UNLINKED_SRC, width: 640, height: 480 }] })
  })

  it('refuses a thread that carries a token, and one without a rewrite position', () => {
    expect(encodeCachedThread('chat-1', withToken, SYNC)).toBeNull()
    expect(encodeCachedThread('chat-1', threadOf(3), undefined)).toBeNull()
  })

  it('keeps the newest stretch of a long thread within the cap and says older events exist', () => {
    const encoded = encodeCachedThread('chat-long', threadOf(400, 400), SYNC)!
    expect(encoded.length).toBeLessThanOrEqual(MAX_DISK_ENTRY_BYTES)
    const decoded = decodeCachedThread(encoded, 'chat-long')!
    expect(decoded.snapshot.older).toBe(true)
    expect(decoded.snapshot.events.at(-1)?.id).toBe('evt-399')
    expect(decoded.sync).toEqual(SYNC)
  })

  it('reads nothing from text that is not a snapshot of the chat asked for', () => {
    const encoded = encodeCachedThread('chat-a', threadOf(4), SYNC)!
    expect(decodeCachedThread(encoded, 'chat-b')).toBeNull()
    expect(decodeCachedThread('{not-json', 'chat-a')).toBeNull()
    expect(decodeCachedThread(JSON.stringify({ type: 'snapshot', chatId: 'chat-a', events: 'bad' }), 'chat-a')).toBeNull()
  })

  it('counts as fresh only while it ends where the listing does', () => {
    const thread = threadOf(3)
    const decoded = decodeCachedThread(encodeCachedThread('chat-fresh', thread, SYNC)!, 'chat-fresh')!
    const lastTs = thread.events.at(-1)!.ts
    expect(isDiskCacheFreshForChat(decoded, { lastMessageAt: lastTs })).toBe(true)
    expect(isDiskCacheFreshForChat(decoded, { lastMessageAt: lastTs + 5_000 })).toBe(false)
    expect(isDiskCacheFreshForChat(decoded, undefined)).toBe(false)
  })
})

describe('the disk cache', () => {
  it('finds the copies an earlier session left', async () => {
    const { backend } = memoryBackend()
    await createThreadDiskCache(backend, 4).write('chat-a', threadOf(3), SYNC)

    const next = createThreadDiskCache(backend, 4)
    expect((await next.read('chat-a'))?.snapshot.events).toHaveLength(3)
    expect(next.has('chat-a')).toBe(true)
    expect(await next.read('chat-never')).toBeNull()
  })

  it('drops the copy touched longest ago past the cap, and a read counts as a touch', async () => {
    const { backend, stored } = memoryBackend()
    const cache = createThreadDiskCache(backend, 3)
    for (const chatId of ['a', 'b', 'c']) await cache.write(chatId, threadOf(2), SYNC)
    await cache.read('a')
    await cache.write('d', threadOf(2), SYNC)

    expect([...stored.keys()].sort()).toEqual(['a', 'c', 'd'])
    expect(cache.has('b')).toBe(false)
  })

  it('prunes every chat that is no longer allowed', async () => {
    const { backend, stored } = memoryBackend()
    const cache = createThreadDiskCache(backend, 8)
    for (const chatId of ['a', 'b', 'c']) await cache.write(chatId, threadOf(2), SYNC)
    await cache.prune(new Set(['b']))

    expect([...stored.keys()]).toEqual(['b'])
    expect(await cache.read('a')).toBeNull()
  })

  it('drops a copy it cannot read back', async () => {
    const { backend, stored } = memoryBackend()
    stored.set('chat-a', '{not-json')
    const cache = createThreadDiskCache(backend, 8)

    expect(await cache.read('chat-a')).toBeNull()
    expect(stored.has('chat-a')).toBe(false)
    expect(cache.has('chat-a')).toBe(false)
  })

  it('leaves no older copy behind when the thread can no longer be stored', async () => {
    const { backend, stored } = memoryBackend()
    const cache = createThreadDiskCache(backend, 8)
    await cache.write('chat-a', threadOf(2), SYNC)
    await cache.write('chat-a', withToken, SYNC)

    expect(stored.has('chat-a')).toBe(false)
    expect(cache.has('chat-a')).toBe(false)
  })

  it('writes an unchanged thread once', async () => {
    const { backend, puts } = memoryBackend()
    const cache = createThreadDiskCache(backend, 8)
    const thread = threadOf(2)
    await cache.write('chat-a', thread, SYNC)
    await cache.write('chat-a', thread, SYNC)
    await cache.write('chat-a', thread, { ...SYNC, rev: 6 })

    expect(puts()).toBe(2)
  })

  it('holds nothing when the platform has no disk to offer', async () => {
    const cache = createThreadDiskCache(Promise.resolve(null), 8)
    await cache.write('chat-a', threadOf(2), SYNC)

    expect(cache.has('chat-a')).toBe(false)
    expect(await cache.read('chat-a')).toBeNull()
  })
})

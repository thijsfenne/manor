import { ServerMessageSchema, type EventSync, type ServerMessage, type ThreadEvent } from '@manor/contracts'
import type { ThreadState } from './threadState'
import { UNLINKED_SRC } from './unlinkedMedia'

type SnapshotMessage = Extract<ServerMessage, { type: 'snapshot' }>

/** The most one chat's copy may weigh on disk, counted in characters of its JSON. */
export const MAX_DISK_ENTRY_BYTES = 64 * 1024
/** What the snapshot's own fields (usage, overrides, position) get beside its events. */
const ENVELOPE_BYTES = 4 * 1024
/** A cut moves on to a user message only while this many events still follow it. */
const MIN_ALIGNED_EVENTS = 6
/** The link the server signed for a picture or file. The copy says `UNLINKED_SRC` in its place. */
const LINK_KEY = 'src'
/** Nothing in a thread should carry one of these. One that does is not stored at all. */
const REFUSED_KEYS = new Set(['repoIconSrc', 'token', 'stopToken'])

/** The part of a thread a disk copy is made from. */
export type CacheableThread = Pick<ThreadState, 'events' | 'usage' | 'overrides' | 'older'>

/** A disk copy as read back: the snapshot to draw, and the position the server continues it from. */
export interface CachedThreadSnapshot {
  snapshot: SnapshotMessage
  sync: EventSync
}

/**
 * Where a platform keeps the copies of one server's chats: IndexedDB in the browser,
 * files on the phone. It stores text by chat id and knows nothing of what the text holds.
 */
export interface ThreadDiskBackend {
  /** The chats that have a copy, the one written longest ago first where the store keeps that order. */
  keys(): Promise<string[]>
  get(chatId: string): Promise<string | null>
  put(chatId: string, payload: string): Promise<void>
  /** Removes a copy. One that is already gone is no error. */
  del(chatId: string): Promise<void>
}

/**
 * A bounded store of each chat's newest stretch, so a chat that left memory or an app
 * that restarted draws at once and the server only sends what came after.
 */
export interface ThreadDiskCache {
  /** Whether a copy is believed to be on disk. Answered from memory, which holds ids only. */
  has(chatId: string): boolean
  /** One chat's copy, validated, or null when it is missing or unreadable. */
  read(chatId: string): Promise<CachedThreadSnapshot | null>
  /** Stores the thread's newest stretch, or drops the chat's copy when it cannot be stored safely. */
  write(chatId: string, thread: CacheableThread, sync: EventSync | undefined): Promise<void>
  /** Drops every copy whose chat is not in `allowed`. */
  prune(allowed: ReadonlySet<string>): Promise<void>
}

/** Where the newest stretch that fits `maxBytes` starts, moved on to a user message when one is near. */
function newestStart(events: readonly ThreadEvent[], maxBytes: number): number {
  let total = 0
  let start = events.length
  while (start > 0) {
    // Two more for the separator each event gets inside the array.
    const size = JSON.stringify(events[start - 1]).length + 2
    // The newest event always goes in; one too large on its own fails the whole copy later.
    if (total + size > maxBytes && start < events.length) break
    total += size
    start -= 1
  }
  if (start === 0) return 0
  const aligned = events.findIndex((event, index) => index >= start && event.type === 'user_message')
  return aligned > start && events.length - aligned >= MIN_ALIGNED_EVENTS ? aligned : start
}

/**
 * A thread's newest stretch as the text of a snapshot, or null when it cannot be stored:
 * it has no rewrite position to continue from, it carries a token, or its newest event
 * alone is over the cap. Signed links are left out: `UNLINKED_SRC` holds their place.
 */
export function encodeCachedThread(chatId: string, thread: CacheableThread, sync: EventSync | undefined): string | null {
  if (sync === undefined || thread.events.length === 0) return null
  const start = newestStart(thread.events, MAX_DISK_ENTRY_BYTES - ENVELOPE_BYTES)
  const snapshot: SnapshotMessage = {
    type: 'snapshot',
    chatId,
    events: thread.events.slice(start),
    usage: thread.usage,
    overrides: thread.overrides,
    ...(thread.older === true || start > 0 ? { older: true } : {}),
    sync,
  }
  let refused = false
  const text = JSON.stringify(snapshot, (key, value: unknown) => {
    if (key === LINK_KEY && typeof value === 'string') return UNLINKED_SRC
    if (REFUSED_KEYS.has(key) && value !== undefined && value !== null) refused = true
    return value
  })
  return refused || text.length > MAX_DISK_ENTRY_BYTES ? null : text
}

/** Reads a stored copy back through the wire contract. Null unless it is `chatId`'s and names its position. */
export function decodeCachedThread(payload: string, chatId: string): CachedThreadSnapshot | null {
  if (payload.length > MAX_DISK_ENTRY_BYTES) return null
  let stored: unknown
  try {
    stored = JSON.parse(payload)
  } catch {
    return null
  }
  const parsed = ServerMessageSchema.safeParse(stored)
  if (!parsed.success || parsed.data.type !== 'snapshot') return null
  const { data } = parsed
  return data.chatId === chatId && data.sync !== undefined ? { snapshot: data, sync: data.sync } : null
}

/**
 * Whether a copy still ends where the listing says its chat does. Only then can it be
 * shown at once without passing old content off as current.
 */
export function isDiskCacheFreshForChat(cached: CachedThreadSnapshot, chat: { lastMessageAt: number } | undefined): boolean {
  const last = cached.snapshot.events.at(-1)
  return chat !== undefined && last !== undefined && last.ts >= chat.lastMessageAt
}

/**
 * The disk copies of one server's chats, at most `maxChats` of them. Memory holds the
 * ids of the chats that have a copy and no payload, so the cache costs no RAM at rest.
 * A backend that cannot be opened makes a cache that holds nothing.
 */
export function createThreadDiskCache(backend: ThreadDiskBackend | Promise<ThreadDiskBackend | null>, maxChats: number): ThreadDiskCache {
  // The chats with a copy, the one touched longest ago first.
  const known = new Set<string>()
  // What each chat's last write held, so an unchanged thread is not encoded and written again.
  const written = new Map<string, string>()

  const ready = Promise.resolve(backend)
    .then(async (disk) => {
      if (disk === null) return null
      for (const chatId of await disk.keys()) known.add(chatId)
      return disk
    })
    .catch(() => null)

  const touch = (chatId: string) => {
    known.delete(chatId)
    known.add(chatId)
  }
  const drop = async (disk: ThreadDiskBackend, chatId: string) => {
    known.delete(chatId)
    written.delete(chatId)
    await disk.del(chatId).catch(() => undefined)
  }

  return {
    has: (chatId) => known.has(chatId),

    async read(chatId) {
      const disk = await ready
      if (disk === null || !known.has(chatId)) return null
      const payload = await disk.get(chatId).catch(() => null)
      const cached = payload === null ? null : decodeCachedThread(payload, chatId)
      if (cached === null) await drop(disk, chatId)
      else touch(chatId)
      return cached
    },

    async write(chatId, thread, sync) {
      const disk = await ready
      if (disk === null) return
      const stamp = `${sync?.epoch}:${sync?.rev}:${thread.events.at(-1)?.id}:${thread.events.length}`
      if (written.get(chatId) === stamp) return
      const payload = encodeCachedThread(chatId, thread, sync)
      if (payload === null) {
        // A thread that cannot be stored leaves no older copy behind to stand in for it.
        if (known.has(chatId)) await drop(disk, chatId)
        return
      }
      try {
        await disk.put(chatId, payload)
      } catch {
        // A failed write only costs the next open its head start.
        return
      }
      written.set(chatId, stamp)
      touch(chatId)
      for (const oldest of [...known].slice(0, Math.max(0, known.size - maxChats))) await drop(disk, oldest)
    },

    async prune(allowed) {
      const disk = await ready
      if (disk === null) return
      for (const chatId of [...known]) if (!allowed.has(chatId)) await drop(disk, chatId)
    },
  }
}

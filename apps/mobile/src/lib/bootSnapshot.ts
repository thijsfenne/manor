import { encodeCachedThread } from '@manor/client-runtime/thread-disk-cache'
import { ServerMessageSchema, type DirectoryMessage, type EventSync, type ServerMessage } from '@manor/contracts'

/**
 * What a cold start draws before its socket has brought anything: the last listing,
 * household and profile the Mac sent, the agent this phone is limited to, and the chat
 * that was open when the app left, kept in the app's cache folder. Without that limit a
 * shared DM would draw each person's bubbles in the other's colour until the Mac answers. The socket names the listing as `since`, so the Mac
 * answers with a patch instead of the listing whole, and asks for the chat from its
 * rewrite position, so only what it missed travels.
 *
 * Only these message types are kept. None carries a token or a credential, and the
 * device credential stays in the keychain. The links the Mac signs for pictures and
 * icons are left out too: a listing that lost one is kept without its name, so the Mac
 * sends it whole with fresh links. A chat that holds one is kept as its disk copy is,
 * its newest stretch with a stand-in for each link, because the Mac sends everything from
 * the first of those on again. A copy for another Mac is not read, and each message is
 * checked against the contract as a socket frame is.
 */
const RECORDED_TYPES = ['device_scope', 'directory', 'roster', 'profile'] as const
type RecordedType = (typeof RECORDED_TYPES)[number]
type RecordedMessage = Extract<ServerMessage, { type: RecordedType }>
type ThreadMessage = Extract<ServerMessage, { type: 'snapshot' }>
export type BootMessage = RecordedMessage | ThreadMessage

const FORMAT = 3

/** Every link the Mac signs rides in one of these fields, and each is optional in the contract. */
const LINK_KEYS = new Set(['src', 'repoIconSrc'])

/**
 * The most a copy may hold, so reading it back stays a short pause at launch: a listing
 * of over a thousand chats with their handoffs reads back well inside the start's wait.
 * A longer copy leaves out the open chat first, then all but the listing.
 */
export const MAX_SNAPSHOT_LENGTH = 8_000_000
const SHORTER: ((message: BootMessage) => boolean)[] = [
  () => true,
  (message) => message.type !== 'snapshot',
  (message) => message.type === 'directory',
]

export interface BootSnapshot {
  /** The listing to name as `since`; absent when the copy lost its links. */
  directory?: DirectoryMessage
  /** Each restored chat's rewrite position, for its first `open_chat`. */
  synced: Map<string, EventSync>
  messages: BootMessage[]
}

interface Stored {
  format: number
  origin: string
  messages: unknown[]
}

const isRecorded = (message: ServerMessage): message is RecordedMessage =>
  (RECORDED_TYPES as readonly string[]).includes(message.type)
const isKept = (message: ServerMessage): message is BootMessage => message.type === 'snapshot' || isRecorded(message)

/** Keeps the newest of each recorded message, in the order the socket delivered them. */
export function createBootRecorder() {
  const latest = new Map<RecordedType, RecordedMessage>()
  return {
    record(message: ServerMessage) {
      if (!isRecorded(message)) return
      latest.delete(message.type)
      latest.set(message.type, message)
    },
    latest: (): BootMessage[] => [...latest.values()],
  }
}

type Activity = Readonly<Record<string, { readonly runningTurns: readonly string[] }>>

/**
 * The listing without the turns that ended since. The Mac sends one as a turn starts and
 * none as it ends, and a start that believes the turn still runs draws no copy of its chat.
 */
export function withoutEndedTurns(message: BootMessage, activity: Activity): BootMessage {
  if (message.type !== 'directory' || message.runningTurns === undefined) return message
  const live = Object.entries(message.runningTurns).flatMap(([chatId, turnIds]) => {
    const kept = turnIds.filter((id) => activity[chatId]?.runningTurns.includes(id))
    return kept.length === 0 ? [] : [[chatId, kept] as const]
  })
  const runningTurns = Object.fromEntries(live)
  // The same object while nothing ended, so an unchanged copy is not written again.
  return JSON.stringify(runningTurns) === JSON.stringify(message.runningTurns) ? message : { ...message, runningTurns }
}

/** Whether the open chat is kept: one that would lose its links is not while a turn runs in it, as it gets no disk copy then. */
export const keepsOpenChat = (message: ThreadMessage, activity: Activity): boolean =>
  (activity[message.chatId]?.runningTurns.length ?? 0) === 0 || !withoutLinks(message).linked

/** A chat as the store holds it, written as the snapshot it would take to rebuild it; one still filling says `older`. */
export function threadMessage(chatId: string, thread: Pick<ThreadMessage, 'events' | 'usage' | 'overrides' | 'older'>, sync: EventSync | undefined): ThreadMessage {
  return {
    type: 'snapshot', chatId, events: thread.events, usage: thread.usage, overrides: thread.overrides,
    ...(thread.older === undefined ? {} : { older: thread.older }),
    ...(sync === undefined ? {} : { sync }),
  }
}

/** The same copy as before: a chat counts as unchanged while its events and position are. */
const sameMessage = (a: BootMessage, b: BootMessage | undefined) =>
  a === b || (a.type === 'snapshot' && b?.type === 'snapshot' && a.chatId === b.chatId && a.events === b.events && a.sync === b.sync)

/** The message as JSON without the links the Mac signed, and whether it held one. */
function withoutLinks(message: BootMessage) {
  let linked = false
  const text = JSON.stringify(message, (key, value: unknown) => {
    if (!LINK_KEYS.has(key) || typeof value !== 'string') return value
    linked = true
    return undefined
  })
  return { text, linked }
}

export function encodeBootSnapshot(messages: readonly BootMessage[], origin: string): string {
  const texts: string[] = []
  for (const message of messages) {
    const { text, linked } = withoutLinks(message)
    if (!linked) texts.push(text)
    else if (message.type === 'directory') texts.push(withoutLinks({ ...message, listing: undefined }).text)
    else if (message.type !== 'snapshot') texts.push(text)
    else {
      const stretch = encodeCachedThread(message.chatId, { ...message, overrides: message.overrides ?? {} }, message.sync)
      if (stretch !== null) texts.push(stretch)
    }
  }
  return `{"format":${FORMAT},"origin":${JSON.stringify(origin)},"messages":[${texts.join(',')}]}`
}

/** Null for a copy that cannot be trusted: another format, another Mac, or a message outside the contract. */
export function decodeBootSnapshot(stored: unknown, origin: string): BootSnapshot | null {
  if (typeof stored !== 'object' || stored === null) return null
  const { format, origin: storedOrigin, messages } = stored as Partial<Stored>
  if (format !== FORMAT || storedOrigin !== origin || !Array.isArray(messages)) return null
  const kept: BootMessage[] = []
  for (const raw of messages) {
    const parsed = ServerMessageSchema.safeParse(raw)
    if (!parsed.success || !isKept(parsed.data)) return null
    kept.push(parsed.data)
  }
  const synced = new Map(kept.flatMap((message) => message.type === 'snapshot' && message.sync !== undefined ? [[message.chatId, message.sync] as const] : []))
  const directory = kept.find((message): message is DirectoryMessage => message.type === 'directory' && message.listing !== undefined)
  return { ...(directory === undefined ? {} : { directory }), synced, messages: kept }
}

/** The file the snapshot lives in; `expo-file-system`'s `File` fits it. */
export interface SnapshotFile {
  readonly exists: boolean
  /** In bytes. */
  readonly size: number
  text(): Promise<string>
  write(content: string): void
  delete(): void
}

/**
 * `prefetch` reads and parses the file at launch, beside the keychain read that comes
 * before any socket. `take` hands the copy over only if that read has finished by
 * then, so a start waits on its cache no longer than its caller allows.
 */
export function createBootSnapshotStore(file: SnapshotFile) {
  let parsed: unknown = null
  let taken = false
  let written: readonly BootMessage[] = []
  const drop = () => {
    try {
      if (file.exists) file.delete()
    } catch { /* Already gone. */ }
  }
  return {
    async prefetch(): Promise<void> {
      try {
        if (!file.exists) return
        // A character takes at most three bytes, so a larger file is too long to read.
        if (file.size > MAX_SNAPSHOT_LENGTH * 3) throw new Error('Snapshot too long')
        const text = await file.text()
        if (taken) return
        if (text.length > MAX_SNAPSHOT_LENGTH) throw new Error('Snapshot too long')
        parsed = JSON.parse(text)
      } catch {
        drop()
      }
    },
    take(origin: string): BootSnapshot | null {
      const stored = parsed
      parsed = null
      taken = true
      if (stored === null) return null
      const snapshot = decodeBootSnapshot(stored, origin)
      if (snapshot === null) drop()
      return snapshot
    },
    /** Writes only a copy that changed since the last write. */
    write(messages: readonly BootMessage[], origin: string) {
      if (messages.length === written.length && messages.every((message, index) => sameMessage(message, written[index]))) return
      try {
        let text: string | undefined
        for (const keep of SHORTER) {
          text = encodeBootSnapshot(messages.filter(keep), origin)
          if (text.length <= MAX_SNAPSHOT_LENGTH) break
        }
        if (text === undefined || text.length > MAX_SNAPSHOT_LENGTH) drop()
        else file.write(text)
        written = messages
      } catch { /* A cache that cannot be written only makes the next start slower. */ }
    },
    /** The Mac is forgotten: its copy goes, including one already read and not yet handed over. */
    clear() {
      parsed = null
      taken = true
      written = []
      drop()
    },
  }
}

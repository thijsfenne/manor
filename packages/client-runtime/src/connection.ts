import { observeOutboundDraftEdits } from './outboundDraftEdits'
import { applyListedModels, setHostAuto, setOffModels } from './runtimeChoices'
import { hasUnlinkedMedia } from './unlinkedMedia'
import {
  ServerMessageSchema,
  ThreadEventSchema,
  WIRE_VERSION,
  applyDirectoryPatch,
  type ClientMessage,
  type DirectoryMessage,
  type EventSync,
  type ServerMessage,
  type ThreadEvent,
  type WorkHandoff,
} from '@manor/contracts'

/**
 * `outdated` is a server newer than this client can read, `host_outdated` one that is older.
 * Both are not live: nothing is sent or shown until one side is updated.
 */
export type ConnectionStatus = 'connecting' | 'live' | 'offline' | 'outdated' | 'host_outdated'

/** The short word beside a header while the connection is not live. */
export const connectionLabel = (status: Exclude<ConnectionStatus, 'live'>): string =>
  status === 'connecting' ? 'Connecting…'
    : status === 'outdated' ? 'Reload to update'
      : status === 'host_outdated' ? 'Update Manor on your Mac'
        : 'Offline'

export interface ConnectionAuth {
  /** Read before every attempt. */
  getToken: () => string | null | Promise<string | null>
  onRejected?: () => void
}

export interface SocketFrame {
  data: unknown
}

export interface SocketAdapter {
  readonly readyState: number
  onopen: (() => void) | null
  onmessage: ((frame: SocketFrame) => void) | null
  onclose: (() => void) | null
  send(payload: string): void
  close(): void
}

export interface SocketFactory {
  readonly openState: number
  create(url: string): SocketAdapter
}

export interface WorkspaceConnection {
  send(message: ClientMessage): boolean
  /**
   * Whether this socket was sent the chat whole and every frame since. The server
   * broadcasts every chat's events to every client, so such a copy is current and a
   * reopen asks only for what follows it (`openChatRequest`).
   */
  holds(chatId: string): boolean
  /**
   * The rewrite position of the last snapshot this connection was sent for the chat.
   * It outlives a reconnect: with it a copy that missed frames can still ask for what
   * follows, because the server then also names what was rewritten meanwhile.
   */
  syncOf(chatId: string): EventSync | undefined
  /**
   * Takes the rewrite position of a copy read back from disk, so the chat's next open
   * asks only for what follows that copy. A position this connection already has stays.
   */
  restoreSync(chatId: string, sync: EventSync): void
  /** Drops socket-side tracking and any pending history fill for an evicted chat. */
  forget(chatId: string): void
  /**
   * Limits background `load_older` fills to these chats, pausing fills for anything
   * else until it becomes active again. Null allows fills for every chat.
   */
  setActiveFills(chatIds: ReadonlySet<string> | null): void
  reconnect(): void
  /**
   * The app is back in front, and its socket may have died unannounced while it was
   * away. A fresh socket races a probe of the current one: the first to answer carries
   * on and the other goes, so a slow but healthy socket is kept and a dead one is
   * replaced as soon as a new one opens. The status stays live during the race; a probe
   * still unanswered when no fresh socket opened in time reconnects. The connection does
   * this itself when a message the user sent stays unanswered.
   */
  resume(): void
  dispose(): void
}

export interface WorkspaceConnectionOptions {
  url: string
  auth?: ConnectionAuth
  sockets: SocketFactory
  onStatus(status: ConnectionStatus): void
  onMessage(message: ServerMessage): void
  onOpen?(): void
  onClose?(): void
  onInvalidMessage?(raw: string): void
  /**
   * What this client already drew from its own copy, such as the phone's cache at a
   * cold start. The first socket names the listing as `since`, so the server answers
   * with a patch against it, and a thread with its rewrite position asks only for what
   * follows it, as after a reconnect.
   */
  restored?: { directory?: DirectoryMessage; synced?: ReadonlyMap<string, EventSync> }
}

const FIRST_RETRY_MS = 500
/** Low enough that a Mac server back from a restart is found within seconds. */
const MAX_RETRY_MS = 5_000
const SILENCE_MS = 45_000
/** An attempt that has not opened by now is abandoned rather than left to the OS's connect timeout. */
const OPEN_TIMEOUT_MS = 10_000
/**
 * How long a lost connection reads as connecting before it reads as offline. A server
 * restart or a phone back from the background reconnects well inside it; an outage
 * outlasts it and still shows.
 */
export const OFFLINE_AFTER_MS = 10_000

/**
 * How long a thread taken newest first waits before it asks for its first earlier stretch,
 * and before each one after. Reading a stretch holds a phone's JavaScript thread for a
 * few hundred milliseconds, so the newest messages are drawn first and frames keep
 * coming between stretches.
 */
export const FILL_FIRST_PAUSE_MS = 500
export const FILL_PAUSE_MS = 100
/**
 * How long after the last open an unanswered one still counts as in flight. After it
 * the same open is sent again rather than shared, in case its answer was lost, and
 * fills stop waiting for it.
 */
const OPEN_SHARED_MS = 2_000

/** Marks a probe this module sends, so its ack stays inside it. */
const PROBE_PREFIX = 'resume-probe-'

/**
 * How long a socket may stay silent after the user's message before a fresh one races it.
 * A ping goes right behind the message, so a healthy socket answers within a round trip.
 */
export const ANSWER_MS = 2_500
/** The same while a chat's newest stretch is on its way, and the most a slow link gets. */
export const SLOW_ANSWER_MS = 10_000
/**
 * A frame arrives whole or not at all, so a slow link is silent while a large one comes in.
 * The wait covers a frame of `LARGE_FRAME` characters at the pace the last answer of at
 * least `PACED_FRAME` came in; a smaller one says more about the round trip.
 */
const LARGE_FRAME = 100_000
const PACED_FRAME = 16_000
/** The slowest upload still taken for healthy, 80 kbit/s. The ping waits behind what was sent before it. */
const UPLOAD_BYTES_PER_MS = 10
/** How long an ask without an answer counts as one on its way. A refused one never gets any. */
const OWED_MS = 120_000
/** The listing's key among the answers a socket owes; the others are chat ids. */
const LISTING = 'listing'

export const connectionBackoffMs = (attempt: number): number =>
  Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt)

/**
 * Asks the server for each directory after the first as a patch, and names the listing
 * this client already holds, so a reconnect is patched from it too. Web and the phone
 * both open their socket here, so they opt in together; a build from before this
 * keeps getting whole listings.
 */
function socketUrl(url: string, token: string | null, since: string | undefined): string {
  const target = new URL(url)
  if (token !== null && token !== '') target.searchParams.set('token', token)
  target.searchParams.set('wire', String(WIRE_VERSION))
  target.searchParams.set('directory', 'patch')
  if (since !== undefined) target.searchParams.set('since', since)
  return target.toString()
}

function isDirectoryFrame(raw: string): boolean {
  try {
    const type: unknown = (JSON.parse(raw) as { type?: unknown }).type
    return type === 'directory' || type === 'directory_patch'
  } catch {
    return false
  }
}

/**
 * A phone build lags the server, so a snapshot can carry an event type it does not
 * know yet. Refusing the whole snapshot left a chat stuck on loading with no error
 * (08-27 produce side, 09-28 phone). A snapshot or an older stretch that fails only on
 * some events keeps every event that parses and drops the rest; anything else still
 * fails whole.
 */
export function parseServerMessage(raw: string): ServerMessage | null {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  // Hot streaming frames: exact contract check without walking the full Zod union.
  if (isRecord(json)) {
    if (json.type === 'heartbeat') return { type: 'heartbeat' }
    if (
      json.type === 'delta' &&
      typeof json.chatId === 'string' &&
      typeof json.turnId === 'string' &&
      typeof json.botId === 'string' &&
      typeof json.messageId === 'string' &&
      typeof json.text === 'string'
    ) {
      return {
        type: 'delta',
        chatId: json.chatId,
        turnId: json.turnId,
        botId: json.botId,
        messageId: json.messageId,
        text: json.text,
      }
    }
  }
  const parsed = ServerMessageSchema.safeParse(json)
  if (parsed.success) {
    // Here, because web and phone both read every frame through this one function.
    if (parsed.data.type === 'host_capabilities') setHostAuto(parsed.data.auto !== false)
    if (parsed.data.type === 'house_settings') setOffModels(parsed.data.settings.disabledModels)
    if (parsed.data.type === 'antigravity_models') applyListedModels('antigravity', parsed.data.models)
    if (parsed.data.type === 'grok_models') applyListedModels('grok', parsed.data.models)
    return parsed.data
  }
  if (!isRecord(json) || (json.type !== 'snapshot' && json.type !== 'older_events') || !Array.isArray(json.events)) return null
  const readable = (event: unknown) => ThreadEventSchema.safeParse(event).success
  const events = json.events.filter(readable)
  const replaced = Array.isArray(json.replaced) ? json.replaced.filter(readable) : undefined
  const dropped = json.events.length - events.length + (Array.isArray(json.replaced) ? json.replaced.length - (replaced?.length ?? 0) : 0)
  if (dropped === 0) return null
  console.warn(`[manor] dropped ${dropped} unreadable events from a snapshot`)
  const retry = ServerMessageSchema.safeParse({ ...json, events, ...(replaced === undefined ? {} : { replaced }) })
  return retry.success ? retry.data : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The server links stored images by path on its own origin. The phone is not on that
 * origin, so the link is made absolute against the socket's server before any surface
 * sees it.
 */
export function withMediaOrigin(message: ServerMessage, socketUrl: string): ServerMessage {
  const handoffs = message.type === 'directory' ? message.workHandoffs : message.type === 'directory_patch' ? message.workHandoffs.changed : []
  const linked = handoffs.some((handoff) => handoff.goalReport?.evidence !== undefined)
  const mailThread = message.type === 'mail_thread' && message.result.status === 'ready'
  if (message.type !== 'snapshot' && message.type !== 'older_events' && message.type !== 'event' && !linked && !mailThread) return message
  const origin = new URL(socketUrl)
  origin.protocol = origin.protocol === 'wss:' ? 'https:' : origin.protocol === 'ws:' ? 'http:' : origin.protocol
  const absolute = <T extends { src?: string }>(media: T): T =>
    media.src?.startsWith('/') === true ? { ...media, src: new URL(media.src, origin).toString() } : media
  // A mail's attachments are linked when its thread is opened.
  if (message.type === 'mail_thread' && message.result.status === 'ready') {
    const { thread } = message.result
    const messages = thread.messages.map((mail) => ({ ...mail, attachments: mail.attachments.map(absolute) }))
    return { ...message, result: { ...message.result, thread: { ...thread, messages } } }
  }
  // A result's screenshots ride on its handoff in the directory, not on an event.
  const linkHandoff = (handoff: WorkHandoff): WorkHandoff => handoff.goalReport?.evidence === undefined ? handoff : {
    ...handoff, goalReport: { ...handoff.goalReport, evidence: handoff.goalReport.evidence.map(absolute) },
  }
  if (message.type === 'directory') return { ...message, workHandoffs: message.workHandoffs.map(linkHandoff) }
  if (message.type === 'directory_patch') {
    return { ...message, workHandoffs: { ...message.workHandoffs, changed: message.workHandoffs.changed.map(linkHandoff) } }
  }
  if (message.type !== 'snapshot' && message.type !== 'older_events' && message.type !== 'event') return message
  const resolve = (event: ThreadEvent): ThreadEvent => {
    if (event.type === 'file_delivery') return { ...event, file: absolute(event.file) }
    if (event.type !== 'user_message' && event.type !== 'bot_message') return event
    const images = event.images?.some((image) => image.src !== undefined) === true ? event.images.map(absolute) : event.images
    const documents = event.type === 'user_message' && event.documents?.some((document) => document.src !== undefined) === true
      ? event.documents.map(absolute)
      : undefined
    if (images === event.images && documents === undefined) return event
    return { ...event, ...(images === undefined ? {} : { images }), ...(documents === undefined ? {} : { documents }) }
  }
  return message.type === 'event'
    ? { ...message, event: resolve(message.event) }
    : { ...message, events: message.events.map(resolve) }
}

/**
 * Opens a chat, newest first: a long thread comes as its newest stretch and fills in
 * behind it. A thread the socket already holds asks only for the events after its
 * last. So does a copy from before a reconnect, when it knows its rewrite position
 * (`sync`); without one such a copy cannot be trusted and the thread is asked for anew.
 * A copy still missing the thread's start names its first event (`from`).
 *
 * A stored copy holds its pictures and files without their links. It counts only up to
 * the first of those, so the server sends that event and all after it again, with links.
 */
export function openChatRequest(chatId: string, thread: { events: readonly ThreadEvent[]; older?: true } | undefined, held: boolean, sync?: EventSync): ClientMessage {
  const unlinked = thread?.events.findIndex(hasUnlinkedMedia) ?? -1
  const count = unlinked === -1 ? thread?.events.length ?? 0 : unlinked
  const after = held || sync !== undefined ? thread?.events[count - 1]?.id : undefined
  if (after === undefined || thread === undefined) return { type: 'open_chat', chatId, newestFirst: true }
  const from = thread.older === true ? thread.events[0]?.id : undefined
  return {
    type: 'open_chat', chatId, newestFirst: true, after, count,
    ...(from === undefined ? {} : { from }),
    ...(sync === undefined ? {} : { sync }),
  }
}

/**
 * Owns one resilient Manor WebSocket connection. UI adapters receive validated
 * messages and status changes while retry, auth, silence detection and stale socket
 * races stay private to this Module.
 */
export function createWorkspaceConnection(options: WorkspaceConnectionOptions): WorkspaceConnection {
  let disposed = false
  let attempt = 0
  // Bumped by every attempt, so a token that arrives after a newer attempt or a
  // dispose opens nothing.
  let generation = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let offlineTimer: ReturnType<typeof setTimeout> | undefined
  let shown: ConnectionStatus | undefined
  let activeSocket: SocketAdapter | null = null
  // A resume's fresh socket while it races the probe of the active one. `base` is the
  // listing the racer named as `since`, which its first patch applies to. `failed` means
  // the racer is gone and only the probe still counts until the deadline.
  let race: {
    probe: string
    socket: SocketAdapter | null
    base: DirectoryMessage | undefined
    failed: boolean
    timer: ReturnType<typeof setTimeout>
  } | null = null
  let probes = 0
  // The ping behind the user's last message, until this socket answers it. `uploadUntil`
  // is when the slowest healthy link has sent everything so far, `until` the same for what
  // went before the ping and `uploading` how long that was at the time.
  let unanswered: { probe: string; until: number; uploading: number } | null = null
  let answerTimer: ReturnType<typeof setTimeout> | undefined
  let uploadUntil = 0
  let heardAt = 0
  // Milliseconds per character of the last sizable answer. Kept across sockets.
  let pace = 0
  // Large answers this socket still owes, which arrive as one frame each: silence means
  // nothing until `wait` after the ask or the last frame before it.
  const owed = new Map<string, { asked: number; wait: number }>()
  const olderKey = (chatId: string) => `older ${chatId}`
  const held = new Set<string>()
  // A thread taken newest first fills itself on the socket that sent its newest stretch:
  // the answer to each ask that says `older` asks for the stretch before it. `continuedFrom`
  // is the first event a partial copy named when this socket was asked to continue it
  // (`open_chat.from`), and `askedOlder` the stretch each chat's fill asked for last. Only
  // the answer to that ask leads on, so a stretch heard twice, or one a newer fill made
  // stale, asks for nothing. A newest snapshot starts a new fill; a continuation starts one
  // from its copy's first event unless an ask still waits for its pause, which also
  // recovers a fill whose ask got no answer. A new ask replaces one still waiting.
  const continuedFrom = new Map<string, string>()
  const askedOlder = new Map<string, string>()
  const waitingOlder = new Map<string, { timer: ReturnType<typeof setTimeout>; before: string; first: boolean }>()
  const pausedOlder = new Map<string, { before: string; first: boolean }>()
  let activeFills: ReadonlySet<string> | null = null
  // The open each chat has in flight on this socket. The same open again (a list asks as
  // it navigates, the screen again as it takes focus) shares the first one's answer
  // rather than having the thread sent and drawn twice.
  const opening = new Map<string, string>()
  let openingExpiry: ReturnType<typeof setTimeout> | undefined
  // A fill holds off for a chat nobody looks at, and for any open still waiting for its
  // answer: a stretch of megabytes must not compete with the thread about to be drawn.
  const fillHeld = (chatId: string) => (activeFills !== null && !activeFills.has(chatId)) || opening.size > 0
  /** Takes back an ask still waiting for its pause. It is asked again once fills resume. */
  const pauseWaiting = (chatId: string) => {
    const waiting = waitingOlder.get(chatId)
    if (waiting === undefined) return
    clearTimeout(waiting.timer)
    waitingOlder.delete(chatId)
    askedOlder.delete(chatId)
    pausedOlder.set(chatId, { before: waiting.before, first: waiting.first })
  }
  const askOlder = (socket: SocketAdapter, chatId: string, before: string, first: boolean) => {
    if (fillHeld(chatId)) {
      pausedOlder.set(chatId, { before, first })
      return
    }
    pausedOlder.delete(chatId)
    if (askedOlder.get(chatId) === before) return
    askedOlder.set(chatId, before)
    clearTimeout(waitingOlder.get(chatId)?.timer)
    const message: ClientMessage = { type: 'load_older', chatId, before }
    const timer = setTimeout(() => {
      waitingOlder.delete(chatId)
      if (fillHeld(chatId)) {
        askedOlder.delete(chatId)
        pausedOlder.set(chatId, { before, first })
        return
      }
      if (disposed || activeSocket !== socket || socket.readyState !== options.sockets.openState) return
      // Up to megabytes, so only the silence limit judges it.
      owed.set(olderKey(chatId), { asked: Date.now(), wait: SILENCE_MS })
      socket.send(JSON.stringify(message))
    }, first ? FILL_FIRST_PAUSE_MS : FILL_PAUSE_MS)
    waitingOlder.set(chatId, { timer, before, first })
  }
  const resumePausedOlder = (socket: SocketAdapter | null) => {
    if (disposed || socket === null || socket.readyState !== options.sockets.openState) return
    for (const [chatId, paused] of [...pausedOlder]) {
      if (fillHeld(chatId)) continue
      pausedOlder.delete(chatId)
      askOlder(socket, chatId, paused.before, paused.first)
    }
  }
  // Not cleared with the socket: a position is what makes a copy from before a reconnect usable.
  const synced = new Map<string, EventSync>(options.restored?.synced)
  // The last whole listing delivered, kept across sockets for the same reason. The server
  // patches against it, and the listing a patch rebuilds goes on as an ordinary
  // `directory`.
  let directory = options.restored?.directory
  const wholeDirectory = (message: ServerMessage): ServerMessage => {
    if (message.type === 'directory_patch' && directory !== undefined) {
      directory = applyDirectoryPatch(directory, message)
      return directory
    }
    if (message.type === 'directory') directory = message
    return message
  }

  const show = (status: ConnectionStatus) => {
    if (status === shown) return
    shown = status
    options.onStatus(status)
  }
  // A server that speaks another version of the contract. It stays that way across
  // reconnects, until a socket brings a server this client can read.
  const mismatched = () => shown === 'outdated' || shown === 'host_outdated'
  // Not live: connecting for a grace period, then offline until a socket opens. Once
  // offline, a retry does not flip back to connecting, so an outage reads steadily.
  const notLive = () => {
    if (shown === 'offline' || mismatched() || offlineTimer !== undefined) return
    show('connecting')
    offlineTimer = setTimeout(() => {
      offlineTimer = undefined
      show('offline')
    }, OFFLINE_AFTER_MS)
  }
  const retryLater = () => {
    clearTimeout(retryTimer)
    retryTimer = setTimeout(open, connectionBackoffMs(attempt))
    attempt += 1
  }

  const ping = (socket: SocketAdapter) => {
    const probe = `${PROBE_PREFIX}${++probes}`
    socket.send(JSON.stringify({ type: 'ping', requestId: probe } satisfies ClientMessage))
    return probe
  }
  const answered = (key: string, size: number) => {
    const due = owed.get(key)
    if (due !== undefined && size >= PACED_FRAME) pace = (Date.now() - Math.max(due.asked, heardAt)) / size
    owed.delete(key)
  }
  /** Starts the wait for the user's message to be answered over, if one is out. */
  const awaitAnswer = () => {
    clearTimeout(answerTimer)
    if (unanswered === null) return
    const now = Date.now()
    // A refused ask is never answered, and must not stretch the wait for as long as the socket lives.
    for (const [key, { asked }] of owed) if (now - asked > OWED_MS) owed.delete(key)
    const arriving = [...owed.values()].map(({ asked, wait }) => Math.max(asked, heardAt) + wait - now)
    const quiet = Math.min(SLOW_ANSWER_MS, Math.max(ANSWER_MS, pace * LARGE_FRAME))
    answerTimer = setTimeout(raceUnanswered, Math.max(quiet, ...arriving) + unanswered.uploading)
  }
  const forgetAnswers = () => {
    clearTimeout(answerTimer)
    unanswered = null
    owed.clear()
    uploadUntil = 0
  }
  /** Opens a socket beside this one: the first to answer, `probe` or the open, is kept. */
  const startRace = (probe: string) => {
    // Unanswered by the deadline, with no racer open: the socket is presumed dead.
    race = { probe, socket: null, base: undefined, failed: false, timer: setTimeout(() => connection.reconnect(), OPEN_TIMEOUT_MS) }
    open(true)
  }
  // The ping that went unanswered stays the one to answer, so a slow socket is kept by it.
  const raceUnanswered = () => {
    if (disposed || race !== null || unanswered === null || activeSocket?.readyState !== options.sockets.openState) return
    startRace(unanswered.probe)
  }

  const dropRace = () => {
    if (race === null) return
    clearTimeout(race.timer)
    const racer = race.socket
    race = null
    // A token still on its way for the racer opens nothing.
    generation += 1
    racer?.close()
  }
  // The racer did not open. The active socket, if any, stays until the deadline, since
  // its probe may still be answered; a refusal is heard again by the next attempt.
  const failRace = (refused: boolean) => {
    if (race === null) return
    if (activeSocket !== null) {
      race.socket = null
      race.failed = true
      return
    }
    dropRace()
    retryLater()
    notLive()
    if (refused) options.auth?.onRejected?.()
  }

  const open = (racer = false) => {
    if (disposed) return
    const run = ++generation
    if (!racer) notLive()
    let token: string | null | Promise<string | null> = null
    try {
      token = options.auth?.getToken() ?? null
    } catch { /* No token is still an attempt; the server's refusal asks for a refresh. */ }
    if (!(token instanceof Promise)) {
      connect(token, racer)
      return
    }
    // A token that never comes would leave no attempt and no retry; it counts toward the
    // open timeout. A racer's timeout already runs from the start of its race.
    const late = racer ? undefined : setTimeout(() => {
      if (run !== generation || disposed) return
      generation += 1
      retryLater()
    }, OPEN_TIMEOUT_MS)
    const settle = (value: string | null) => {
      clearTimeout(late)
      if (run === generation && !disposed) connect(value, racer)
    }
    token.then(settle, () => settle(null))
  }

  const connect = (token: string | null, racer: boolean) => {
    let opened = false
    let socket: SocketAdapter
    try {
      socket = options.sockets.create(socketUrl(options.url, token, directory?.listing))
    } catch {
      if (racer) failRace(false)
      else retryLater()
      return
    }
    if (!racer) activeSocket = socket
    else if (race === null) {
      socket.close()
      return
    } else {
      race.socket = socket
      race.base = directory
    }

    // The retry is set before callers hear of the loss, so a reconnect or dispose they
    // run in `onClose` cancels it. While a racer is opening it is the next attempt, and
    // the status waits on it.
    const lost = (refused: boolean) => {
      activeSocket = null
      clearTimeout(watchdog)
      watchdog = undefined
      forgetAnswers()
      if (race === null || race.failed) {
        dropRace()
        retryLater()
        notLive()
        // A socket closed before it opened may be a refused handshake. One that timed out is not.
        if (refused && !opened) options.auth?.onRejected?.()
      }
      options.onClose?.()
    }

    // A socket that has gone quiet is let go at once rather than on its close event:
    // closing a connection whose peer is gone can wait on the network's own timeout,
    // and meanwhile the connection would still claim to be live.
    const giveUp = () => {
      if (disposed || activeSocket !== socket) return
      lost(false)
      socket.close()
    }
    const heard = () => {
      clearTimeout(watchdog)
      if (disposed || activeSocket !== socket) return
      watchdog = setTimeout(giveUp, SILENCE_MS)
      heardAt = Date.now()
      awaitAnswer()
    }
    if (!racer) watchdog = setTimeout(giveUp, OPEN_TIMEOUT_MS)

    socket.onopen = () => {
      if (disposed) return
      if (race !== null && race.socket === socket) {
        // The racer won: the socket it replaces goes, and every answer that one still
        // owed is lost the way a reconnect loses it.
        clearTimeout(race.timer)
        // What the replaced socket heard meanwhile is not what this one's patch starts from.
        directory = race.base
        race = null
        const replaced = activeSocket
        activeSocket = socket
        clearTimeout(retryTimer)
        clearTimeout(watchdog)
        replaced?.close()
        if (replaced !== null) options.onClose?.()
      }
      if (activeSocket !== socket) return
      opened = true
      attempt = 0
      held.clear()
      continuedFrom.clear()
      askedOlder.clear()
      pausedOlder.clear()
      for (const entry of waitingOlder.values()) clearTimeout(entry.timer)
      waitingOlder.clear()
      opening.clear()
      forgetAnswers()
      owed.set(LISTING, { asked: Date.now(), wait: SILENCE_MS })
      heard()
      clearTimeout(offlineTimer)
      offlineTimer = undefined
      if (mismatched()) return
      show('live')
      options.onOpen?.()
    }

    socket.onmessage = (frame) => {
      if (disposed || activeSocket !== socket || typeof frame.data !== 'string') return
      const parsed = parseServerMessage(frame.data)
      if (parsed?.type === 'directory' || parsed?.type === 'directory_patch') answered(LISTING, frame.data.length)
      if (parsed?.type === 'snapshot') answered(parsed.chatId, frame.data.length)
      if (parsed?.type === 'older_events') answered(olderKey(parsed.chatId), frame.data.length)
      if (parsed?.type === 'ack' && parsed.requestId === unanswered?.probe) {
        // Everything before the ping has arrived; only what followed may still be going up.
        uploadUntil -= Math.max(0, unanswered.until - Date.now())
        unanswered = null
      }
      heard()
      if (parsed?.type === 'host_capabilities') {
        const theirs = parsed.wire ?? 1
        if (theirs !== WIRE_VERSION) show(theirs > WIRE_VERSION ? 'outdated' : 'host_outdated')
        else if (mismatched()) {
          show('live')
          options.onOpen?.()
        }
      }
      if (parsed?.type === 'ack' && parsed.requestId.startsWith(PROBE_PREFIX)) {
        // This socket answered its probe, so it lives and the racer goes.
        if (race?.probe === parsed.requestId) dropRace()
        return
      }
      if (mismatched()) return
      if (parsed?.type === 'directory_patch' && directory === undefined) {
        // A patch with no listing under it cannot be read. Only the sidebar is behind, so
        // the chat copies stay; the next socket brings the listing whole.
        options.onInvalidMessage?.(frame.data)
        return
      }
      const message = parsed === null ? null : wholeDirectory(withMediaOrigin(parsed, options.url))
      if (message === null) {
        // It may have been some chat's event, so no copy can be trusted to be whole. It may
        // also have been a stretch, which the next open asks for again.
        held.clear()
        synced.clear()
        // A listing or patch this client could not read leaves its copy behind the
        // server's. Patching it further, or naming it on the next socket, would keep
        // that gap for good, so the copy goes and the next socket asks for it whole.
        if (isDirectoryFrame(frame.data)) directory = undefined
        options.onInvalidMessage?.(frame.data)
        return
      }
      if (message.type === 'snapshot') {
        opening.delete(message.chatId)
        held.add(message.chatId)
        if (message.sync === undefined) synced.delete(message.chatId)
        else synced.set(message.chatId, message.sync)
        resumePausedOlder(socket)
      }
      // A broadcast for a chat this socket did not send whole lands on a copy that may
      // have missed events before it. Its position no longer describes that copy.
      if (message.type === 'event' && !held.has(message.chatId)) synced.delete(message.chatId)
      observeOutboundDraftEdits(message)
      if (message.type !== 'heartbeat') options.onMessage(message)
      if (message.type === 'older_events' || message.type === 'snapshot') {
        const { chatId } = message
        const restarts = message.type === 'snapshot' && (message.after === undefined || !waitingOlder.has(chatId))
        if (restarts) {
          askedOlder.delete(chatId)
          pausedOlder.delete(chatId)
          clearTimeout(waitingOlder.get(chatId)?.timer)
          waitingOlder.delete(chatId)
        }
        const before = message.type === 'older_events'
          ? askedOlder.get(chatId) === message.before ? message.events[0]?.id : undefined
          : !restarts ? undefined : message.after === undefined ? message.events[0]?.id : continuedFrom.get(chatId)
        if (message.older === true && before !== undefined) askOlder(socket, chatId, before, message.type === 'snapshot')
      }
    }

    socket.onclose = () => {
      if (disposed) return
      if (race !== null && race.socket === socket) failRace(true)
      else if (activeSocket === socket) lost(true)
    }
  }

  const connection: WorkspaceConnection = {
    send(message) {
      const socket = activeSocket
      if (mismatched() || socket === null || socket.readyState !== options.sockets.openState) return false
      const payload = JSON.stringify(message)
      if (message.type === 'open_chat') {
        if (opening.get(message.chatId) === payload) return true
        opening.set(message.chatId, payload)
        for (const chatId of waitingOlder.keys()) pauseWaiting(chatId)
        // An open that gets no answer, a refused one for instance, must not hold fills for good.
        clearTimeout(openingExpiry)
        openingExpiry = setTimeout(() => {
          opening.clear()
          resumePausedOlder(activeSocket)
        }, OPEN_SHARED_MS)
        if (message.from === undefined) continuedFrom.delete(message.chatId)
        else continuedFrom.set(message.chatId, message.from)
        owed.set(message.chatId, { asked: Date.now(), wait: SLOW_ANSWER_MS })
      }
      socket.send(payload)
      // A character outside ASCII takes up to three bytes on the wire.
      const now = Date.now()
      const bytes = payload.length + payload.replace(/[ -~]+/g, '').length * 2
      uploadUntil = Math.max(now, uploadUntil) + bytes / UPLOAD_BYTES_PER_MS
      // Not for a new chat: its screens learn of a lost request from the status, which a race keeps live.
      if (message.type === 'send_message') {
        unanswered = { probe: ping(socket), until: uploadUntil, uploading: uploadUntil - now }
        awaitAnswer()
      }
      return true
    },
    holds: (chatId) => activeSocket !== null && held.has(chatId),
    syncOf: (chatId) => synced.get(chatId),
    restoreSync(chatId, sync) {
      if (!synced.has(chatId)) synced.set(chatId, sync)
    },
    forget(chatId) {
      held.delete(chatId)
      synced.delete(chatId)
      continuedFrom.delete(chatId)
      askedOlder.delete(chatId)
      pausedOlder.delete(chatId)
      opening.delete(chatId)
      owed.delete(chatId)
      owed.delete(olderKey(chatId))
      clearTimeout(waitingOlder.get(chatId)?.timer)
      waitingOlder.delete(chatId)
    },
    setActiveFills(chatIds) {
      activeFills = chatIds === null ? null : new Set(chatIds)
      for (const chatId of waitingOlder.keys()) if (fillHeld(chatId)) pauseWaiting(chatId)
      resumePausedOlder(activeSocket)
    },
    reconnect() {
      if (disposed) return
      dropRace()
      clearTimeout(retryTimer)
      clearTimeout(watchdog)
      watchdog = undefined
      forgetAnswers()
      const socket = activeSocket
      activeSocket = null
      socket?.close()
      // The guarded onclose above stays silent for a socket dropped here, yet every
      // answer it still owed is just as lost, so callers hear about it the same way.
      if (socket !== null) options.onClose?.()
      open()
    },
    resume() {
      if (disposed || race !== null) return
      const socket = activeSocket
      // Down: retry now rather than after the backoff. Still opening: that attempt is fresh.
      if (socket === null) {
        connection.reconnect()
        return
      }
      if (socket.readyState !== options.sockets.openState) return
      let probe: string
      try {
        probe = ping(socket)
      } catch {
        connection.reconnect()
        return
      }
      startRace(probe)
    },
    dispose() {
      if (disposed) return
      dropRace()
      disposed = true
      clearTimeout(retryTimer)
      clearTimeout(watchdog)
      clearTimeout(offlineTimer)
      clearTimeout(openingExpiry)
      forgetAnswers()
      pausedOlder.clear()
      for (const entry of waitingOlder.values()) clearTimeout(entry.timer)
      waitingOlder.clear()
      const socket = activeSocket
      activeSocket = null
      socket?.close()
    },
  }

  open()
  return connection
}

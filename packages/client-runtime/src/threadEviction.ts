import type { ThreadEvent } from '@manor/contracts'
import type { WorkspaceConnection } from './connection'
import type { WorkspaceStore } from './quietState'
import type { ThreadState } from './threadState'
import type { WorkspaceState } from './workspaceState'

/**
 * How many non-pinned threads stay warm in client memory for instant switching, and
 * the combined estimated byte ceiling across those dormant threads. Active, viewed,
 * running, waiting, pending, or side-paired threads are never evicted.
 */
export const MAX_DORMANT_THREADS = 3
export const MAX_DORMANT_BYTES = 4 * 1024 * 1024

/** Per-slice LRU caps for auxiliary workspace caches that can be re-fetched on demand. */
export const MAX_SESSION_DIFFS = 3
export const MAX_REPO_FILES = 6
export const MAX_REPO_FILE_PREVIEWS = 4
export const MAX_CANVAS_BODIES = 6
export const MAX_OUTBOUND_THREADS = 8
export const MAX_DM_FILES = 6

const EVENT_BASE_BYTES = 256
const eventBytesCache = new WeakMap<readonly ThreadEvent[], number>()
const threadOrderCache = new WeakMap<WorkspaceState['threads'], readonly string[]>()
const recordOrderCache = new WeakMap<object, readonly string[]>()

function estimateEventBytes(event: ThreadEvent): number {
  let bytes = EVENT_BASE_BYTES
  if ('text' in event && typeof event.text === 'string') bytes += event.text.length * 2
  if ('instruction' in event && typeof event.instruction === 'string') bytes += event.instruction.length * 2
  if ('output' in event && typeof event.output === 'string') bytes += event.output.length * 2
  if ('detail' in event && typeof event.detail === 'string') bytes += event.detail.length * 2
  if ('subject' in event && typeof event.subject === 'string') bytes += event.subject.length * 2
  if ('error' in event && typeof event.error === 'string') bytes += event.error.length * 2
  if ('fileChanges' in event && Array.isArray(event.fileChanges)) {
    for (const change of event.fileChanges) {
      bytes += 128 + change.path.length * 2
      for (const edit of change.edits) {
        bytes += ((edit.before?.length ?? 0) + (edit.after?.length ?? 0)) * 2
      }
    }
  }
  if ('files' in event && Array.isArray(event.files)) {
    for (const file of event.files) {
      if (typeof file.content === 'string') bytes += file.content.length * 2
    }
  }
  if ('pageContexts' in event && Array.isArray(event.pageContexts)) {
    for (const page of event.pageContexts) {
      if (typeof page.text === 'string') bytes += page.text.length * 2
    }
  }
  return bytes
}

/** Estimated in-memory size of one thread's retained events, cached per immutable array. */
export function estimateThreadBytes(thread: Pick<ThreadState, 'events'>): number {
  const cached = eventBytesCache.get(thread.events)
  if (cached !== undefined) return cached
  let total = 0
  for (const event of thread.events) total += estimateEventBytes(event)
  eventBytesCache.set(thread.events, total)
  return total
}

/**
 * Chats that should keep pulling earlier history stretches over the socket. Only
 * visible, pending, or explicitly background-loaded chats (and their open side chats)
 * fill in the background; leaving a chat pauses its fill without dropping what arrived.
 */
export function activeFillChatIds(state: Pick<WorkspaceState, 'openChatId' | 'pendingChatId' | 'viewedChatIds' | 'backgroundThreads' | 'sideChats'>): Set<string> {
  const active = new Set<string>()
  const addWithSide = (chatId: string | null) => {
    if (chatId === null) return
    active.add(chatId)
    const side = state.sideChats[chatId]
    if (side !== undefined) active.add(side)
  }
  addWithSide(state.openChatId)
  addWithSide(state.pendingChatId)
  for (const id of state.viewedChatIds) addWithSide(id)
  for (const id of state.backgroundThreads) addWithSide(id)
  return active
}

/**
 * Threads that must never be evicted: anything on screen, loading, waiting on input,
 * holding unsent/optimistic state, or running a live turn.
 */
export function pinnedThreadIds(state: WorkspaceState): Set<string> {
  const pinned = activeFillChatIds(state)
  for (const [chatId, thread] of Object.entries(state.threads)) {
    if (
      thread.liveTurns.length > 0 ||
      thread.pending.length > 0 ||
      thread.optimisticOverrides.length > 0 ||
      thread.refreshing
    ) {
      pinned.add(chatId)
    }
  }
  for (const [chatId, activity] of Object.entries(state.activity)) {
    if (activity.runningTurns.length > 0 || activity.awaitingInput.length > 0) {
      pinned.add(chatId)
    }
  }
  // Keep any parent whose side chat is pinned, and any side chat whose parent is pinned.
  for (const [parentId, sideId] of Object.entries(state.sideChats)) {
    if (pinned.has(parentId)) pinned.add(sideId)
    else if (pinned.has(sideId)) pinned.add(parentId)
  }
  return pinned
}

function orderOfThreads(threads: WorkspaceState['threads']): string[] {
  const held = threadOrderCache.get(threads)
  if (held !== undefined) return [...held]
  return Object.keys(threads)
}

/** Records MRU order onto a threads map without altering its own keys or shape. */
export function recordThreadAccess(
  previous: WorkspaceState['threads'],
  next: WorkspaceState['threads'],
  touched: readonly (string | null | undefined)[],
): void {
  const order = orderOfThreads(previous).filter((id) => next[id] !== undefined)
  const present = new Set(order)
  for (const id of Object.keys(next)) {
    if (!present.has(id)) {
      order.push(id)
      present.add(id)
    }
  }
  for (const id of touched) {
    if (id == null || next[id] === undefined) continue
    const at = order.indexOf(id)
    if (at !== -1) order.splice(at, 1)
    order.push(id)
  }
  threadOrderCache.set(next, order)
}

/**
 * Drops the least recently used dormant threads once count or estimated bytes exceed
 * budget. Returns `state` unchanged when nothing needs eviction.
 */
export function evictDormantThreads(
  state: WorkspaceState,
  touched: readonly (string | null | undefined)[] = [],
  limits: { maxCount?: number; maxBytes?: number } = {},
): WorkspaceState {
  const maxCount = limits.maxCount ?? MAX_DORMANT_THREADS
  const maxBytes = limits.maxBytes ?? MAX_DORMANT_BYTES
  recordThreadAccess(state.threads, state.threads, touched)
  const order = orderOfThreads(state.threads)
  if (order.length <= 1) return state

  const pinned = pinnedThreadIds(state)
  let keptDormant = 0
  let keptBytes = 0
  const drop = new Set<string>()

  // Walk newest-first so the most recently visited dormant threads stay warm.
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const chatId = order[index]!
    if (pinned.has(chatId)) continue
    const thread = state.threads[chatId]
    if (thread === undefined) continue
    const bytes = estimateThreadBytes(thread)
    if (keptDormant < maxCount && keptBytes + bytes <= maxBytes) {
      keptDormant += 1
      keptBytes += bytes
    } else {
      drop.add(chatId)
    }
  }

  if (drop.size === 0) return state
  const threads: WorkspaceState['threads'] = {}
  const keptOrder: string[] = []
  for (const chatId of order) {
    if (drop.has(chatId)) continue
    const thread = state.threads[chatId]
    if (thread !== undefined) {
      threads[chatId] = thread
      keptOrder.push(chatId)
    }
  }
  threadOrderCache.set(threads, keptOrder)
  return { ...state, threads }
}

/**
 * Inserts or updates `key` as most-recently-used in a plain record and evicts the
 * oldest non-pinned keys beyond `max`. Order is tracked out-of-band so numeric keys
 * still follow true access order.
 */
export function capRecord<T>(
  record: Record<string, T>,
  key: string,
  value: T,
  max: number,
  pinned?: ReadonlySet<string>,
): Record<string, T> {
  const priorOrder = recordOrderCache.get(record) ?? Object.keys(record)
  const order = priorOrder.filter((id) => id !== key && Object.hasOwn(record, id))
  order.push(key)

  const next: Record<string, T> = { ...record, [key]: value }
  if (order.length > max) {
    let over = order.length - max
    const kept: string[] = []
    for (const id of order) {
      if (over > 0 && id !== key && pinned?.has(id) !== true) {
        delete next[id]
        over -= 1
      } else {
        kept.push(id)
      }
    }
    recordOrderCache.set(next, kept)
  } else {
    recordOrderCache.set(next, order)
  }
  return next
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of right) if (!left.has(id)) return false
  return true
}

/**
 * Keeps a socket connection aligned with client thread eviction and active viewing:
 * evicted threads are forgotten so a later reopen asks cleanly, and background
 * history fills run only for chats currently on screen or loading.
 */
export function bindWorkspaceConnection(
  store: WorkspaceStore,
  connection: Pick<WorkspaceConnection, 'forget' | 'setActiveFills'>,
): () => void {
  let heldIds = new Set(Object.keys(store.get().threads))
  let activeFills = activeFillChatIds(store.get())
  connection.setActiveFills(activeFills)

  const sync = () => {
    const state = store.get()
    const nextIds = new Set(Object.keys(state.threads))
    for (const id of heldIds) {
      if (!nextIds.has(id)) connection.forget(id)
    }
    heldIds = nextIds

    const nextFills = activeFillChatIds(state)
    if (!sameStringSet(activeFills, nextFills)) {
      activeFills = nextFills
      connection.setActiveFills(nextFills)
    }
  }

  const unsubscribe = store.subscribe(sync)
  return () => {
    unsubscribe()
    connection.setActiveFills(null)
  }
}

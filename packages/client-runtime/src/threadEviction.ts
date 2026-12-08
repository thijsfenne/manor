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
export const MAX_DORMANT_BYTES = 12 * 1024 * 1024
/**
 * Ceiling for the single most-recently-left dormant thread so toggling between one
 * large project thread and another chat stays instant without re-fetching it on every switch.
 */
export const MAX_SINGLE_DORMANT_BYTES = 48 * 1024 * 1024
/** Tighter dormant ceiling used on the phone so Hermes stays well clear of iOS memory limits. */
export const MAX_MOBILE_DORMANT_BYTES = 4 * 1024 * 1024

export interface DormantThreadLimits {
  maxCount?: number
  maxBytes?: number
  maxSingleBytes?: number
}

let defaultDormantLimits: Required<DormantThreadLimits> = {
  maxCount: MAX_DORMANT_THREADS,
  maxBytes: MAX_DORMANT_BYTES,
  maxSingleBytes: MAX_SINGLE_DORMANT_BYTES,
}

/** Sets platform-specific dormant eviction limits (e.g. tighter 4 MB ceiling on mobile). */
export function configureDormantLimits(limits: DormantThreadLimits): void {
  defaultDormantLimits = {
    maxCount: limits.maxCount ?? MAX_DORMANT_THREADS,
    maxBytes: limits.maxBytes ?? MAX_DORMANT_BYTES,
    maxSingleBytes: limits.maxSingleBytes ?? Math.max(limits.maxBytes ?? MAX_DORMANT_BYTES, MAX_SINGLE_DORMANT_BYTES),
  }
}

/** Per-slice LRU caps for auxiliary workspace caches that can be re-fetched on demand. */
export const MAX_SESSION_DIFFS = 3
export const MAX_REPO_FILES = 6
export const MAX_REPO_FILE_PREVIEWS = 4
export const MAX_CANVAS_BODIES = 32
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
export function activeFillChatIds(state: Pick<WorkspaceState, 'openChatId' | 'pendingChatId' | 'viewedChatIds' | 'retainedChatIds' | 'backgroundThreads' | 'sideChats'>): Set<string> {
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
  for (const id of state.retainedChatIds) active.add(id)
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
  limits: DormantThreadLimits = {},
): WorkspaceState {
  const maxCount = limits.maxCount ?? defaultDormantLimits.maxCount
  const maxBytes = limits.maxBytes ?? defaultDormantLimits.maxBytes
  const maxSingleBytes = limits.maxSingleBytes ?? (limits.maxBytes !== undefined ? Math.max(limits.maxBytes, defaultDormantLimits.maxSingleBytes) : defaultDormantLimits.maxSingleBytes)
  recordThreadAccess(state.threads, state.threads, touched)
  const order = orderOfThreads(state.threads)
  if (order.length <= 1) return state

  const pinned = pinnedThreadIds(state)
  let keptDormant = 0
  let keptBytes = 0
  const drop = new Set<string>()

  // Walk newest-first so the most recently visited dormant threads stay warm.
  // The single most-recently-left dormant thread gets the higher single-thread ceiling so
  // switching away from a large active project thread does not immediately discard it.
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const chatId = order[index]!
    if (pinned.has(chatId)) continue
    const thread = state.threads[chatId]
    if (thread === undefined) continue
    const bytes = estimateThreadBytes(thread)
    const fits = keptDormant < maxCount && (
      keptBytes + bytes <= maxBytes ||
      (keptDormant === 0 && bytes <= maxSingleBytes)
    )
    if (fits) {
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
  const initial = store.get()
  let prevThreads = initial.threads
  let prevOpen = initial.openChatId
  let prevPending = initial.pendingChatId
  let prevViewed = initial.viewedChatIds
  let prevRetained = initial.retainedChatIds
  let prevBackground = initial.backgroundThreads
  let prevSide = initial.sideChats
  let heldIds = new Set(Object.keys(initial.threads))
  let activeFills = activeFillChatIds(initial)
  connection.setActiveFills(activeFills)

  const sync = () => {
    const state = store.get()
    if (state.threads !== prevThreads) {
      prevThreads = state.threads
      const nextIds = new Set(Object.keys(state.threads))
      for (const id of heldIds) {
        if (!nextIds.has(id)) connection.forget(id)
      }
      heldIds = nextIds
    }

    if (
      state.openChatId !== prevOpen ||
      state.pendingChatId !== prevPending ||
      state.viewedChatIds !== prevViewed ||
      state.retainedChatIds !== prevRetained ||
      state.backgroundThreads !== prevBackground ||
      state.sideChats !== prevSide
    ) {
      prevOpen = state.openChatId
      prevPending = state.pendingChatId
      prevViewed = state.viewedChatIds
      prevRetained = state.retainedChatIds
      prevBackground = state.backgroundThreads
      prevSide = state.sideChats
      const nextFills = activeFillChatIds(state)
      if (!sameStringSet(activeFills, nextFills)) {
        activeFills = nextFills
        connection.setActiveFills(nextFills)
      }
    }
  }

  const unsubscribe = store.subscribe(sync)
  return () => {
    unsubscribe()
    connection.setActiveFills(null)
  }
}

export interface ChatRetainer {
  /** Ref-counts `chatIds` as retained and drops any pending push handoff; returns an idempotent release function. */
  retain: (chatIds: readonly string[]) => () => void
  /** Holds `chatIds` across a stack push or pop until the next `retain`, cancel call, or `clearHandoff`. */
  prepareHandoff: (chatIds: readonly string[]) => () => void
  /** Drops any pending handoff without emitting; returns true when a handoff was cleared. */
  clearHandoff: () => boolean
  /** Deduplicated union of currently retained and handoff chat ids. */
  ids: () => string[]
}

/**
 * Ref-counted tracker for `retainedChatIds` across stacked screens whose focus and blur
 * cleanups can arrive in either order (for example nested subagent routes on the phone).
 */
export function createChatRetainer(onChange: (ids: readonly string[]) => void): ChatRetainer {
  const counts = new Map<string, number>()
  let handoff: readonly string[] = []
  let handoffToken = 0

  const normalize = (chatIds: readonly string[]) => [...new Set(chatIds.filter((id) => id !== ''))]
  const ids = () => {
    const merged = new Set<string>(counts.keys())
    for (const id of handoff) merged.add(id)
    return [...merged]
  }

  return {
    retain(chatIds) {
      const unique = normalize(chatIds)
      for (const id of unique) counts.set(id, (counts.get(id) ?? 0) + 1)
      handoff = []
      handoffToken += 1
      onChange(ids())
      let released = false
      return () => {
        if (released) return
        released = true
        for (const id of unique) {
          const next = (counts.get(id) ?? 0) - 1
          if (next <= 0) counts.delete(id)
          else counts.set(id, next)
        }
        onChange(ids())
      }
    },
    prepareHandoff(chatIds) {
      const token = ++handoffToken
      handoff = normalize(chatIds)
      onChange(ids())
      return () => {
        if (handoffToken !== token || handoff.length === 0) return
        handoff = []
        onChange(ids())
      }
    },
    clearHandoff() {
      if (handoff.length === 0) return false
      handoff = []
      handoffToken += 1
      return true
    },
    ids,
  }
}

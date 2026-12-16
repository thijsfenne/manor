import type { ClientMessage, ServerMessage } from '@manor/contracts'
import { openChatRequest, type WorkspaceConnection } from './connection'
import type { WorkspaceStore } from './quietState'
import { isDiskCacheFreshForChat, type CachedThreadSnapshot, type ThreadDiskCache } from './threadDiskCache'
import { askThreadInBackground } from './workspaceActions'
import { reduce, type WorkspaceState } from './workspaceState'

/** How long a chat's disk copy waits after the last message worth saving, so a burst writes once. */
const SAVE_DELAY_MS = 250

export interface ThreadOpenerOptions {
  cache: ThreadDiskCache
  store: Pick<WorkspaceStore, 'get'>
  /** The client's own state change, which folds in what the socket said first. */
  setWorkspace: (change: (state: WorkspaceState) => WorkspaceState) => void
  /** The connection of the moment; null while there is none. */
  connection: () => Pick<WorkspaceConnection, 'holds' | 'syncOf' | 'restoreSync'> | null
  send: (message: ClientMessage) => boolean
  /**
   * Whether a disk copy must end where the listing says its chat does before it is shown.
   * The Mac sits beside its server and waits for it rather than show a copy that is
   * behind. The phone shows the copy and lets what came after follow, as its boot
   * snapshot does, so an open never waits on a busy Mac. Neither shows one while a turn
   * runs: a copy holds no live turn, and would draw a chat at work as idle.
   */
  requireFresh: boolean
}

export interface ThreadOpener {
  /** A press went down on a chat's row: gets its thread under way before the click lands. */
  prefetch(chatId: string): void
  /**
   * Opens a chat. `select` is the client's own selection change. The thread comes from
   * the copy a prefetch read, else from disk, else from the server. `ask` false only
   * selects, for a chat whose open is already asked for. Returns whether the ask went out.
   */
  open(chatId: string, select: (state: WorkspaceState) => WorkspaceState, ask?: boolean): boolean
  /** Hears each server message before it is queued: prunes on a listing, saves after a thread changed. */
  heard(message: ServerMessage): void
  /** Writes a chat's copy now, for an app about to be suspended. */
  save(chatId: string): void
  dispose(): void
}

/** A chat may be kept on disk and shown from it: listed, not archived, and the one chat a limited device sees. */
function cacheable(state: WorkspaceState, chatId: string): boolean {
  const chat = state.chats.find((candidate) => candidate.id === chatId)
  return chat !== undefined && chat.archivedAt === null && (state.deviceScope === null || state.deviceScope.chatId === chatId)
}

/**
 * Opens chats from the fastest copy there is. Memory comes first, then the disk copy,
 * which draws at once while the server sends only what followed it, then the server.
 * One implementation for the browser and the phone, which differ in their disk store.
 */
export function createThreadOpener({ cache, store, setWorkspace, connection, send, requireFresh }: ThreadOpenerOptions): ThreadOpener {
  /** The one copy a prefetch read ahead of its click. */
  let warm: { chatId: string; cached: CachedThreadSnapshot } | null = null
  const saves = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  const inMemory = (state: WorkspaceState, chatId: string) => state.threads[chatId]?.hasSnapshot === true

  const shows = (state: WorkspaceState, chatId: string, cached: CachedThreadSnapshot) => {
    if (inMemory(state, chatId) || !cacheable(state, chatId)) return false
    if ((state.activity[chatId]?.runningTurns.length ?? 0) > 0) return false
    return !requireFresh || isDiskCacheFreshForChat(cached, state.chats.find((chat) => chat.id === chatId))
  }

  const askServer = (chatId: string) => {
    const link = connection()
    return send(openChatRequest(chatId, store.get().threads[chatId], link?.holds(chatId) === true, link?.syncOf(chatId)))
  }

  /** Asks ahead of the click. An empty stage takes the first snapshot it hears, which this one must not be. */
  const askAhead = (chatId: string) => {
    const { openChatId, selectionCleared } = store.get()
    if (openChatId === null && !selectionCleared) setWorkspace((state) => askThreadInBackground(state, chatId))
    askServer(chatId)
  }

  /** Puts a disk copy on the stage, unless the chat left it or its thread arrived meanwhile. */
  const adopt = (chatId: string, cached: CachedThreadSnapshot, select?: (state: WorkspaceState) => WorkspaceState) => {
    // The copy's position, so the ask that follows names it and gets only what came after.
    connection()?.restoreSync(chatId, cached.sync)
    setWorkspace((state) => {
      const selected = select === undefined ? state : select(state)
      const onStage = selected.pendingChatId === chatId || selected.openChatId === chatId
      return onStage && shows(selected, chatId, cached) ? reduce(selected, cached.snapshot) : selected
    })
  }

  const save = (chatId: string) => {
    const state = store.get()
    const thread = state.threads[chatId]
    if (thread === undefined || !thread.hasSnapshot || thread.events.length === 0 || !cacheable(state, chatId)) return
    void cache.write(chatId, thread, connection()?.syncOf(chatId))
  }

  const saveSoon = (chatId: string) => {
    clearTimeout(saves.get(chatId))
    saves.set(chatId, setTimeout(() => {
      saves.delete(chatId)
      save(chatId)
    }, SAVE_DELAY_MS))
  }

  return {
    prefetch(chatId) {
      const state = store.get()
      if (inMemory(state, chatId) || warm?.chatId === chatId) return
      if (!cache.has(chatId) || !cacheable(state, chatId)) {
        askAhead(chatId)
        return
      }
      void cache.read(chatId).then((cached) => {
        if (disposed || cached === null) return
        const latest = store.get()
        if (!shows(latest, chatId, cached)) {
          if (!inMemory(latest, chatId) && cacheable(latest, chatId)) askAhead(chatId)
        } else if (latest.pendingChatId === chatId) {
          // The click came while the disk was read.
          adopt(chatId, cached)
          askServer(chatId)
        } else {
          warm = { chatId, cached }
        }
      })
    },

    open(chatId, select, ask = true) {
      const state = store.get()
      const ahead = warm?.chatId === chatId ? warm.cached : null
      if (ahead !== null) warm = null
      if (ahead !== null && shows(state, chatId, ahead)) {
        adopt(chatId, ahead, select)
        return ask ? askServer(chatId) : true
      }
      setWorkspace(select)
      if (!ask) return true
      // A copy read ahead that may no longer be shown is the one the disk still has.
      if (ahead !== null || inMemory(state, chatId) || !cache.has(chatId) || !cacheable(state, chatId)) return askServer(chatId)
      void cache.read(chatId).then((read) => {
        if (disposed) return
        const latest = store.get()
        if (read !== null && latest.pendingChatId === chatId && shows(latest, chatId, read)) adopt(chatId, read)
        if (latest.pendingChatId === chatId || latest.openChatId === chatId) askServer(chatId)
      })
      return true
    },

    heard(message) {
      if (message.type === 'directory') {
        const scope = store.get().deviceScope
        const kept = message.chats.filter((chat) => chat.archivedAt === null && (scope === null || chat.id === scope.chatId))
        void cache.prune(new Set(kept.map((chat) => chat.id)))
      } else if (message.type === 'device_scope') {
        void cache.prune(new Set([message.chatId]))
      } else if (message.type === 'snapshot' || (message.type === 'event' && (message.event.type === 'turn_result' || message.event.type === 'user_message'))) {
        saveSoon(message.chatId)
      }
    },

    save,

    dispose() {
      disposed = true
      warm = null
      for (const timer of saves.values()) clearTimeout(timer)
      saves.clear()
    },
  }
}

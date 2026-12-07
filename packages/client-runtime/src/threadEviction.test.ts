import { describe, expect, it, vi } from 'vitest'
import type { ServerMessage, ThreadEvent } from '@manor/contracts'
import { createWorkspaceConnection, openChatRequest, parseServerMessage, type SocketAdapter } from './connection'
import { createWorkspaceStore } from './quietState'
import {
  MAX_CANVAS_BODIES,
  MAX_DORMANT_BYTES,
  MAX_DORMANT_THREADS,
  MAX_REPO_FILES,
  MAX_SESSION_DIFFS,
  bindWorkspaceConnection,
  evictDormantThreads,
} from './threadEviction'
import { selectChat, setViewedChats } from './workspaceActions'
import { emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'

const userEvent = (id: string, text: string, ts = 1): ThreadEvent => ({
  id,
  type: 'user_message',
  text,
  mentions: [],
  ts,
})

const snapshot = (chatId: string, events: ThreadEvent[], extra: Partial<Extract<ServerMessage, { type: 'snapshot' }>> = {}): ServerMessage => ({
  type: 'snapshot',
  chatId,
  events,
  usage: {},
  ...extra,
})

describe('thread eviction and client cache bounds', () => {
  it('evicts the least recently visited dormant threads past the count cap', () => {
    let state: WorkspaceState = emptyWorkspace
    for (let i = 1; i <= MAX_DORMANT_THREADS + 3; i += 1) {
      const id = `chat_${i}`
      state = selectChat(state, id)
      state = reduce(state, snapshot(id, [userEvent(`e${i}`, `hello ${i}`)]))
    }
    const kept = Object.keys(state.threads)
    expect(kept).toHaveLength(MAX_DORMANT_THREADS + 1)
    expect(state.openChatId).toBe(`chat_${MAX_DORMANT_THREADS + 3}`)
    expect(state.threads.chat_1).toBeUndefined()
    expect(state.threads.chat_2).toBeUndefined()
    expect(state.threads[`chat_${MAX_DORMANT_THREADS + 3}`]).toBeDefined()
  })

  it('evicts dormant threads that exceed the byte budget while keeping the open thread whole', () => {
    const huge = 'x'.repeat(Math.ceil(MAX_DORMANT_BYTES / 2) + 200_000)
    let state: WorkspaceState = emptyWorkspace
    state = selectChat(state, 'huge')
    state = reduce(state, snapshot('huge', [userEvent('e1', huge)]))
    expect(state.threads.huge).toBeDefined()

    // Switching away leaves `huge` dormant and over budget, so it is reclaimed immediately.
    state = selectChat(state, 'small')
    state = reduce(state, snapshot('small', [userEvent('e2', 'hi')]))
    expect(state.threads.small).toBeDefined()
    expect(state.threads.huge).toBeUndefined()
  })

  it('never evicts viewed, running, awaiting-input, pending, or side-paired threads', () => {
    const huge = 'y'.repeat(Math.ceil(MAX_DORMANT_BYTES / 2) + 200_000)
    let state: WorkspaceState = emptyWorkspace

    state = selectChat(state, 'viewed')
    state = reduce(state, snapshot('viewed', [userEvent('e1', huge)]))
    state = setViewedChats(state, ['viewed'])

    state = selectChat(state, 'running')
    state = reduce(state, snapshot('running', [userEvent('e2', huge)], {
      activeTurn: { turnId: 't1', agentId: 'smith', startedAt: 1, messages: [] },
    }))

    state = selectChat(state, 'open')
    state = reduce(state, snapshot('open', [userEvent('e3', 'now')]))

    expect(state.threads.viewed).toBeDefined()
    expect(state.threads.running).toBeDefined()
    expect(state.threads.open).toBeDefined()

    // Once the background running turn finishes, the oversized dormant thread is evicted.
    state = reduce(state, { type: 'turn_state', chatId: 'running', turnId: 't1', agentId: 'smith', state: 'done' })
    expect(state.threads.running).toBeUndefined()
    expect(state.threads.viewed).toBeDefined()
    expect(state.threads.open).toBeDefined()
  })

  it('caps auxiliary heavy caches (sessionDiffs, repoFiles, canvasBodies, mail.threads)', () => {
    let state: WorkspaceState = emptyWorkspace
    for (let i = 0; i < MAX_SESSION_DIFFS + 4; i += 1) {
      state = reduce(state, { type: 'session_diff', chatId: `c${i}`, ignoreWhitespace: false, waiting: false, files: [], partial: false })
    }
    expect(Object.keys(state.sessionDiffs)).toHaveLength(MAX_SESSION_DIFFS)

    for (let i = 0; i < MAX_REPO_FILES + 4; i += 1) {
      state = reduce(state, { type: 'repo_files', projectId: 'p1', chatId: `c${i}`, files: ['a.ts'], truncated: false })
    }
    expect(Object.keys(state.repoFiles)).toHaveLength(MAX_REPO_FILES)

    for (let i = 0; i < MAX_CANVAS_BODIES + 4; i += 1) {
      const designId = `d${i}`
      state = reduce(state, {
        type: 'canvas_designs',
        chatId: `c${i}`,
        designs: [{ id: designId, title: `D${i}`, revision: 1, undo: false, redo: false, frames: [] }],
      })
      state = reduce(state, { type: 'canvas_design', designId, design: null })
    }
    expect(Object.keys(state.canvasBodies)).toHaveLength(MAX_CANVAS_BODIES)

    for (let i = 0; i < 15; i += 1) {
      state = reduce(state, {
        type: 'mail_thread',
        requestId: `req_${i}`,
        threadId: `m${i}`,
        result: { status: 'ready', thread: { threadId: `m${i}`, subject: `S${i}`, messages: [], reply: { to: '', cc: '', subject: `Re: S${i}` } } },
      })
    }
    expect(Object.keys(state.mail.threads)).toHaveLength(10)
  })

  it('forgets evicted threads on the connection and pauses background load_older fills', () => {
    vi.useFakeTimers()
    try {
      const sent: string[] = []
      let socket: SocketAdapter | null = null
      const store = createWorkspaceStore(emptyWorkspace)
      const connection = createWorkspaceConnection({
        url: 'ws://127.0.0.1:43199/ws',
        sockets: {
          openState: 1,
          create() {
            socket = {
              readyState: 1,
              onopen: null,
              onmessage: null,
              onclose: null,
              send(payload) { sent.push(payload) },
              close() {},
            }
            return socket
          },
        },
        onStatus() {},
        onMessage(msg) { store.update((s) => reduce(s, msg)) },
      })
      const unbind = bindWorkspaceConnection(store, connection)
      socket!.onopen?.()

      // Open chat A with partial newest stretch (older: true).
      store.update((s) => selectChat(s, 'a'))
      connection.send(openChatRequest('a', undefined, false))
      socket!.onmessage?.({
        data: JSON.stringify(snapshot('a', [userEvent('evt_2', 'latest')], { older: true, sync: { epoch: 'e1', rev: 0 } })),
      })
      expect(connection.holds('a')).toBe(true)

      // Switch away to chat B before the 500ms load_older timer fires.
      store.update((s) => selectChat(s, 'b'))
      socket!.onmessage?.({
        data: JSON.stringify(snapshot('b', [userEvent('evt_3', 'chat b')])),
      })
      vi.advanceTimersByTime(1_000)
      expect(sent.filter((raw) => JSON.parse(raw).type === 'load_older')).toHaveLength(0)

      // Force eviction of chat A; connection must forget its held & sync state.
      store.update((s) => evictDormantThreads(s, [], { maxCount: 0 }))
      expect(store.get().threads.a).toBeUndefined()
      expect(connection.holds('a')).toBe(false)
      expect(connection.syncOf('a')).toBeUndefined()

      unbind()
      connection.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fast-paths valid delta and heartbeat messages and rejects malformed deltas', () => {
    expect(parseServerMessage(JSON.stringify({ type: 'heartbeat' }))).toEqual({ type: 'heartbeat' })
    const delta = parseServerMessage(JSON.stringify({
      type: 'delta',
      chatId: 'c1',
      turnId: 't1',
      agentId: 'smith',
      messageId: 'm1',
      text: 'hi',
      extra: 123,
    }))
    expect(delta).toEqual({
      type: 'delta',
      chatId: 'c1',
      turnId: 't1',
      agentId: 'smith',
      messageId: 'm1',
      text: 'hi',
    })
    expect(parseServerMessage(JSON.stringify({ type: 'delta', chatId: 'c1' }))).toBeNull()
  })
})

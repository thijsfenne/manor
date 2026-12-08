import { describe, expect, it, vi } from 'vitest'
import type { ServerMessage, ThreadEvent } from '@manor/contracts'
import { createWorkspaceConnection, openChatRequest, parseServerMessage, type SocketAdapter } from './connection'
import { createWorkspaceStore } from './quietState'
import {
  MAX_CANVAS_BODIES,
  MAX_DORMANT_BYTES,
  MAX_DORMANT_THREADS,
  MAX_MOBILE_DORMANT_BYTES,
  MAX_REPO_FILES,
  MAX_SESSION_DIFFS,
  MAX_SINGLE_DORMANT_BYTES,
  bindWorkspaceConnection,
  configureDormantLimits,
  createChatRetainer,
  evictDormantThreads,
} from './threadEviction'
import { askChildThread, leaveChat, selectChat, setRetainedChats, setViewedChats } from './workspaceActions'
import { chatIsViewed, emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'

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

  it('keeps the single most-recently-left large thread warm and evicts older or oversized dormant threads', () => {
    // Between MAX_DORMANT_BYTES and MAX_SINGLE_DORMANT_BYTES: stays warm as the last-left thread.
    const big = 'x'.repeat(Math.ceil(MAX_DORMANT_BYTES / 2) + 200_000)
    let state: WorkspaceState = emptyWorkspace
    state = selectChat(state, 'big1')
    state = reduce(state, snapshot('big1', [userEvent('e1', big)]))
    expect(state.threads.big1).toBeDefined()

    // Switching to a small chat keeps `big1` warm for instant return.
    state = selectChat(state, 'small')
    state = reduce(state, snapshot('small', [userEvent('e2', 'hi')]))
    expect(state.threads.small).toBeDefined()
    expect(state.threads.big1).toBeDefined()

    // Opening and leaving a second big thread evicts the older big thread.
    state = selectChat(state, 'big2')
    state = reduce(state, snapshot('big2', [userEvent('e3', big)]))
    state = selectChat(state, 'small')
    state = reduce(state, snapshot('small', [userEvent('e2', 'hi')]))
    expect(state.threads.big2).toBeDefined()
    expect(state.threads.big1).toBeUndefined()

    // Above MAX_SINGLE_DORMANT_BYTES (tested via custom limit) is reclaimed immediately.
    const trimmed = evictDormantThreads(state, [], { maxBytes: 1_000, maxSingleBytes: 10_000 })
    expect(trimmed.threads.big2).toBeUndefined()
    expect(MAX_SINGLE_DORMANT_BYTES).toBeGreaterThan(MAX_DORMANT_BYTES)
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

    state = selectChat(state, 'other_big')
    state = reduce(state, snapshot('other_big', [userEvent('e2b', huge)]))

    state = selectChat(state, 'open')
    state = reduce(state, snapshot('open', [userEvent('e3', 'now')]))

    expect(state.threads.viewed).toBeDefined()
    expect(state.threads.running).toBeDefined()
    expect(state.threads.other_big).toBeDefined()
    expect(state.threads.open).toBeDefined()

    // Once the background running turn finishes, `other_big` is more recently visited so `running` is evicted.
    state = reduce(state, { type: 'turn_state', chatId: 'running', turnId: 't1', agentId: 'smith', state: 'done' })
    expect(state.threads.running).toBeUndefined()
    expect(state.threads.other_big).toBeDefined()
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

      // Returning to chat A resumes its paused load_older fill even without re-sending open_chat.
      store.update((s) => selectChat(s, 'a'))
      vi.advanceTimersByTime(1_000)
      expect(sent.filter((raw) => JSON.parse(raw).type === 'load_older' && JSON.parse(raw).chatId === 'a')).toHaveLength(1)

      // Switch back to B, then force eviction of chat A; connection must forget its held & sync state.
      store.update((s) => selectChat(s, 'b'))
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

  it('fills older stretches for a viewed subagent even when its parent blurs, and evicts it once closed', () => {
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

      store.update((s) => selectChat(s, 'parent'))
      socket!.onmessage?.({ data: JSON.stringify(snapshot('parent', [userEvent('evt_1', 'root')])) })

      // Mobile navigation blurs the parent (`leaveChat`) while retaining the subagent chain without marking parent read.
      store.update((s) => leaveChat(s, 'parent'))
      store.update((s) => setRetainedChats(s, ['child', 'parent']))
      expect(chatIsViewed(store.get(), 'parent')).toBe(false)
      store.update((s) => askChildThread(s, 'child', 'parent'))
      connection.send(openChatRequest('child', undefined, false))
      socket!.onmessage?.({
        data: JSON.stringify(snapshot('child', [userEvent('evt_200', 'child newest')], { older: true, sync: { epoch: 'e1', rev: 0 } })),
      })

      // A turn finishing in the parent while viewing the subagent marks the parent unread,
      // and updating retention afterwards must keep that unread flag intact.
      const parentDone: ServerMessage = {
        type: 'turn_state',
        chatId: 'parent',
        agentId: 'smith',
        turnId: 't_parent',
        state: 'done',
      }
      socket!.onmessage?.({ data: JSON.stringify(parentDone) })
      expect(store.get().activity.parent?.unread).toBe(true)
      store.update((s) => setRetainedChats(s, ['child', 'parent']))
      expect(store.get().activity.parent?.unread).toBe(true)

      vi.advanceTimersByTime(1_000)
      const olderCalls = sent.map((raw) => JSON.parse(raw)).filter((msg) => msg.type === 'load_older' && msg.chatId === 'child')
      expect(olderCalls).toHaveLength(1)
      expect(olderCalls[0]?.before).toBe('evt_200')

      // While retained, the child stays pinned even under zero dormant capacity.
      store.update((s) => evictDormantThreads(s, [], { maxCount: 0 }))
      expect(store.get().threads.child).toBeDefined()

      // Closing the subagent view releases retention so it is no longer leaked in memory.
      store.update((s) => selectChat(setRetainedChats(s, []), 'parent'))
      expect(store.get().activity.parent?.unread).toBe(false)
      store.update((s) => evictDormantThreads(s, [], { maxCount: 0 }))
      expect(store.get().threads.child).toBeUndefined()
      expect(store.get().threads.parent).toBeDefined()

      unbind()
      connection.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps >4 MB finished parent and nested mobile subagents across focus/blur ordering without leaking on release', () => {
    const fiveMb = 'p'.repeat(2.5 * 1024 * 1024)
    try {
      configureDormantLimits({ maxBytes: MAX_MOBILE_DORMANT_BYTES, maxSingleBytes: MAX_MOBILE_DORMANT_BYTES })
      let state: WorkspaceState = emptyWorkspace
      const retainer = createChatRetainer((ids) => {
        state = setRetainedChats(state, ids)
      })

      state = reduce(selectChat(state, 'root'), snapshot('root', [userEvent('e_root', fiveMb)]))
      // Seed another small thread so evictDormantThreads runs (`order.length > 1`).
      state = reduce(selectChat(state, 'other'), snapshot('other', [userEvent('e_other', 'ok')]))
      state = reduce(selectChat(state, 'root'), snapshot('root', [userEvent('e_root', fiveMb)]))

      // Push subagent A from finished 5 MB root: blur runs BEFORE A focuses.
      const cancelPushA = retainer.prepareHandoff(['root'])
      state = leaveChat(state, 'root')
      expect(state.threads.root).toBeDefined()
      expect(chatIsViewed(state, 'root')).toBe(false)

      // Subagent A focuses in two independent effects (chain first, then resolved childId).
      const releaseAChain = retainer.retain(['root'])
      const releaseAChild = retainer.retain(['subA'])
      // Stale cancel from unmounting screen after handoff is consumed must be a no-op.
      cancelPushA()
      state = reduce(askChildThread(state, 'subA', 'root'), snapshot('subA', [userEvent('e_a', fiveMb)]))
      expect(state.threads.root).toBeDefined()
      expect(state.threads.subA).toBeDefined()

      // Push nested subagent B: B focuses BEFORE A's blur cleanup runs.
      const releaseBChain = retainer.retain(['subA', 'root'])
      const releaseBChild = retainer.retain(['subB'])
      releaseAChain()
      releaseAChild()
      expect(state.retainedChatIds).toEqual(new Set(['subB', 'subA', 'root']))
      state = reduce(askChildThread(state, 'subB', 'root'), snapshot('subB', [userEvent('e_b', fiveMb)]))
      expect(state.threads.root).toBeDefined()
      expect(state.threads.subA).toBeDefined()
      expect(state.threads.subB).toBeDefined()

      // Leave the whole stack (e.g. tab switch): all three 5 MB threads release and evict under the 4 MB mobile cap.
      releaseBChain()
      releaseBChild()
      expect(state.retainedChatIds.size).toBe(0)
      expect(state.threads.root).toBeUndefined()
      expect(state.threads.subA).toBeUndefined()
      expect(state.threads.subB).toBeUndefined()
    } finally {
      configureDormantLimits({})
    }
  })

  it('supports tighter platform dormant limits such as the 4 MB mobile cap', () => {
    const sixMb = 'm'.repeat(3 * 1024 * 1024)
    try {
      configureDormantLimits({ maxBytes: MAX_MOBILE_DORMANT_BYTES, maxSingleBytes: MAX_MOBILE_DORMANT_BYTES })
      let state: WorkspaceState = emptyWorkspace
      state = selectChat(state, 'big')
      state = reduce(state, snapshot('big', [userEvent('e1', sixMb)]))
      state = selectChat(state, 'small')
      state = reduce(state, snapshot('small', [userEvent('e2', 'hi')]))
      expect(state.threads.big).toBeUndefined()
      expect(state.threads.small).toBeDefined()
    } finally {
      configureDormantLimits({})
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

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultModel, type ServerMessage } from '@manor/contracts'
import { ChatModule } from './chatModule.js'
import { createChatMedia } from './chatMedia.js'
import { createDirectoryChannel } from './directoryChannel.js'
import { ProjectModule } from './projectModule.js'
import { SearchModule } from './searchModule.js'
import { createSqliteStore } from './stores/sqliteStore.js'
import { createTurnContext } from './turnContext.js'
import { usageFrom } from './turnRunner.js'
import { openVault } from './vault.js'
import { cachedCurrentBranch, isGitRoot } from './worktree.js'

const tempDirs: string[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('server memory, DB, and latency optimizations', () => {
  it('serves newestFirst snapshots with exact usage and user image stems without reading full transcript', async () => {
    const dir = makeTempDir('manor-opt-snap-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Long thread', memberIds: [], mode: 'single' })

      // Append enough turns to exceed NEWEST_BYTES (512 KB) so the snapshot is genuinely partial.
      const bigBody = 'detail line for testing partial newest-first snapshots. '.repeat(260) // ~14 KB
      for (let i = 0; i < 60; i += 1) {
        const turnId = `t_${i}`
        await store.appendEvent(chat.id, {
          type: 'user_message',
          text: `Question ${i}`,
          mentions: [],
          ...(i === 0 ? { images: [{ name: 'pic.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] } : {}),
        })
        await store.appendEvent(chat.id, {
          type: 'agent_message',
          turnId,
          agentId: agent!.id,
          messageId: `m_${i}`,
          text: `${i}: ${bigBody}`,
        })
        await store.appendEvent(chat.id, {
          type: 'turn_result',
          turnId,
          agentId: agent!.id,
          usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.01 },
        })
      }

      const fullEvents = await store.loadEvents(chat.id)
      const expectedUsage = usageFrom(fullEvents)

      // Reopen cold so SqliteTranscript's in-memory cache is empty.
      store.close()
      const cold = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: false })
      try {
        const loadThreadSpy = vi.spyOn(cold, 'loadThread')
        const chatMedia = createChatMedia({
          loadEvents: (id) => cold.loadEvents(id),
          loadDocument: (id, docId) => cold.loadDocument(id, docId),
        })
        const chatModule = new ChatModule({
          store: cold,
          agents: () => [agent!],
          orchestrator: {
            activeChatIds: () => [],
            activeGroupRouterThreadIds: () => [],
            activeTurn: () => undefined,
            overrides: async () => ({}),
            setOverride: async () => {},
            stop: () => {},
            stopBackgroundWork: async () => false,
            submitUserMessage: async () => {},
            usage: async (id) => cold.loadChatUsage(id),
          },
          broadcast: () => {},
          broadcastDirectory: async () => {},
          noteThread: (id, events) => chatMedia.noteThread(id, events),
          noteUserImageRefs: (id, refs) => chatMedia.noteUserImageRefs(id, refs),
        })

        let reply: ServerMessage | undefined
        await chatModule.handle(
          { type: 'open_chat', chatId: chat.id, newestFirst: true },
          (msg) => { reply = chatMedia.forClient(msg) },
          () => {},
        )

        expect(loadThreadSpy).not.toHaveBeenCalled()
        expect(reply?.type).toBe('snapshot')
        if (reply?.type === 'snapshot') {
          expect(reply.older).toBe(true)
          expect(reply.events.length).toBeLessThan(fullEvents.length)
          expect(reply.usage).toEqual(expectedUsage)
        }
        expect(await cold.lastEventId(chat.id)).toBe(fullEvents.at(-1)?.id)
        expect(await cold.loadChatUsage(chat.id)).toEqual(expectedUsage)
        expect(await cold.loadUserImageRefs(chat.id)).toEqual([{ eventId: fullEvents[0]!.id, count: 1 }])
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })

  it('batch-loads listChats, sideChatOf, and chatsForProject with exact parity', async () => {
    const dir = makeTempDir('manor-opt-list-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const created = await store.createChat({ kind: 'project', projectId: project!.id, title: 'S1', memberIds: [], mode: 'single' })
      await store.setChatOverride(created.id, '__single__', { driver: 'claude', model: defaultModel('claude')!, effort: 'high' })
      await store.appendEvent(created.id, { type: 'user_message', text: 'hello world', mentions: [] })
      const side = await store.sideChatFor(created.id)

      const listed = await store.listChats()
      const found = listed.find((c) => c.id === created.id)
      expect(found?.lastMessagePreview).toBe('hello world')
      expect(found?.singleDriver).toBe('claude')
      expect(found?.singleOverride?.model).toBe(defaultModel('claude'))
      expect((await store.sideChatOf(created.id))?.id).toBe(side.id)
      expect((await store.chatsForProject(project!.id)).some((c) => c.id === created.id)).toBe(true)
    } finally {
      store.close()
    }
  })

  it('coalesces same-tick ProjectModule.broadcast() bursts into one directory read', async () => {
    const dir = makeTempDir('manor-opt-bcast-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const listed = vi.spyOn(store, 'listChatsAndHandoffs')
      const sent: ServerMessage[] = []
      const projects = new ProjectModule({
        store,
        agents: () => [],
        orchestrator: {
          activeTurn: () => undefined,
          backgroundChatIds: () => [],
          backgroundWork: () => ({}),
          runningTurnId: () => undefined,
          discard: () => {},
          runExclusive: async (_id, fn) => fn(),
          setOverride: async () => {},
          subagents: {
            stoppingIds: () => [],
            nativeRunning: () => [],
            openAsks: () => new Map(),
          } as never,
          tryRunExclusive: async (_id, fn) => ({ occupied: false as const, value: await fn() }),
        },
        broadcast: (msg) => sent.push(msg),
        sendOpeningMessage: async () => {},
        reloadRoster: async () => {},
        broadcastRoutines: async () => {},
        setupProject: async () => {},
        removeProjectThread: async () => {},
      })

      await Promise.all(Array.from({ length: 5 }, () => projects.broadcast()))
      expect(listed).toHaveBeenCalledTimes(1)
      expect(sent).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('evicts cached SearchModule vault bodies after idle timeout', async () => {
    const dir = makeTempDir('manor-opt-search-')
    const vaultDir = path.join(dir, 'vault')
    mkdirSync(vaultDir, { recursive: true })
    writeFileSync(path.join(vaultDir, 'alpha.md'), '# Alpha\n\nunique-token-xyz\n')
    const opened = await openVault(vaultDir)
    if (!opened.ok) throw new Error('Could not open test vault')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    vi.useFakeTimers()
    try {
      const search = new SearchModule({ store, vault: opened.vault, bodyIdleMs: 25 })
      const replies: ServerMessage[] = []
      await search.handle({ type: 'search', requestId: 'r1', query: 'unique-token-xyz' }, (m) => replies.push(m))
      expect(replies[0]).toMatchObject({ type: 'search_results', notes: [{ path: 'alpha.md' }] })
      // A new file is invisible to the cached corpus until idle eviction.
      writeFileSync(path.join(vaultDir, 'beta.md'), '# Beta\n\nunique-token-xyz\n')
      vi.advanceTimersByTime(25)
      await search.handle({ type: 'search', requestId: 'r2', query: 'unique-token-xyz' }, (m) => replies.push(m))
      expect(replies[1]).toMatchObject({
        type: 'search_results',
        notes: expect.arrayContaining([expect.objectContaining({ path: 'beta.md' }), expect.objectContaining({ path: 'alpha.md' })]),
      })
    } finally {
      vi.useRealTimers()
      store.close()
    }
  })

  it('detects git roots and symbolic branches directly and updates when HEAD switches', async () => {
    const dir = makeTempDir('manor-opt-git-')
    const nonGit = path.join(dir, 'plain')
    mkdirSync(nonGit)
    expect(await isGitRoot(nonGit)).toBe(false)

    const repo = path.join(dir, 'repo')
    mkdirSync(repo)
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    expect(await isGitRoot(repo)).toBe(true)
    expect(await isGitRoot(repo)).toBe(true) // cache hit
    expect(await cachedCurrentBranch(repo)).toBe('main')

    execFileSync('git', ['checkout', '-b', 'feature/perf'], { cwd: repo, stdio: 'ignore' })
    expect(await cachedCurrentBranch(repo)).toBe('feature/perf')
  })

  it('computes directory patches accurately using compact hash revisions', () => {
    const channel = createDirectoryChannel()
    const socket = {}
    channel.connect(socket, '/ws?directory=patch')
    const base = {
      type: 'directory' as const,
      projects: [],
      chats: [],
      workHandoffs: [],
      runningTurns: {},
      subagents: [],
      nativeSubagents: [],
      backgroundChatIds: [],
      backgroundWork: {},
    }
    const first = JSON.parse(channel.payload(socket, base))
    expect(first.type).toBe('directory')
    const second = JSON.parse(channel.payload(socket, { ...base }))
    expect(second.type).toBe('directory_patch')
    expect(second.chats.changed).toEqual([])
  })

  it('uses bounded tail queries for sessionIsOverCeiling and resumed catchUpFor on large transcripts', async () => {
    const dir = makeTempDir('manor-opt-tail-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Large resumed', memberIds: [], mode: 'single' })

      // Append > 250 events so loadNewestThread(200) has `more: true` and exceeds the tail window.
      let seededThroughEventId = ''
      for (let i = 0; i < 90; i += 1) {
        const turnId = `t_${i}`
        await store.appendEvent(chat.id, { type: 'user_message', text: `Turn ${i}`, mentions: [] })
        await store.appendEvent(chat.id, { type: 'agent_message', turnId, agentId: agent!.id, messageId: `m_${i}`, text: `Reply ${i}` })
        const res = await store.appendEvent(chat.id, { type: 'turn_result', turnId, agentId: agent!.id })
        if (i === 88) seededThroughEventId = res.id
      }
      await store.appendEvent(chat.id, { type: 'user_message', text: 'Latest question', mentions: [] })

      store.close()
      const cold = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: false })
      try {
        const loadEventsSpy = vi.spyOn(cold, 'loadEvents')
        const turnContext = createTurnContext({ store: cold, agents: () => [agent!] })
        const room = await cold.getChat(chat.id)

        const over = await turnContext.sessionIsOverCeiling(
          chat.id,
          room,
          { sessionId: 'sess_1', driver: agent!.driver, seededThroughEventId },
          { agentId: agent!.id, driver: agent!.driver, model: agent!.model },
          true,
        )
        expect(over).toBe(false)
        expect(loadEventsSpy).not.toHaveBeenCalled()

        const prepared = await turnContext.prepareAttempt({
          chatId: chat.id,
          agentId: agent!.id,
          driver: agent!.driver,
          sessionId: 'sess_1',
          room,
          cwd: dir,
        })
        expect(prepared.isFullCatchUp).toBe(false)
        expect(prepared.catchUp).toHaveLength(1)
        expect(prepared.catchUp[0]?.type === 'user_message' && prepared.catchUp[0].text).toBe('Latest question')
        expect(loadEventsSpy).not.toHaveBeenCalled()

        // Verify loadEventsAfter returns undefined for an unknown cursor (triggering safe fallback).
        expect(await cold.loadEventsAfter(chat.id, 'evt_missing')).toBeUndefined()
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })

  it('reads one step further back when the last turn alone fills the first window', async () => {
    const dir = makeTempDir('manor-opt-tools-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Tool heavy', memberIds: [], mode: 'single' })
      for (let turn = 0; turn < 4; turn += 1) {
        const turnId = `t_${turn}`
        await store.appendEvent(chat.id, { type: 'user_message', text: `Turn ${turn}`, mentions: [] })
        for (let call = 0; call < 120; call += 1) {
          await store.appendEvent(chat.id, { type: 'tool_use', turnId, agentId: agent!.id, toolCallId: `c_${turn}_${call}`, tool: 'Read', subject: 'a.ts' })
          // Accepted while that turn worked and never answered, so the next one has to hear it.
          if (turn === 3 && call === 5) await store.appendEvent(chat.id, { type: 'user_message', text: 'Early addition', mentions: [], dispatchState: 'started' })
          await store.appendEvent(chat.id, { type: 'tool_result', turnId, agentId: agent!.id, toolCallId: `c_${turn}_${call}`, outcome: 'success' })
        }
        await store.appendEvent(chat.id, { type: 'turn_result', turnId, agentId: agent!.id })
      }
      await store.appendEvent(chat.id, { type: 'user_message', text: 'Latest question', mentions: [] })
      const prepare = async (from: typeof store) => createTurnContext({ store: from, agents: () => [agent!] }).prepareAttempt({
        chatId: chat.id, agentId: agent!.id, driver: agent!.driver, sessionId: 'sess_1', room: await from.getChat(chat.id), cwd: dir,
      })
      const loadEvents = vi.spyOn(store, 'loadEvents')
      const tail = await prepare(store)
      expect(loadEvents).not.toHaveBeenCalled()
      const whole = await store.loadEvents(chat.id)
      const all = await prepare({ ...store, loadNewestThread: async (id: string, limit: number) => ({ ...await store.loadNewestThread(id, limit), events: whole, more: false }) })
      expect(tail).toEqual(all)
      expect(tail.catchUp.map((event) => event.type === 'user_message' && event.text)).toEqual(['Early addition', 'Latest question'])
    } finally {
      store.close()
    }
  })

  it('keeps the older turn result as the resume cursor when only a legacy message is in the window', async () => {
    const dir = makeTempDir('manor-opt-cursor-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Long gap', memberIds: [], mode: 'single' })
      await store.appendEvent(chat.id, { type: 'user_message', text: 'Start', mentions: [] })
      await store.appendEvent(chat.id, { type: 'turn_result', turnId: 't_0', agentId: agent!.id })
      for (let i = 0; i < 220; i += 1) await store.appendEvent(chat.id, { type: 'user_message', text: `Line ${i}`, mentions: [] })
      await store.appendEvent(chat.id, { type: 'agent_message', turnId: 't_sent', agentId: agent!.id, text: 'Sent' })
      await store.appendEvent(chat.id, { type: 'user_message', text: 'Latest question', mentions: [] })
      const prepared = await createTurnContext({ store, agents: () => [agent!] }).prepareAttempt({
        chatId: chat.id, agentId: agent!.id, driver: agent!.driver, sessionId: 'sess_1', room: await store.getChat(chat.id), cwd: dir,
      })
      expect(prepared.catchUp).toHaveLength(222)
    } finally {
      store.close()
    }
  })

  it('patches a single event without full transcript loads and keeps usage/image metadata intact', async () => {
    const dir = makeTempDir('manor-opt-patch-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Patch test', memberIds: [], mode: 'single' })
      const imgUser = await store.appendEvent(chat.id, {
        type: 'user_message',
        text: 'With pic',
        mentions: [],
        images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,AA==' }],
        dispatchState: 'pending',
      })
      const turnRes = await store.appendEvent(chat.id, {
        type: 'turn_result',
        turnId: 't_1',
        agentId: agent!.id,
        usage: { inputTokens: 100, outputTokens: 25 },
      })
      store.close()

      const cold = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: false })
      try {
        // Patching dispatchState must NOT wipe metadata.userImageRefs.
        const patchedUser = await cold.patchEvent(chat.id, imgUser.id, (ev) =>
          ev.type === 'user_message' ? { ...ev, dispatchState: 'completed' } : undefined)
        expect(patchedUser?.type === 'user_message' && patchedUser.dispatchState).toBe('completed')
        expect(await cold.loadUserImageRefs(chat.id)).toEqual([{ eventId: imgUser.id, count: 1 }])

        // Patching turn_result without changing usage must NOT wipe metadata.usage.
        await cold.patchEvent(chat.id, turnRes.id, (ev) =>
          ev.type === 'turn_result' ? { ...ev, memoryTrace: { reads: [], summary: { status: 'not_read', derivation: 'none' } } } : undefined)
        expect(await cold.loadChatUsage(chat.id)).toEqual({ [agent!.id]: { inputTokens: 100, outputTokens: 25 } })

        // Actually changing usage invalidates and recomputes cleanly.
        await cold.patchEvent(chat.id, turnRes.id, (ev) =>
          ev.type === 'turn_result' ? { ...ev, usage: { inputTokens: 200, outputTokens: 50 } } : undefined)
        expect(await cold.loadChatUsage(chat.id)).toEqual({ [agent!.id]: { inputTokens: 200, outputTokens: 50 } })

        // Verify metadata still holds userImageRefs directly in SQLite (was never deleted).
        const metaRow = cold.db.prepare("SELECT value FROM records WHERE collection = 'transcriptMetadata' AND key = ?").get(chat.id) as { value: string }
        expect(JSON.parse(metaRow.value).userImageRefs).toEqual([{ eventId: imgUser.id, count: 1 }])
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })

  it('streams newestStretch in one pass even when an active turn has no durable events yet or spans past budget', async () => {
    const dir = makeTempDir('manor-opt-stretch-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Stretch test', memberIds: [], mode: 'single' })
      const chunk = 'x'.repeat(2_000)
      for (let i = 0; i < 60; i += 1) {
        await store.appendEvent(chat.id, { type: 'user_message', text: `Turn ${i}`, mentions: [] })
        await store.appendEvent(chat.id, { type: 'agent_message', turnId: `t_${i}`, agentId: agent!.id, text: chunk })
      }
      store.close()

      const cold = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: false })
      try {
        // Brand-new active turn with 0 durable events stops at budget + user_message boundary.
        const freshTurn = await cold.loadNewestStretch(chat.id, 20_000, 100_000, 'turn_not_written_yet')
        expect(freshTurn.more).toBe(true)
        expect(freshTurn.events.length).toBeLessThan(30)
        expect(freshTurn.events[0]?.type).toBe('user_message')

        // Active turn that spans past budget pulls all of its own events plus its opening user message.
        await cold.appendEvent(chat.id, { type: 'user_message', text: 'Big live turn', mentions: [] })
        const firstLive = await cold.appendEvent(chat.id, { type: 'agent_message', turnId: 't_live', agentId: agent!.id, text: chunk })
        for (let i = 0; i < 15; i += 1) {
          await cold.appendEvent(chat.id, { type: 'agent_message', turnId: 't_live', agentId: agent!.id, text: chunk })
        }
        const liveStretch = await cold.loadNewestStretch(chat.id, 10_000, 200_000, 't_live')
        expect(liveStretch.events.some((ev) => ev.id === firstLive.id)).toBe(true)
        expect(liveStretch.events[0]?.type).toBe('user_message')

        // beforeStretch streams older events strictly before the newest stretch's first event.
        const older = await cold.loadBeforeStretch(chat.id, liveStretch.events[0]!.id, 20_000, 100_000)
        expect(older).toBeDefined()
        expect(older!.more).toBe(true)
        expect(older!.events[0]?.type).toBe('user_message')
        expect(older!.events.some((ev) => ev.id === liveStretch.events[0]!.id)).toBe(false)
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })

  it('never drops the opening of an active turn across steering messages, cold reopens, or post-reopen appends', async () => {
    const dir = makeTempDir('manor-opt-active-turn-')
    const dbPath = path.join(dir, 'manor.sqlite')
    const store = createSqliteStore({ filename: dbPath, seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Steered live turn', memberIds: [], mode: 'single' })
      const chunk = 's'.repeat(2_000)
      for (let i = 0; i < 20; i += 1) {
        await store.appendEvent(chat.id, { type: 'user_message', text: `History ${i}`, mentions: [] })
        await store.appendEvent(chat.id, { type: 'agent_message', turnId: `t_hist_${i}`, agentId: agent!.id, text: chunk })
      }

      // Active turn starts, user steers mid-turn (interleaved user_message without turnId),
      // then the same turn writes well over `budget` bytes.
      const openingUser = await store.appendEvent(chat.id, { type: 'user_message', text: 'Opening prompt', mentions: [] })
      const firstLive = await store.appendEvent(chat.id, { type: 'agent_message', turnId: 't_steered', agentId: agent!.id, text: chunk })
      await store.appendEvent(chat.id, { type: 'user_message', text: 'Steer mid-turn', mentions: [] })
      for (let i = 0; i < 12; i += 1) {
        await store.appendEvent(chat.id, { type: 'agent_message', turnId: 't_steered', agentId: agent!.id, text: chunk })
      }

      // 1. Very first read on the writer store (no prior noticeOutsideWrites call).
      const warm = await store.loadNewestStretch(chat.id, 10_000, 200_000, 't_steered')
      expect(warm.events[0]?.id).toBe(openingUser.id)
      expect(warm.events.some((ev) => ev.id === firstLive.id)).toBe(true)

      // 2. Active turn whose only durable event sits behind > budget bytes of another turn.
      const otherTurnOpening = await store.appendEvent(chat.id, { type: 'user_message', text: 'Other prompt', mentions: [] })
      const buriedLive = await store.appendEvent(chat.id, { type: 'agent_message', turnId: 't_buried', agentId: agent!.id, text: chunk })
      for (let i = 0; i < 12; i += 1) {
        await store.appendEvent(chat.id, { type: 'user_message', text: `Later ${i}`, mentions: [] })
        await store.appendEvent(chat.id, { type: 'agent_message', turnId: `t_later_${i}`, agentId: agent!.id, text: chunk })
      }
      store.close()

      // 3. Cold reopen + appending another event for `t_steered` before reading must not poison first seq.
      const cold = createSqliteStore({ filename: dbPath, seed: false })
      try {
        await cold.appendEvent(chat.id, { type: 'agent_message', turnId: 't_steered', agentId: agent!.id, text: chunk })
        const afterReopen = await cold.loadNewestStretch(chat.id, 10_000, 400_000, 't_steered')
        expect(afterReopen.events[0]?.id).toBe(openingUser.id)
        expect(afterReopen.events.some((ev) => ev.id === firstLive.id)).toBe(true)

        const buriedStretch = await cold.loadNewestStretch(chat.id, 10_000, 400_000, 't_buried')
        expect(buriedStretch.events[0]?.id).toBe(otherTurnOpening.id)
        expect(buriedStretch.events.some((ev) => ev.id === buriedLive.id)).toBe(true)
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })

  it('serves held-thread reopens and reconnect continuations without full transcript loads', async () => {
    const dir = makeTempDir('manor-opt-reopen-')
    const store = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: true })
    try {
      const [project] = await store.listProjects()
      const [agent] = await store.loadRoster()
      const chat = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Reopen test', memberIds: [], mode: 'single' })
      const chunk = 'r'.repeat(2_000)
      const ids: string[] = []
      for (let i = 0; i < 40; i += 1) {
        const u = await store.appendEvent(chat.id, { type: 'user_message', text: `Turn ${i}`, mentions: [] })
        const a = await store.appendEvent(chat.id, { type: 'agent_message', turnId: `t_${i}`, agentId: agent!.id, text: chunk })
        ids.push(u.id, a.id)
      }
      store.close()

      const cold = createSqliteStore({ filename: path.join(dir, 'manor.sqlite'), seed: false })
      try {
        const loadEventsSpy = vi.spyOn(cold, 'loadEvents')
        const loadThreadSpy = vi.spyOn(cold, 'loadThread')
        const notedRefs: { eventId: string; count: number }[][] = []
        const chatModule = new ChatModule({
          store: cold,
          agents: () => [agent!],
          orchestrator: {
            activeChatIds: () => [],
            activeGroupRouterThreadIds: () => [],
            activeTurn: () => undefined,
            overrides: async () => ({}),
            setOverride: async () => {},
            stop: () => {},
            stopBackgroundWork: async () => false,
            submitUserMessage: async () => {},
            usage: (id) => cold.loadChatUsage(id),
          },
          broadcast: () => {},
          broadcastDirectory: async () => {},
          noteThread: () => {},
          noteUserImageRefs: (_id, refs) => { notedRefs.push([...refs]) },
        })

        // 1. Fresh open gets newest stretch + sync.
        let snap1: ServerMessage | undefined
        await chatModule.handle({ type: 'open_chat', chatId: chat.id, newestFirst: true }, (msg) => { snap1 = msg }, () => {})
        expect(snap1?.type).toBe('snapshot')
        if (snap1?.type !== 'snapshot') throw new Error('expected snapshot')
        const firstId = snap1.events[0]!.id
        const lastId = snap1.events.at(-1)!.id
        const count = snap1.events.length
        const sync1 = snap1.sync!

        // Rewrite one event inside the held range and append one new event after it.
        const patchedTarget = snap1.events[0]!
        await cold.patchEvent(chat.id, patchedTarget.id, (ev) =>
          ev.type === 'user_message' ? { ...ev, dispatchState: 'completed' } : undefined)
        const appended = await cold.appendEvent(chat.id, { type: 'user_message', text: 'Brand new tail', mentions: [] })

        // 2. Held reopen with `after`, `count`, `from`, `sync`: returns ONLY new tail + replaced event.
        let snap2: ServerMessage | undefined
        await chatModule.handle({
          type: 'open_chat',
          chatId: chat.id,
          newestFirst: true,
          after: lastId,
          count,
          ...(snap1.older ? { from: firstId } : {}),
          sync: sync1,
        }, (msg) => { snap2 = msg }, () => {})
        expect(snap2?.type).toBe('snapshot')
        if (snap2?.type !== 'snapshot') throw new Error('expected snapshot')
        expect(snap2.after).toBe(lastId)
        expect(snap2.events.map((e) => e.id)).toEqual([appended.id])
        expect(snap2.replaced?.map((e) => e.id)).toEqual([patchedTarget.id])
        expect(snap2.older).toBe(snap1.older)

        // 3. Stale sync falls back cleanly to newestStretch (still no full transcript load!).
        let snap3: ServerMessage | undefined
        await chatModule.handle({
          type: 'open_chat',
          chatId: chat.id,
          newestFirst: true,
          after: lastId,
          count,
          sync: { epoch: 'old-process', rev: 0 },
        }, (msg) => { snap3 = msg }, () => {})
        expect(snap3?.type).toBe('snapshot')
        if (snap3?.type !== 'snapshot') throw new Error('expected snapshot')
        expect(snap3.after).toBeUndefined()
        expect(snap3.events.at(-1)?.id).toBe(appended.id)

        expect(loadEventsSpy).not.toHaveBeenCalled()
        expect(loadThreadSpy).not.toHaveBeenCalled()
      } finally {
        cold.close()
      }
    } finally {
      try { store.close() } catch { /* already closed */ }
    }
  })
})

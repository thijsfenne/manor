/**
 * Self-contained Manor performance benchmark. Runs exclusively against ephemeral
 * temp directories (SQLite DB + synthetic git repo), never touching the live app
 * or the working copy's git object store.
 *
 * Usage:
 *   pnpm bench:perf          # print median timings and memory bounds
 *   pnpm bench:perf:check    # also enforce regression ceilings (exit 1 on breach)
 *   pnpm bench:perf --search <file.db> <vault>   # only search, on what seed-bench-search.ts made
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ServerMessage } from '@manor/contracts'
import { createSqliteStore } from '../apps/server/src/stores/sqliteStore.ts'
import { ChatModule } from '../apps/server/src/chatModule.ts'
import { SearchModule } from '../apps/server/src/searchModule.ts'
import { openVault } from '../apps/server/src/vault.ts'
import { captureTurnTree } from '../apps/server/src/turnFileSnapshots.ts'
import { rankSearchResults } from '../packages/client-runtime/src/searchRanking.ts'
import { parseServerMessage, withMediaOrigin } from '../packages/client-runtime/src/connection.ts'
import { createWorkspaceStore } from '../packages/client-runtime/src/quietState.ts'
import {
  MAX_MOBILE_DORMANT_BYTES,
  bindWorkspaceConnection,
  configureDormantLimits,
  estimateThreadBytes,
  evictDormantThreads,
} from '../packages/client-runtime/src/threadEviction.ts'
import { rowsOf } from '../packages/client-runtime/src/transcriptState.ts'
import { askChildThread, selectChat, setViewedChats } from '../packages/client-runtime/src/workspaceActions.ts'
import { emptyWorkspace, reduce } from '../packages/client-runtime/src/workspaceState.ts'
import { StreamingMarkdown } from '../apps/web/src/streamingMarkdown.ts'

const CHECK = process.argv.includes('--check')

interface BenchRow {
  name: string
  medMs: number
  budgetMs?: number
  status: 'ok' | 'SLOW'
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

function bench(name: string, iterations: number, budgetMs: number | undefined, fn: () => void): BenchRow {
  fn()
  const times: number[] = []
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now()
    fn()
    times.push(performance.now() - start)
  }
  const medMs = Number(median(times).toFixed(2))
  return { name, medMs, ...(budgetMs === undefined ? {} : { budgetMs }), status: budgetMs !== undefined && medMs > budgetMs ? 'SLOW' : 'ok' }
}

async function benchAsync(name: string, iterations: number, budgetMs: number | undefined, fn: () => Promise<void>): Promise<BenchRow> {
  await fn()
  const times: number[] = []
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now()
    await fn()
    times.push(performance.now() - start)
  }
  const medMs = Number(median(times).toFixed(2))
  return { name, medMs, ...(budgetMs === undefined ? {} : { budgetMs }), status: budgetMs !== undefined && medMs > budgetMs ? 'SLOW' : 'ok' }
}

function createTempGitRepo(root: string): string {
  const repo = path.join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Bench',
    GIT_AUTHOR_EMAIL: 'bench@example.invalid',
    GIT_COMMITTER_NAME: 'Bench',
    GIT_COMMITTER_EMAIL: 'bench@example.invalid',
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'ignore' })
  git('init', '-q')
  for (let d = 0; d < 10; d += 1) {
    const sub = path.join(repo, `pkg_${d}`)
    mkdirSync(sub, { recursive: true })
    for (let f = 0; f < 25; f += 1) {
      writeFileSync(path.join(sub, `file_${f}.ts`), `export const v_${d}_${f} = ${d * 100 + f}\n`)
    }
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'seed')
  writeFileSync(path.join(repo, 'pkg_0', 'file_0.ts'), 'export const v_0_0 = 999\n')
  return repo
}

/** From one letter to a phrase, common to absent: what a search sees while a query is typed. */
const SEARCH_QUERIES = ['s', 'se', 'session', 'cafe', 'session project', 'memory design notes', 'the de and', 'quarterly', 'zeppelin quarterly', 'nothingmatchesthis']

/**
 * Global search and find in thread on the server, plus the palette's ranking. `block` is the
 * longest stretch the event loop stood still, `same` a hash of the results, to compare builds.
 */
async function searchBench(file: string, vaultDir: string) {
  // Links resolved: opening a store can write to it, so it is never a live one, nor a real vault.
  for (const target of [file, vaultDir]) {
    if (!realpathSync(target).startsWith(`${realpathSync('/tmp')}/`)) throw new Error('The database and the vault must be under /tmp')
  }
  const store = createSqliteStore({ filename: file })
  const opened = await openVault(vaultDir)
  if (!opened.ok) throw new Error(opened.message)
  const chats = await store.listChats()
  const chatIds = chats.filter((chat) => chat.kind !== 'side' && chat.kind !== 'subagent').map((chat) => chat.id)
  const listed = chats.map((chat) => ({ chatId: chat.id, title: chat.title, projectName: 'Archive', lastMessageAt: chat.lastMessageAt }))
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 10)
  const timed = async (run: () => unknown) => {
    let last = performance.now()
    let block = 0
    let on = true
    const beat = () => { const now = performance.now(); block = Math.max(block, now - last); last = now; if (on) setImmediate(beat) }
    setImmediate(beat)
    await new Promise((done) => setImmediate(done))
    const start = performance.now()
    const value = await run()
    const ms = performance.now() - start
    await new Promise((done) => setImmediate(done))
    on = false
    return { value, ms, block }
  }
  const search = async (module: SearchModule, query: string) => {
    let answer: Extract<ServerMessage, { type: 'search_results' }> | undefined
    await module.handle({ type: 'search', requestId: 'r', query }, (message) => { if (message.type === 'search_results') answer = message })
    return answer!
  }
  const ms = (values: number[]) => Number(median(values).toFixed(1))
  const longest = `search_chat_0`
  const module = new SearchModule({ store, vault: opened.vault })
  const cold = await timed(() => search(module, 'session'))
  console.log(JSON.stringify({ firstSearchMs: ms([cold.ms]), block: ms([cold.block]), chats: chats.length, searchedChats: chatIds.length }))
  const list = await Promise.all([1, 2, 3].map(() => timed(() => store.listChats())))
  console.log(JSON.stringify({ listChatsMs: ms(list.map((run) => run.ms)) }))
  const rows = []
  for (const query of SEARCH_QUERIES) {
    const all = []; const messages = []; const find = []; const rank = []
    for (let run = 0; run < 5; run += 1) {
      all.push(await timed(() => search(module, query)))
      messages.push(await timed(() => store.searchMessages(query, { chatIds, perChat: 2, limit: 40 })))
      find.push(await timed(() => store.findInChat(longest, query, 1000)))
      const answer = all[0]!.value as Awaited<ReturnType<typeof search>>
      rank.push(await timed(() => rankSearchResults(query, { chats: listed, messages: answer.messages, notes: answer.notes, reminders: [], lists: [] })))
    }
    rows.push({
      query, search: ms(all.map((run) => run.ms)), block: ms(all.map((run) => run.block)), messages: ms(messages.map((run) => run.ms)),
      findInChat: ms(find.map((run) => run.ms)), rank: ms(rank.map((run) => run.ms)),
      same: hash([all[0]!.value, find[0]!.value, rank[0]!.value]),
    })
  }
  console.table(rows)
  store.close()
}

async function main() {
  const at = process.argv.indexOf('--search')
  if (at !== -1) return searchBench(process.argv[at + 1]!, process.argv[at + 2]!)
  const dir = mkdtempSync(path.join(tmpdir(), 'manor-perf-bench-'))
  const dbPath = path.join(dir, 'bench.sqlite')
  try {
    const store = createSqliteStore({ filename: dbPath, seed: true })
    const project = await store.createProject('BenchProject')
    for (let i = 0; i < 100; i += 1) {
      const c = await store.createChat({ kind: 'project', projectId: project.id, title: `Chat ${i}` })
      await store.appendEvent(c.id, { type: 'user_message', text: `Hello ${i}`, mentions: [] })
      await store.appendEvent(c.id, { type: 'agent_message', agentId: 'smith', turnId: `t_${i}`, text: `Reply ${i} with words for search`, usage: { inputTokens: 100, outputTokens: 50 } })
    }

    const big = await store.createChat({ kind: 'project', projectId: project.id, title: 'Big Thread' })
    const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(35)
    store.db.exec('BEGIN IMMEDIATE')
    const insertStmt = store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
    let evNum = 0
    let lastUserEventId = ''
    for (let turn = 0; turn < 1000; turn += 1) {
      evNum += 1
      const userId = `evt_${evNum}`
      lastUserEventId = userId
      insertStmt.run(big.id, userId, JSON.stringify({
        id: userId, ts: 1700000000000 + evNum * 1000, type: 'user_message',
        text: `User turn ${turn}: check performance of search and sqlite`, mentions: [],
        ...(turn % 50 === 0 ? { images: [{ name: `pic_${turn}.png`, dataUrl: 'data:image/png;base64,AA==' }] } : {}),
        ...(turn === 999 ? { dispatchState: 'pending' } : { dispatchState: 'completed' }),
      }))
      for (let step = 0; step < 7; step += 1) {
        evNum += 1
        const stepId = `evt_${evNum}`
        insertStmt.run(big.id, stepId, JSON.stringify({
          id: stepId, ts: 1700000000000 + evNum * 1000, type: 'tool_use',
          agentId: 'smith', turnId: `turn_${turn}`, toolCallId: `call_${turn}_${step}`,
          tool: 'Read', detail: `apps/server/src/file_${step}.ts ${filler}`,
          status: 'done',
        }))
      }
      evNum += 1
      const replyId = `evt_${evNum}`
      insertStmt.run(big.id, replyId, JSON.stringify({
        id: replyId, ts: 1700000000000 + evNum * 1000, type: 'agent_message',
        agentId: 'smith', turnId: `turn_${turn}`, messageId: `msg_${turn}`,
        text: `Assistant reply ${turn}.\n\n${filler}`,
        usage: { inputTokens: 1200, outputTokens: 300 },
      }))
      evNum += 1
      const resId = `evt_${evNum}`
      insertStmt.run(big.id, resId, JSON.stringify({
        id: resId, ts: 1700000000000 + evNum * 1000, type: 'turn_result',
        agentId: 'smith', turnId: `turn_${turn}`, ok: true, durationMs: 1200,
        usage: { inputTokens: 1200, outputTokens: 300 },
      }))
    }
    store.db.exec('COMMIT')

    const sizeRow = store.db.prepare('SELECT count(*) AS cnt, sum(length(payload)) AS bytes FROM events WHERE chat_id = ?').get(big.id) as { cnt: number; bytes: number }
    console.log(`Seeded big chat: ${sizeRow.cnt} events, ${(sizeRow.bytes / (1024 * 1024)).toFixed(2)} MB JSON (101 chats total)`)

    const rows: BenchRow[] = []

    rows.push(await benchAsync('server.patchEvent (big uncached chat)', 5, 5, async () => {
      await store.patchEvent(big.id, lastUserEventId, (ev) =>
        ev.type === 'user_message' ? { ...ev, dispatchState: 'started' } : undefined)
    }))

    rows.push(await benchAsync('server.loadUserImageRefs after replace', 5, 5, async () => {
      await store.patchEvent(big.id, lastUserEventId, (ev) =>
        ev.type === 'user_message' ? { ...ev, dispatchState: 'completed' } : undefined)
      await store.loadUserImageRefs(big.id)
    }))

    let activeTurn: { turnId: string; agentId: string; startedAt: number; messages: [] } | undefined
    const chatModule = new ChatModule({
      store,
      agents: () => [],
      orchestrator: {
        activeChatIds: () => [],
        activeGroupRouterThreadIds: () => [],
        activeTurn: () => activeTurn,
        overrides: async () => ({}),
        setOverride: async () => {},
        stop: () => {},
        stopBackgroundWork: async () => false,
        submitUserMessage: async () => {},
        usage: (id) => store.loadChatUsage(id),
      },
      broadcast: () => {},
      broadcastDirectory: async () => {},
      noteThread: () => {},
      noteUserImageRefs: () => {},
    })

    let newestSnapshotMsg: ServerMessage | undefined
    rows.push(await benchAsync('server.snapshot newestFirst IDLE', 5, 10, async () => {
      await chatModule.handle({ type: 'open_chat', chatId: big.id, newestFirst: true }, (msg) => { newestSnapshotMsg = msg }, () => {})
    }))

    activeTurn = { turnId: 'turn_brand_new_no_events_yet', agentId: 'smith', startedAt: Date.now(), messages: [] }
    rows.push(await benchAsync('server.snapshot newestFirst ACTIVE TURN', 5, 10, async () => {
      await chatModule.handle({ type: 'open_chat', chatId: big.id, newestFirst: true }, () => {}, () => {})
    }))
    activeTurn = undefined

    if (newestSnapshotMsg?.type !== 'snapshot') throw new Error('expected snapshot')
    const snapFirstId = newestSnapshotMsg.events[0]!.id
    const snapLastId = newestSnapshotMsg.events.at(-1)!.id
    const snapCount = newestSnapshotMsg.events.length
    const snapSync = newestSnapshotMsg.sync!

    rows.push(await benchAsync('server.snapshot held reopen (after+sync)', 5, 5, async () => {
      await chatModule.handle({
        type: 'open_chat',
        chatId: big.id,
        newestFirst: true,
        after: snapLastId,
        count: snapCount,
        ...(newestSnapshotMsg!.type === 'snapshot' && newestSnapshotMsg!.older ? { from: snapFirstId } : {}),
        sync: snapSync,
      }, () => {}, () => {})
    }))

    let olderMsg: ServerMessage | undefined
    rows.push(await benchAsync('server.olderEvents 2MB stretch', 5, 25, async () => {
      await chatModule.handle({ type: 'load_older', chatId: big.id, before: snapFirstId }, (msg) => { olderMsg = msg }, () => {})
    }))

    rows.push(await benchAsync('server.listChats (101 chats)', 10, 10, async () => {
      await store.listChats()
    }))

    const chatIds = (await store.listChats()).map((c) => c.id)
    rows.push(await benchAsync('server.searchMessages FTS', 10, 15, async () => {
      await store.searchMessages('performance search', { chatIds, perChat: 2, limit: 40 })
    }))

    const tempRepo = createTempGitRepo(dir)
    rows.push(await benchAsync('server.captureTurnTree (isolated 250-file repo)', 5, 250, async () => {
      await captureTurnTree(tempRepo)
    }))

    const snapJson = JSON.stringify(newestSnapshotMsg)
    const olderJson = JSON.stringify(olderMsg)
    const deltaJson = JSON.stringify({ type: 'delta', chatId: big.id, turnId: 't1', agentId: 'smith', messageId: 'm1', text: 'hello world ' })
    rows.push(bench('client.parseServerMessage snapshot (~512KB)', 10, 15, () => {
      parseServerMessage(snapJson)
    }))
    rows.push(bench('client.parseServerMessage older_events (~2MB)', 5, 40, () => {
      parseServerMessage(olderJson)
    }))
    rows.push(bench('client.withMediaOrigin older_events (~2MB)', 10, 5, () => {
      withMediaOrigin(olderMsg!, 'ws://127.0.0.1:43179/ws')
    }))
    rows.push(bench('client.parseServerMessage 1000 deltas', 5, 10, () => {
      for (let i = 0; i < 1000; i += 1) parseServerMessage(deltaJson)
    }))

    const allBigEvents = await store.loadEvents(big.id)
    let ws = selectChat(emptyWorkspace, big.id)
    ws = reduce(ws, { type: 'snapshot', chatId: big.id, events: [...allBigEvents], usage: {} })
    const bigThread = ws.threads[big.id]!
    rows.push(bench('client.rowsOf cold (10k events)', 3, 60, () => {
      rowsOf({ ...bigThread, events: [...bigThread.events] })
    }))
    const wsDelta = reduce(ws, { type: 'delta', chatId: big.id, turnId: 'turn_new', agentId: 'smith', messageId: 'm1', text: 'hello' })
    rowsOf(wsDelta.threads[big.id]!)
    rows.push(bench('client.rowsOf warm on streaming delta', 10, 5, () => {
      const next = reduce(wsDelta, { type: 'delta', chatId: big.id, turnId: 'turn_new', agentId: 'smith', messageId: 'm1', text: ' world' })
      rowsOf(next.threads[big.id]!)
    }))
    rows.push(bench('client.reduce 500 deltas + bindConnection', 3, 15, () => {
      const qstore = createWorkspaceStore(wsDelta)
      const unbind = bindWorkspaceConnection(qstore, { forget: () => {}, setActiveFills: () => {} })
      for (let i = 0; i < 500; i += 1) {
        qstore.update((s) => reduce(s, { type: 'delta', chatId: big.id, turnId: 'turn_new', agentId: 'smith', messageId: 'm1', text: 'x' }))
      }
      unbind()
    }))

    const longMd = Array.from({ length: 40 }, (_, i) => `## Section ${i}\n\nParagraph with **bold**, \`code\`, and [link](https://example.com/${i}).\n\n- Item A ${i}\n- Item B ${i}\n- Item C ${i}\n\n\`\`\`ts\nconst x${i} = ${i}\n\`\`\`\n`).join('\n')
    rows.push(bench('web.StreamingMarkdown (5.7KB mixed, 50c)', 3, 40, () => {
      const sm = new StreamingMarkdown()
      for (let pos = 50; pos <= longMd.length; pos += 50) sm.update(longMd.slice(0, pos))
    }))
    const codeMd = 'Implementation:\n\n```ts\n' + Array.from({ length: 120 }, (_, i) => `export function step${i}(value: number): number { return value * ${i} + 1 }`).join('\n') + '\n```\n\nDone.'
    rows.push(bench('web.StreamingMarkdown (8.5KB code, 50c)', 3, 10, () => {
      const sm = new StreamingMarkdown()
      for (let pos = 50; pos <= codeMd.length; pos += 50) sm.update(codeMd.slice(0, pos))
    }))

    // Memory check 1: 10 opened-then-closed 5MB subagents must NOT accumulate in client RAM.
    let memState = selectChat(emptyWorkspace, 'root')
    memState = reduce(memState, { type: 'snapshot', chatId: 'root', events: [{ id: 'e0', ts: 1, type: 'user_message', text: 'root', mentions: [] }], usage: {} })
    const fiveMb = 's'.repeat(2.5 * 1024 * 1024)
    for (let i = 0; i < 10; i += 1) {
      const childId = `sub_${i}`
      memState = setViewedChats(askChildThread(memState, childId, 'root'), ['root', childId])
      memState = reduce(memState, { type: 'snapshot', chatId: childId, events: [{ id: `se_${i}`, ts: i + 1, type: 'user_message', text: fiveMb, mentions: [] }], usage: {} })
      memState = setViewedChats(memState, ['root'])
    }
    const desktopSubagentDormantMb = Number((Object.entries(memState.threads)
      .filter(([id]) => id !== 'root')
      .reduce((sum, [, t]) => sum + estimateThreadBytes(t), 0) / (1024 * 1024)).toFixed(2))

    // Memory check 2: Mobile 4 MB dormant cap must reclaim any >4 MB dormant thread immediately.
    let mobileDormantMb = 0
    try {
      configureDormantLimits({ maxBytes: MAX_MOBILE_DORMANT_BYTES, maxSingleBytes: MAX_MOBILE_DORMANT_BYTES })
      let mState = selectChat(emptyWorkspace, 'big_mobile')
      mState = reduce(mState, { type: 'snapshot', chatId: 'big_mobile', events: [{ id: 'm1', ts: 1, type: 'user_message', text: fiveMb, mentions: [] }], usage: {} })
      mState = selectChat(mState, 'small_mobile')
      mState = reduce(mState, { type: 'snapshot', chatId: 'small_mobile', events: [{ id: 'm2', ts: 2, type: 'user_message', text: 'hi', mentions: [] }], usage: {} })
      mState = evictDormantThreads(mState)
      mobileDormantMb = Number((Object.entries(mState.threads)
        .filter(([id]) => id !== 'small_mobile')
        .reduce((sum, [, t]) => sum + estimateThreadBytes(t), 0) / (1024 * 1024)).toFixed(2))
    } finally {
      configureDormantLimits({})
    }

    const heapMb = Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1))
    console.table(rows)
    console.log(JSON.stringify({
      memoryChecks: {
        closedTen5MbSubagentsRetainedMb: desktopSubagentDormantMb,
        mobileDormantAfter5MbSwitchMb: mobileDormantMb,
        processHeapUsedMb: heapMb,
      },
    }))

    const breaches = rows.filter((r) => r.status === 'SLOW')
    if (desktopSubagentDormantMb > 12) breaches.push({ name: 'memory.closedSubagentsRetainedMb', medMs: desktopSubagentDormantMb, budgetMs: 12, status: 'SLOW' })
    if (mobileDormantMb > 4) breaches.push({ name: 'memory.mobileDormantMb', medMs: mobileDormantMb, budgetMs: 4, status: 'SLOW' })
    store.close()
    if (CHECK && breaches.length > 0) {
      console.error('Performance budget exceeded:', breaches)
      process.exitCode = 1
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main()

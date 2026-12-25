import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Chat, ThreadEvent, WorkHandoff } from '@manor/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hydrateNotes } from '../src/noteMarkers.js'
import { loadNotesEvidence, reconcileNotes, sourceNote } from '../src/projectNotes.js'
import { threadSessions } from '../src/projectThreads.js'
import type { Store } from '../src/store.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { SqliteRecords } from '../src/stores/sqliteDatabase.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { autoBranchName } from '../src/worktree.js'

const NOW = Date.UTC(2026, 9, 17)
const THREADS = ['thread-a', 'thread-b', 'thread-c']
type House = Store & { db: DatabaseSync }

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function stores(): { memory: House; file: House } {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-project-reads-'))
  const file = createSqliteStore({ filename: path.join(directory, 'manor.db'), seed: true })
  cleanups.push(() => { file.close(); rmSync(directory, { recursive: true, force: true }) })
  return { memory: createMemoryStore() as House, file }
}

/** Ids that sort in another order than they were made, so an order by key shows. */
const idOf = (at: number) => `${((at * 2654435761) % 2 ** 32).toString(16).padStart(8, '0')}-0000-4000-8000-${String(at).padStart(12, '0')}`
const workChat = (at: number) => `chat-${idOf(at)}`

const reported = { goalReachedAt: NOW - 5_000, goalReport: { result: 'The layout holds. No code changes.' } }
/** What a Session's record can look like by now; every thread owns some of each. */
const SHAPES: ((at: number) => Partial<WorkHandoff>)[] = [
  () => ({}),
  () => ({ ...reported, goalConfirmedAt: NOW - 4_000, version: 4 }),
  () => ({ ...reported, state: 'settled', result: 'Done.', resultAt: NOW - 3_000 }),
  () => ({ state: 'deleted', workChatId: null }),
  () => ({ acceptedAt: null, workChatId: null }),
  () => ({ acceptedAt: null, workChatId: null, state: 'settled', result: 'Rejected before work started.', resultAt: NOW, version: 2 }),
  (at) => ({ acceptedAt: null, workChatId: null, state: 'settled', supersededById: idOf(at + 1), version: 3 }),
  () => ({ version: 0, acceptedAt: null, workChatId: null }),
  () => ({ unsettledAt: NOW - 1_000, version: 5 }),
  // Another thread's id in the text must not make the row that thread's.
  () => ({ task: `Compare with "sourceChatId":"${THREADS[0]}" and ${THREADS[1]}.` }),
]
const SESSIONS = SHAPES.length * THREADS.length * 2

/** The same house in any store: ids, times and records are fixed. */
async function seed(store: House): Promise<Map<string, string>> {
  const template = await store.createChat({ kind: 'project', mode: 'single', projectId: (await store.listProjects())[0]!.id, title: 'Template' })
  const chats = new SqliteRecords<Chat>(store.db, 'chats')
  const handoffs = new SqliteRecords<WorkHandoff>(store.db, 'workHandoffs')
  const addEvent = store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
  let events = 900
  const event = (chatId: string, value: Record<string, unknown>) => {
    const id = `evt_${events += 1}`
    addEvent.run(chatId, id, JSON.stringify({ id, ...value } as unknown as ThreadEvent))
  }
  const addChat = (id: string, fields: Partial<Chat> = {}) =>
    chats.set(id, { ...template, projectId: 'project', id, title: id, createdAt: NOW, lastMessageAt: NOW, ...fields })
  for (const thread of THREADS) addChat(thread)

  const made = Array.from({ length: SESSIONS }, (_, at): WorkHandoff => ({
    id: idOf(at), sourceChatId: THREADS[at % THREADS.length]!, sourceTurnId: `turn-${at}`, assignmentKey: `key-${at}`,
    workChatId: workChat(at), projectId: 'project', projectName: 'Track', title: `Task ${at}`,
    leadAgentId: '__single__', leadAgentName: 'Single', supportingAgentIds: [], supportingAgentNames: [],
    state: 'active', result: null, resultAt: null, version: 1, createdAt: NOW - 86_400_000, acceptedAt: NOW - 86_000_000,
    ...SHAPES[Math.floor(at / THREADS.length) % SHAPES.length]!(at),
  }))
  for (const [at, handoff] of made.entries()) {
    handoffs.set(handoff.id, handoff)
    // Equal times too, so the listing's own order decides between them. One chat is gone, some are archived.
    if (handoff.workChatId !== null && at !== 30) addChat(handoff.workChatId, {
      lastMessageAt: NOW + at % 4, settledAt: handoff.state === 'settled' ? NOW : null, archivedAt: at % 7 === 0 ? NOW : null,
    })
  }
  // One record is written again and one is made anew, which moves only the second to the end.
  handoffs.set(made[0]!.id, { ...made[0]!, summary: 'Written again.' })
  handoffs.delete(made[1]!.id)
  handoffs.set(made[1]!.id, made[1]!)

  const notes = new Map<string, string>()
  for (const thread of THREADS) {
    const own = made.filter((handoff) => handoff.sourceChatId === thread)
    // From before rows carried an id: the thread's history says which Session wrote it.
    const legacy = own[0]!
    event(legacy.workChatId!, { ts: 10, type: 'tool_use', agentId: 'single', turnId: 't', toolCallId: 'c', tool: 'manor__set_session_status' })
    event(thread, { ts: 15, type: 'system_note', kind: 'info', text: 'Updated notes.md',
      projectFileWrite: { file: 'notes.md', action: 'add', line: `[ ] ${legacy.title}: working`, by: legacy.title } })
    event(legacy.workChatId!, { ts: 20, type: 'tool_result', agentId: 'single', turnId: 't', toolCallId: 'c', outcome: 'success' })
    const branch = own.find((handoff) => handoff.goalConfirmedAt !== undefined)!
    notes.set(thread, ['# Notes', '',
      ...own.map((handoff) => sourceNote(`- [ ] ${handoff.title}: ${handoff.version > 1 ? 'uncommitted, awaiting Confirm' : 'proposed'}`, handoff.id, NOW - 1)),
      `- [ ] ${legacy.title}: working`,
      `- [ ] Older title: reported Done on ${autoBranchName(branch.workChatId!)}`,
      '- [ ] A row the user wrote', 'Plain text',
      // A Session of another thread proves nothing here.
      sourceNote('- [ ] Foreign row', made.find((handoff) => handoff.sourceChatId !== thread && handoff.goalConfirmedAt !== undefined)!.id, NOW - 1),
    ].join('\n'))
  }
  return notes
}

/** The read both callers made before `workHandoffsFrom`: every Session of the house, filtered in JavaScript. */
const throughWholeListing = (store: House): House => new Proxy(store, {
  get: (target, key) => key === 'workHandoffsFrom'
    ? async (threadChatId: string) => (await target.listWorkHandoffs()).filter((handoff) => handoff.sourceChatId === threadChatId)
    : Reflect.get(target, key),
})

async function answers(store: Store, notes: ReadonlyMap<string, string>) {
  return Promise.all([...notes].map(async ([thread, content]) => {
    const evidence = await loadNotesEvidence(store, thread, hydrateNotes(content, {}, NOW), NOW)
    return { evidence, reconciled: reconcileNotes(evidence.rows, evidence.sessions, evidence.git), sessions: await threadSessions(store, thread) }
  }))
}

describe('Project thread reads', () => {
  it('answer as the whole listing did, in both stores', async () => {
    const { memory, file } = stores()
    const notes = await seed(memory)
    await seed(file)
    const now = await answers(file, notes)
    expect(now).toEqual(await answers(throughWholeListing(file), notes))
    expect(now).toEqual(await answers(memory, notes))

    // The house is varied enough to say something: rows closed by every kind of evidence, and rows left open.
    for (const { evidence, reconciled, sessions } of now) {
      const text = reconciled.join('\n')
      expect(text).toContain('[Rejected before work started, 2026-10-17]')
      expect(text).toContain('[Replaced by a newer proposal, 2026-10-17]')
      expect(text).toMatch(/- \[x\] Older title: .*\[Confirmed 2026-10-1/)
      expect(text).toMatch(/- \[ \] Foreign row/)
      expect(evidence.sources.size).toBe(1)
      expect([...evidence.sources.values()][0]!.handoffId).toBeDefined()
      expect(sessions.length).toBeGreaterThan(5)
    }
  })

  it('list records in the order they were made, without sorting their values', async () => {
    const { file } = stores()
    await seed(file)
    const prepared: string[] = []
    const prepare = file.db.prepare.bind(file.db)
    vi.spyOn(file.db, 'prepare').mockImplementation((sql) => { prepared.push(sql); return prepare(sql) })
    const handoffs = [...new SqliteRecords<WorkHandoff>(file.db, 'workHandoffs').values()]
    const made = prepare("SELECT value FROM records WHERE collection = 'workHandoffs' ORDER BY ordinal").all().map((row) => JSON.parse(String(row.value)))
    expect(handoffs).toEqual(made)
    expect(handoffs.map((row) => row.id)).not.toEqual(handoffs.map((row) => row.id).sort())
    expect(handoffs.at(-1)!.id).toBe(idOf(1))
    // A sort that carries the values spills to a temporary file once they outgrow the page cache.
    expect(prepared).toHaveLength(1)
    const plan = prepare(`EXPLAIN QUERY PLAN ${prepared[0]}`).all('workHandoffs').map((row) => String(row.detail))
    expect(plan.filter((step) => step.includes('TEMP B-TREE'))).toEqual([])
  })

  it('parse no Session of another project', async () => {
    const { file } = stores()
    const notes = await seed(file)
    const parse = vi.spyOn(JSON, 'parse')
    try {
      for (const [thread, content] of notes) {
        for (const read of [() => loadNotesEvidence(file, thread, content, NOW), () => threadSessions(file, thread)]) {
          parse.mockClear()
          await read()
          const sources = parse.mock.results.flatMap(({ value }) =>
            (value as WorkHandoff | null)?.sourceChatId === undefined ? [] : [(value as WorkHandoff).sourceChatId])
          expect(new Set(sources)).toEqual(new Set([thread]))
          expect(sources).toHaveLength(SESSIONS / THREADS.length)
        }
      }
    } finally { parse.mockRestore() }
  })
})

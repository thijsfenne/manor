/**
 * Seeds a SQLite file for the thread-open benchmark: the fixture roster, one project whose
 * thread is as large as a busy project thread on a real Mac (about 13,000 events and 37 MB
 * stored, most of it pictures attached inline) and one small project thread for reference.
 * The words are made up; only the mix of event kinds and their sizes follow a real thread.
 *
 *   tsx scripts/seed-bench-house.ts /tmp/manor-bench/manor.db [--turns 1000]
 *
 * Serve it with the mock driver and no auth, never on the live database:
 *   MANOR_SQLITE_PATH=/tmp/manor-bench/manor.db MANOR_DRIVER=mock MANOR_AUTH=off \
 *   MANOR_PORT=43186 HOME=/tmp/manor-bench/home pnpm --filter @manor/server start
 */
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DraftEvent, Store } from '../src/store.js'
import { FRESH_DATABASE_MARK } from '../src/stores/index.js'
import { SqliteRecords } from '../src/stores/sqliteDatabase.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'

const args = process.argv.slice(2)
const file = args[0]
if (file === undefined || file.startsWith('--')) throw new Error('Usage: seed-bench-house.ts <file.db> [--turns 1000]')
if (file.includes('/.manor/sqlite/')) throw new Error('Refusing a live database path')
if (existsSync(file)) throw new Error(`${file} exists; seed a new file`)
const option = (name: string, fallback: number) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : Number(args[at + 1])
}
const TURNS = option('turns', 1000)

/** Deterministic, so two seeds of the same size give the same house. */
let state = 42
const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648)
const WORDS = 'the thread opens the latest messages first and older history loads on scroll while the composer stays ready for the next question about layout spacing cards sessions and memory'.split(' ')
const words = (count: number) => Array.from({ length: count }, () => WORDS[Math.floor(random() * WORDS.length)]).join(' ')
const paragraph = (chars: number) => {
  let text = ''
  while (text.length < chars) text += `${words(12)}. `
  return text.slice(0, chars)
}
/** A JPEG data URL of about `bytes` characters: real pictures are what fills a busy thread. */
const picture = (bytes: number) => `data:image/jpeg;base64,/9j/${'A'.repeat(Math.max(0, bytes - 27))}`

/**
 * One project-thread turn as the real Manor thread spends it: the user's message (about
 * one in four with a picture of ~100 KB), three tool calls with results, three Session
 * notes, the reply and the turn's result.
 */
async function turn(store: Store, chatId: string, agentId: string, index: number, big: boolean): Promise<void> {
  const turnId = `turn-${index}`
  const withPicture = big && index % 26 < 7
  await store.appendEvent(chatId, {
    type: 'user_message',
    text: paragraph(200 + Math.floor(random() * 600)),
    dispatchState: 'completed',
    mentions: [],
    ...(withPicture ? { images: [{ name: `screenshot-${index}.jpg`, dataUrl: picture(60_000 + Math.floor(random() * 80_000)) }] } : {}),
  } as DraftEvent)
  for (let call = 0; call < 3; call += 1) {
    const toolCallId = `${turnId}-call-${call}`
    await store.appendEvent(chatId, { type: 'tool_use', agentId, turnId, toolCallId, tool: 'Read', subject: `/tmp/bench/${words(2).replace(/ /g, '-')}.md`, detail: paragraph(360) } as DraftEvent)
    await store.appendEvent(chatId, { type: 'tool_result', agentId, turnId, toolCallId, tool: 'Read', outcome: 'success', subject: paragraph(120) } as DraftEvent)
  }
  for (let note = 0; note < 3; note += 1) {
    await store.appendEvent(chatId, { type: 'system_note', kind: 'info', text: paragraph(500 + Math.floor(random() * 350)) } as DraftEvent)
  }
  await store.appendEvent(chatId, { type: 'agent_message', agentId, turnId, messageId: `${turnId}-reply`, text: paragraph(1_000 + Math.floor(random() * 600)) } as DraftEvent)
  // Its file list stands in for the memory trace and estimates a real result carries.
  await store.appendEvent(chatId, {
    type: 'turn_result', agentId, turnId, driver: 'claude',
    usage: { inputTokens: 40_000, outputTokens: 1_200 },
    contextTokens: 60_000 + index,
    reportedModel: 'claude-opus-5-5',
    fileChanges: Array.from({ length: 8 }, (_, file) => ({ path: `apps/bench/${words(3).replace(/ /g, '/')}-${file}.ts`, status: 'edited', added: 3, removed: 1, edits: [] })),
  } as DraftEvent)
}

async function main() {
  mkdirSync(dirname(file!), { recursive: true })
  const store = createSqliteStore({ filename: file!, seed: true, projectName: 'Notes' })
  // The mark a first run leaves, so the server takes the file as begun by Manor.
  new SqliteRecords<unknown>(store.db, 'migration').set(FRESH_DATABASE_MARK, { at: Date.now() })
  const agentId = (await store.loadRoster()).find((agent) => agent.isCos)?.id ?? 'marlow'
  for (const [name, turns, big] of [['Manor', TURNS, true], ['Shot Journal', Math.max(1, Math.round(TURNS / 28)), false]] as const) {
    const project = await store.createProject(name)
    const chat = await store.createChat({ kind: 'project', mode: 'single', projectId: project.id, title: name })
    await store.setProjectThread(project.id, chat.id)
    for (let index = 0; index < turns; index += 1) await turn(store, chat.id, agentId, index, big)
    const count = (await store.loadEvents(chat.id)).length
    const bytes = store.db.prepare('SELECT sum(length(payload)) AS bytes FROM events WHERE chat_id = ?').get(chat.id)?.bytes
    console.log(JSON.stringify({ project: name, chatId: chat.id, events: count, storedMB: Math.round(Number(bytes) / 1048576 * 10) / 10 }))
  }
  store.close()
}

void main()

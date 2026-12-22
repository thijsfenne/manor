/**
 * Fills a benchmark database and a vault with as much to search as a busy Mac holds, for the
 * search cases of `scripts/bench-perf.mts --search` and `scripts/bench-open.mjs --parts search`:
 * 68,000 messages (38 MB of text) over 3,800 chats, 578,000 other events (about 2.1 GB in all)
 * and 890 notes (4.8 MB). The words are made up; only counts and sizes follow a real house.
 *
 *   tsx scripts/seed-bench-search.ts <file.db> <vault dir> [--events 578000]
 */
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Chat } from '@manor/contracts'
import { SqliteRecords } from '../src/stores/sqliteDatabase.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'

const [file, vault, ...rest] = process.argv.slice(2)
if (file === undefined || vault === undefined) throw new Error('Usage: seed-bench-search.ts <file.db> <vault dir> [--events 578000]')
// Links resolved, so no path leads to a live database or a real vault.
mkdirSync(dirname(file), { recursive: true })
mkdirSync(vault, { recursive: true })
for (const target of [existsSync(file) ? file : dirname(file), vault]) {
  if (!`${realpathSync(target)}/`.startsWith(`${realpathSync('/tmp')}/`)) throw new Error('The database and the vault must be under /tmp')
}
const OTHER_EVENTS = rest[0] === '--events' ? Number(rest[1]) : 578_000
const DIRECTORY_CHATS = 1_500
const HIDDEN_CHATS = 2_270
const MESSAGES = 68_000
const NOTES = 890

/** Mulberry32: deterministic, and long enough not to repeat itself over 40 MB of text. */
let state = 42
const random = () => {
  state = (state + 0x6d2b79f5) | 0
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
}
const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!

/** Common words first, then a long tail, drawn by Zipf's law as in real text. */
const COMMON = 'the de and het a to een is of van in for dat with on session project search niet memory design maar this server planning status café release notes thread message agent review change phone browser summary'.split(' ')
const SYLLABLES = 'ba be bo ca co da de di do el en er fa fi ga ge ha he in is ka ke la le li lo ma me mi mo na ne no on op or pa pe po ra re ri ro sa se si so ta te ti to un ur va ve vo wa we wi za ze'.split(' ')
const VOCABULARY = [...COMMON]
while (VOCABULARY.length < 50_000) VOCABULARY.push(Array.from({ length: 2 + Math.floor(random() * 3) }, () => pick(SYLLABLES)).join(''))
VOCABULARY[3_000] = 'quarterly'
VOCABULARY[9_000] = 'zeppelin'
const word = () => VOCABULARY[Math.floor(VOCABULARY.length ** random()) - 1]!
const text = (chars: number) => {
  let line = ''
  for (let at = 1; line.length < chars; at += 1) line += word() + (at % 12 === 0 ? '.\n\n' : at % 5 === 0 ? ', ' : ' ')
  return line.trim()
}
const messageLength = () => {
  const at = random()
  const [low, high] = at < 0.316 ? [15, 100] : at < 0.808 ? [100, 500] : at < 0.93 ? [500, 2_000] : at < 0.9967 ? [2_000, 5_500] : [10_000, 30_000]
  return low + random() * (high - low)
}

const store = createSqliteStore({ filename: file, seed: !existsSync(file), projectName: 'Notes' })
const project = await store.createProject('Archive')
const template = await store.createChat({ kind: 'project', projectId: project.id, title: 'Archive', mode: 'single' })
const chats = new SqliteRecords<Chat>(store.db, 'chats')
const base = chats.get(template.id)!
const now = Date.now()
const insert = store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
const image = `data:image/jpeg;base64,/9j/${'A'.repeat(190_000)}`

store.db.exec('BEGIN IMMEDIATE')
const ids: string[] = []
for (let i = 0; i < DIRECTORY_CHATS + HIDDEN_CHATS; i += 1) {
  const id = `search_chat_${i}`
  const at = now - (i + 1) * 1_800_000
  const hidden = i >= DIRECTORY_CHATS
  chats.set(id, { ...base, id, title: text(20 + random() * 30).replace(/\s+/g, ' '), createdAt: at, lastMessageAt: at, settledAt: at,
    ...(hidden ? { projectId: null, kind: 'subagent', parentChatId: `search_chat_${i % DIRECTORY_CHATS}`, subagent: { agentId: 'smith', turnId: `turn_${i}`, toolCallId: `call_${i}`, driver: 'claude', model: 'claude-opus-5-6', effort: 'high', state: 'done', depth: 1, startedAt: at, endedAt: at } } : {}) } as Chat)
  ids.push(id)
}
// A few chats hold a large share: the longest has 2,800 messages, the usual one a handful.
const share = [2_800, 2_750, 2_300, 1_950, 970, 900, 660, 550, 530, 460, 350, 350]
const owners = share.flatMap((count, chat) => Array.from({ length: count }, () => ids[chat]!))
while (owners.length < MESSAGES) owners.push(pick(ids))
for (let i = owners.length - 1; i > 0; i -= 1) {
  const j = Math.floor(random() * (i + 1));
  [owners[i], owners[j]] = [owners[j]!, owners[i]!]
}
const every = OTHER_EVENTS / MESSAGES
const output = 'tool output line that nobody searches\n'.repeat(66)
let events = 0
owners.forEach((chatId, index) => {
  const at = now - (MESSAGES - index) * 60_000
  const mine = index % 5 === 0
  const id = `evt_${1_000_000 + index}`
  insert.run(chatId, id, JSON.stringify({
    id, ts: at, ...(mine ? { type: 'user_message', mentions: [], dispatchState: 'completed' } : { type: 'agent_message', agentId: 'smith', turnId: `turn_${index}`, messageId: `msg_${index}` }),
    text: text(messageLength()), ...(mine && index % 35 === 0 ? { images: [{ name: 'shot.jpg', dataUrl: image }] } : {}),
  }))
  for (; events < (index + 1) * every; events += 1) {
    const toolId = `evt_${2_000_000 + events}`
    insert.run(chatId, toolId, JSON.stringify({ id: toolId, ts: at, type: 'tool_result', agentId: 'smith', turnId: `turn_${index}`, toolCallId: toolId, tool: 'Bash', outcome: 'success', subject: output }))
  }
})
store.db.exec('COMMIT')
store.close()

for (let i = 0; i < NOTES; i += 1) {
  const folder = join(vault, `Folder ${i % 40}`)
  mkdirSync(folder, { recursive: true })
  if (realpathSync(folder) !== join(realpathSync(vault), `Folder ${i % 40}`)) throw new Error('A vault folder is a link')
  const size = i === 0 ? 220_000 : 500 + random() ** 3 * 19_000
  writeFileSync(join(folder, `${text(24).replace(/\s+/g, ' ')} ${i}.md`), `---\ntags: [bench]\n---\n# ${text(20)}\n\n${text(size)}\n`)
}

/**
 * Seeds the house `scripts/bench-server.mjs` measures the server on: thousands of settled
 * chats and hundreds of Sessions, as after half a year of daily use, with some results Git
 * never showed landing in a repository that moved on by hundreds of commits. Every word is
 * made up; the counts and sizes follow a real, busy house.
 *
 *   MANOR_MCP_COMPILED_DIR=<bundle>/mcp tsx scripts/seed-bench-server.ts <file.db> <repo folder> <connector.mjs>
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Chat, McpServerConfig, ThreadEvent, WorkCompletion, WorkHandoff } from '@manor/contracts'
import { calendarMcpDraft } from '../src/mcp/calendarRegistration.js'
import { mailMcpDraft } from '../src/mcp/mailAttachment.js'
import { remindersMcpDraft } from '../src/mcp/remindersRegistration.js'
import { FRESH_DATABASE_MARK } from '../src/stores/index.js'
import { SqliteRecords } from '../src/stores/sqliteDatabase.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'

const [file, repo, connector] = process.argv.slice(2)
if (file === undefined || repo === undefined || connector === undefined) throw new Error('Usage: seed-bench-server.ts <file.db> <repo folder> <connector.mjs>')
if (file.includes('/.manor/')) throw new Error('Refusing a live database path')
if (existsSync(file) || existsSync(repo)) throw new Error('Seed a new file and a new repository')

const SESSIONS = 750
const CHILDREN = 2_100
const COMMITS = 400
const REPO_FILES = 60
/** Results Git never showed landing, and the files each one changed. */
const BLOCKED_FILES = [60, 16, 42, 9, 8, 7, 32, 20, 25, 15]
const DAY = 24 * 60 * 60_000
const NOW = Date.now()

const prose = (chars: number, seed: number) => `Item ${seed}. `.padEnd(chars, 'The layout keeps its spacing while the next message arrives and older history loads. ')

/** A repository whose main branch rewrote every line the blocked results changed. */
function seedRepository(root: string): { before: string; trees: string[] } {
  mkdirSync(root, { recursive: true })
  const git = (args: string[], input?: string) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 64_000_000, ...(input === undefined ? {} : { input }),
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()
  git(['init', '-q', '-b', 'main'])
  const lines = (index: number, changed: string) => Array.from({ length: 200 }, (_, line) =>
    line === 100 ? `line ${line} ${changed}` : `line ${line} of file ${index}`).join('\n') + '\n'
  const name = (index: number) => `src/part-${index % 6}/file-${index}.ts`
  const stream: string[] = []
  const commit = (branch: string, at: number, message: string, files: [number, string][], from?: string) => {
    stream.push(`commit refs/heads/${branch}`, `committer Bench <bench@example.invalid> ${at} +0000`, `data ${Buffer.byteLength(message)}`, message,
      ...(from === undefined ? [] : [`from ${from}`]),
      ...files.flatMap(([index, changed]) => {
        const text = lines(index, changed)
        return [`M 100644 inline ${name(index)}`, `data ${Buffer.byteLength(text)}`, text]
      }), '')
  }
  const start = Math.floor(NOW / 1000) - 30 * 86_400
  commit('main', start, 'start', Array.from({ length: REPO_FILES }, (_, index) => [index, 'as it began']))
  for (const [at, count] of BLOCKED_FILES.entries()) {
    commit(`approved-${at}`, start + 1, `approved ${at}`, Array.from({ length: count }, (_, index) => [index, `as result ${at} approved it`]), 'refs/heads/main')
  }
  for (let at = 0; at < COMMITS; at += 1) {
    commit('main', start + 60 + at, `change ${at}`, [0, 1, 2].map((step) => [(at * 3 + step) % REPO_FILES, `as change ${at} wrote it`]))
  }
  git(['fast-import', '--quiet'], stream.join('\n'))
  git(['reset', '-q', '--hard', 'main'])
  return {
    before: git(['rev-list', '--max-parents=0', 'main']),
    trees: BLOCKED_FILES.map((_, at) => git(['rev-parse', `approved-${at}^{tree}`])),
  }
}

async function main() {
  mkdirSync(dirname(file!), { recursive: true })
  const { before, trees } = seedRepository(repo!)
  const store = createSqliteStore({ filename: file!, seed: true, projectName: 'Notes' })
  const db = store.db
  const collection = <T>(name: string) => new SqliteRecords<T>(db, name)
  // The mark a first run leaves, so the server takes the file as begun by Manor.
  collection<unknown>('migration').set(FRESH_DATABASE_MARK, { at: NOW })
  const project = await store.createProject('Bench', [repo!])

  // Two connectors of the kind that keep state per connection, and Manor's own three.
  const servers = [
    ...[mailMcpDraft(), calendarMcpDraft(), remindersMcpDraft()],
    ...['bench-data', 'bench-desk'].map((name) => ({
      name, command: process.execPath, args: [connector!], envKeys: [], description: 'A bench connector.', writes: false, effectPolicy: 'confirm_writes' as const,
    })),
  ].map((draft): McpServerConfig => ({ ...draft, id: `bench_${draft.name}`, tools: ['read'], readOnlyTools: [], schemaChars: 6_000 }))
  for (const server of servers) collection<McpServerConfig>('mcpServers').set(server.id, server)

  const roster = await store.loadRoster()
  const agents = Array.from({ length: 5 }, (_, at) => ({
    ...roster[at % roster.length]!, id: `bench-${at}`, name: `Bench ${at}`, isCos: false, driver: 'claude' as const, mcpServers: servers.map((server) => ({ serverId: server.id, disabledTools: [] })),
  }))
  for (const agent of agents) collection<unknown>('agents').set(agent.id, agent)
  const dms: string[] = []
  for (const agent of agents) dms.push((await store.createChat({ kind: 'dm', memberIds: [agent.id] })).id)

  const template = await store.createChat({ kind: 'project', mode: 'single', projectId: project.id, title: 'Template' })
  const chats = collection<Chat>('chats')
  const metadata = collection<unknown>('transcriptMetadata')
  const handoffs = collection<WorkHandoff>('workHandoffs')
  const insert = db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
  let sequence = 0
  const addEvents = (chatId: string, turns: number) => {
    const write = (at: number, event: Record<string, unknown>) => {
      const id = `evt_${900_000 + (sequence += 1)}`
      insert.run(chatId, id, JSON.stringify({ id, ts: at, ...event } as unknown as ThreadEvent))
      return id
    }
    let confirm = ''
    for (let turn = 0; turn < turns; turn += 1) {
      const at = NOW - 20 * DAY + turn * 60_000
      const turnId = `turn-${sequence}`
      confirm = write(at, { type: 'user_message', text: prose(600, turn), mentions: [], dispatchState: 'completed' })
      for (let call = 0; call < 12; call += 1) {
        const toolCallId = `call-${sequence}`
        write(at, { type: 'tool_use', agentId: 'single', turnId, toolCallId, tool: 'Read', subject: `/tmp/bench/${call}.md`, detail: prose(1_200, call) })
        write(at, { type: 'tool_result', agentId: 'single', turnId, toolCallId, tool: 'Read', outcome: 'success', subject: prose(1_200, call) })
      }
      write(at, { type: 'agent_message', agentId: 'single', turnId, messageId: `message-${sequence}`, text: prose(1_600, turn) })
      write(at, { type: 'turn_result', agentId: 'single', turnId, driver: 'claude', usage: { inputTokens: 40_000, outputTokens: 1_200 } })
    }
    metadata.set(chatId, { preview: prose(120, turns), fromUser: false, participants: { single: turns } })
    return confirm
  }

  db.exec('BEGIN IMMEDIATE')
  for (let at = 0; at < SESSIONS; at += 1) {
    const chatId = `chat-session-${at}`
    const blocked = at < BLOCKED_FILES.length ? at : undefined
    const active = blocked === 5
    const created = NOW - 90 * DAY + at * 60_000
    chats.set(chatId, { ...template, id: chatId, title: `Session ${at} about the bench`, createdAt: created, lastMessageAt: created, settledAt: active ? null : created })
    const requestEventId = addEvents(chatId, blocked === undefined ? 1 : 30)
    const done: WorkCompletion = {
      status: 'complete', operation: 'commit', completedAt: created, requestEventId,
      repos: [{ path: repo!, branch: 'main', before, tree: trees[0]!, files: Array.from({ length: 12 }, (_, index) => `src/part-${index % 6}/file-${index}.ts`) }],
      commits: [{ path: repo!, hash: before }],
    }
    const stuck: WorkCompletion | undefined = blocked === undefined ? undefined : {
      status: 'blocked', operation: 'commit', requestEventId, message: 'Manor could not confirm the commit on main.',
      repos: [{ path: repo!, branch: 'main', before, tree: trees[blocked]!, files: Array.from({ length: BLOCKED_FILES[blocked]! }, (_, index) => `src/part-${index % 6}/file-${index}.ts`) }],
    }
    // Half of the stuck results are an earlier round of a Session that went on.
    const earlier = stuck !== undefined && blocked! >= 5
    handoffs.set(`handoff-${at}`, {
      id: `handoff-${at}`, sourceChatId: dms[0]!, sourceTurnId: `turn-${at}`, assignmentKey: `bench-${at}`, authorAgentId: agents[0]!.id,
      workChatId: chatId, projectId: project.id, projectName: project.name, title: `Session ${at} about the bench`, summary: prose(240, at), task: prose(3_000, at),
      leadAgentId: 'single', leadAgentName: 'Single', supportingAgentIds: [], supportingAgentNames: [],
      state: active ? 'active' : 'settled', result: prose(400, at), resultAt: created, version: 4, createdAt: created, acceptedAt: created,
      goalReachedAt: created, goalReport: { result: prose(200, at), points: [prose(80, at)] }, goalConfirmedAt: created,
      goalChangedFiles: done.repos[0]!.files.map((name) => `${repo}/${name}`),
      goalCompletion: stuck !== undefined && !earlier ? stuck : done,
      ...(earlier ? { goalConfirmations: [{ confirmedAt: created, version: 2, completion: stuck }] } : {}),
    })
  }
  for (let at = 0; at < CHILDREN; at += 1) {
    const chatId = `chat-child-${at}`
    const created = NOW - 80 * DAY + at * 30_000
    const parent = `chat-session-${at % SESSIONS}`
    chats.set(chatId, {
      ...template, id: chatId, kind: 'subagent', mode: undefined, parentChatId: parent, title: `Child task ${at} of the bench`, createdAt: created, lastMessageAt: created, settledAt: created,
      subagent: { agentId: 'single', turnId: `turn-${at}`, toolCallId: `call-${at}`, driver: 'claude', model: 'claude-haiku-5-5', effort: 'high', state: 'done', startedAt: created, endedAt: created, depth: 1 },
    })
    metadata.set(chatId, { preview: prose(120, at), fromUser: false, participants: { single: 1 } })
  }
  db.exec('COMMIT')
  store.close()
  console.log(JSON.stringify({ dms }))
}

void main()

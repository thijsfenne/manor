/**
 * Fills one run's empty database from the run's setup file: the person, the agent or Session,
 * the project, connectors, skills and the conversation so far. Uses the store of the Manor
 * source under test, so a schema change there is picked up here.
 *
 *   tsx seed.ts <run folder> <manor source>
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AgentConfig, Chat, McpServerConfig, ThreadEvent, WorkHandoff } from '@manor/contracts'

const [run, source] = process.argv.slice(2)
if (run === undefined || source === undefined) throw new Error('Usage: seed.ts <run folder> <manor source>')
if (!run.startsWith('/private/tmp/house-')) throw new Error('Runs live under /private/tmp/house-*')
const server = path.join(source, 'apps/server/src')
const { createStore } = await import(path.join(server, 'stores/index.ts')) as typeof import('../src/stores/index.js')
const { SqliteRecords } = await import(path.join(server, 'stores/sqliteDatabase.ts')) as typeof import('../src/stores/sqliteDatabase.js')

interface Said { from: string; text?: string; tool?: string; detail?: string; output?: string; error?: string; minutesAgo?: number; event?: Record<string, unknown> }
const setup = JSON.parse(readFileSync(path.join(run, 'setup.json'), 'utf8')) as {
  room: 'dm' | 'session' | 'thread'
  user: string
  records: Record<string, Record<string, unknown>>
  agents: AgentConfig[]
  agentId: string
  runtime: { driver: 'claude'; model: string; effort: AgentConfig['effort'] }
  project?: { name: string; folder: string }
  connectors: { name: string; description: string; tools: string[]; readOnlyTools: string[]; args: string[] }[]
  conversation: Said[]
  task?: { title: string; text: string }
  goal: boolean
  message?: string
}

const store = createStore({ kind: 'sqlite', filename: path.join(run, 'data/sqlite/manor.db') })
const db = store.db!
const collection = <T>(name: string) => new SqliteRecords<T>(db, name)
for (const [name, rows] of Object.entries(setup.records)) for (const [key, value] of Object.entries(rows)) collection<unknown>(name).set(key, value)
await store.saveProfile({ name: setup.user })

const servers = setup.connectors.map((entry): McpServerConfig => ({
  id: `mcp_${entry.name}`, name: entry.name, command: process.execPath, args: entry.args, envKeys: [],
  description: entry.description, writes: entry.tools.length > entry.readOnlyTools.length, effectPolicy: 'trusted',
  tools: entry.tools, readOnlyTools: entry.readOnlyTools, schemaChars: 4_000,
}))
for (const entry of servers) collection<McpServerConfig>('mcpServers').set(entry.id, entry)

const skillsRoot = path.join(run, 'skills')
const files = (root: string, from = root): string[] => readdirSync(from).flatMap((name) => {
  const file = path.join(from, name)
  return statSync(file).isDirectory() ? files(root, file) : [path.relative(root, file)]
})
const skillIds: string[] = []
for (const id of statSync(skillsRoot, { throwIfNoEntry: false }) ? readdirSync(skillsRoot) : []) {
  const root = path.join(skillsRoot, id)
  const text = readFileSync(path.join(root, 'SKILL.md'), 'utf8')
  const field = (name: string) => new RegExp(`^${name}:\\s*"?(.+?)"?\\s*$`, 'm').exec(text)?.[1]
  await store.saveSkill({ id, name: field('name') ?? id, description: (field('description') ?? '').slice(0, 500), instructions: text, sources: ['claude'] },
    files(root).map((file) => ({ path: file, bytes: readFileSync(path.join(root, file)), mode: 0o644 })) as never)
  skillIds.push(id)
}

for (const agent of setup.agents) {
  const acting = agent.id === setup.agentId
  collection<AgentConfig>('agents').set(agent.id, {
    ...agent, mcpServers: acting ? servers.map((entry) => ({ serverId: entry.id, disabledTools: [] })) : [],
    skillIds: acting ? skillIds : [], ...(acting ? setup.runtime : {}),
  })
}

const projectId = setup.project === undefined ? undefined
  : (await store.createProject(setup.project.name, [setup.project.folder])).id

let chat: Chat | undefined
if (setup.room === 'dm') chat = await store.createChat({ kind: 'dm', memberIds: [setup.agentId] })
const single = '__single__'
const handoff = (workChatId: string | null): WorkHandoff => ({
  id: 'handoff-1', sourceChatId: chat?.id ?? workChatId ?? 'chat-ask', sourceTurnId: 'turn_ask', assignmentKey: 'task-1',
  task: setup.task!.text, summary: setup.task!.title, workChatId, projectId: projectId!, projectName: setup.project!.name, title: setup.task!.title,
  leadAgentId: single, leadAgentName: 'Single', supportingAgentIds: [], supportingAgentNames: [],
  state: 'active', result: null, resultAt: null, version: 1, createdAt: Date.now() - 3_600_000, acceptedAt: workChatId === null ? null : Date.now() - 3_500_000,
} as WorkHandoff)
if (setup.room === 'thread') {
  if (projectId === undefined) throw new Error('A thread case needs a project')
  chat = await store.createChat({ kind: 'project', mode: 'single', projectId, title: setup.project!.name })
  await store.setChatOverride(chat.id, single, setup.runtime)
  await store.setProjectThread(projectId, chat.id)
}
if (setup.room === 'session') {
  if (projectId === undefined || setup.task === undefined) throw new Error('A Session case needs a workspace folder and a task')
  if (setup.message !== undefined) {
    chat = await store.createChat({
      kind: 'project', mode: 'single', projectId, title: setup.task.title,
    })
    await store.setChatOverride(chat.id, single, setup.runtime)
    if (setup.goal) collection<WorkHandoff>('workHandoffs').set('handoff-1', handoff(chat.id))
  } else {
    // A fresh Session starts the way a user starts it: a waiting card, then Accept.
    const from = await store.createChat({ kind: 'project', mode: 'single', projectId, title: 'Ask' })
    collection<WorkHandoff>('workHandoffs').set('handoff-1', { ...handoff(null), sourceChatId: from.id })
  }
}

if (chat !== undefined) {
  const now = Date.now()
  const total = setup.conversation.length
  const agentId = setup.room === 'dm' ? setup.agentId : single
  let turn = 0
  const insert = db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
  let count = 0
  const write = (event: Record<string, unknown>, ts: number) => {
    count += 1
    const id = `evt_${String(count).padStart(6, '0')}`
    insert.run(chat!.id, id, JSON.stringify({ ...event, id, ts } as unknown as ThreadEvent))
  }
  let open = false
  const close = (ts: number) => {
    if (open) write({ type: 'turn_result', agentId, turnId: `turn_seed_${turn}`, driver: 'claude', usage: { inputTokens: 1000, outputTokens: 100 } }, ts)
    open = false
  }
  for (const [index, said] of setup.conversation.entries()) {
    const ts = now - (said.minutesAgo ?? (total - index) * 2) * 60_000
    if (said.event !== undefined) { write(said.event, ts); continue }
    if (said.from === 'user') {
      close(ts)
      turn += 1
      open = true
      write({ type: 'user_message', text: said.text ?? '', dispatchState: 'completed', mentions: [] }, ts)
    } else if (said.tool !== undefined) {
      const toolCallId = `toolu_seed_${count}`
      write({ type: 'tool_use', agentId, turnId: `turn_seed_${turn}`, toolCallId, tool: said.tool, ...(said.detail === undefined ? {} : { detail: said.detail, ...(said.tool === 'Shell' ? { command: said.detail } : {}) }) }, ts)
      write({ type: 'tool_result', agentId, turnId: `turn_seed_${turn}`, toolCallId, outcome: said.error === undefined ? 'success' : 'error', ...(said.output === undefined ? {} : { output: said.output }), ...(said.error === undefined ? {} : { error: said.error }) }, ts)
    } else {
      write({ type: 'agent_message', agentId, turnId: `turn_seed_${turn}`, messageId: `msg_seed_${count}`, text: said.text ?? '' }, ts)
    }
  }
  close(now - 60_000)
}
writeFileSync(path.join(run, 'seeded.json'), JSON.stringify({ chatId: chat?.id, projectId }))
store.close?.()

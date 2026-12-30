/**
 * Fills one run's empty database from the run's setup file: the person, the bot or Session,
 * the project, connectors, skills and the conversation so far. Uses the store of the Manor
 * source under test, so a schema change there is picked up here.
 *
 *   tsx seed.ts <run folder> <manor source>
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { BotConfig, Chat, McpServerConfig, ThreadEvent, WorkHandoff } from '@manor/contracts'

const [run, source] = process.argv.slice(2)
if (run === undefined || source === undefined) throw new Error('Usage: seed.ts <run folder> <manor source>')
if (!run.startsWith('/private/tmp/house-')) throw new Error('Runs live under /private/tmp/house-*')
const server = path.join(source, 'apps/server/src')
const { createStore } = await import(path.join(server, 'stores/index.ts')) as typeof import('../src/stores/index.js')
const { SqliteRecords } = await import(path.join(server, 'stores/sqliteDatabase.ts')) as typeof import('../src/stores/sqliteDatabase.js')

interface Said { from: string; text?: string; tool?: string; detail?: string; output?: string; error?: string; minutesAgo?: number; event?: Record<string, unknown> }
/** A Session of a Track that already runs: at work, merged into the Track, or still planned. */
interface SeededSession { key: string; title: string; summary: string; task: string; after?: string[]; files?: string[]; state: 'running' | 'done' | 'planned'; report?: string }
const setup = JSON.parse(readFileSync(path.join(run, 'setup.json'), 'utf8')) as {
  room: 'dm' | 'session' | 'thread' | 'track'
  user: string
  records: Record<string, Record<string, unknown>>
  bots: BotConfig[]
  botId: string
  runtime: { driver: 'claude'; model: string; effort: BotConfig['effort'] }
  project?: { name: string; folder: string }
  connectors: { name: string; description: string; tools: string[]; readOnlyTools: string[]; args: string[] }[]
  conversation: Said[]
  task?: { title: string; text: string }
  goal: boolean
  message?: string
  track?: { title: string; goal: string; landed?: boolean; sessions: SeededSession[] }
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

for (const bot of setup.bots) {
  const acting = bot.id === setup.botId
  collection<BotConfig>('bots').set(bot.id, {
    ...bot, mcpServers: acting ? servers.map((entry) => ({ serverId: entry.id, disabledTools: [] })) : [],
    skillIds: acting ? skillIds : [], ...(acting ? setup.runtime : {}),
  })
}

const projectId = setup.project === undefined ? undefined
  : (await store.createProject(setup.project.name, [setup.project.folder])).id

let chat: Chat | undefined
if (setup.room === 'dm') chat = await store.createChat({ kind: 'dm', memberIds: [setup.botId] })
const single = '__single__'
const handoff = (workChatId: string | null): WorkHandoff => ({
  id: 'handoff-1', sourceChatId: chat?.id ?? workChatId ?? 'chat-ask', sourceTurnId: 'turn_ask', assignmentKey: 'task-1',
  task: setup.task!.text, summary: setup.task!.title, workChatId, projectId: projectId!, projectName: setup.project!.name, title: setup.task!.title,
  leadBotId: single, leadBotName: 'Single', supportingBotIds: [], supportingBotNames: [],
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
// A Track waits for the user's Accept, which also gives it its own branch. Only its first Session
// runs; the second is there because a Track's only Session does the final check itself.
let trackId: string | undefined
if (setup.room === 'track' && setup.track !== undefined) {
  if (projectId === undefined) throw new Error('A Track case needs a project')
  // A Track in use, for what it does with a message. Its Sessions only stand on the list: no model runs in them.
  const { title, goal, landed, sessions } = setup.track
  const hour = 3_600_000
  const now = Date.now()
  const thread = await store.createChat({ kind: 'project', mode: 'single', projectId, title: setup.project!.name })
  await store.setProjectThread(projectId, thread.id)
  chat = await store.createChat({ kind: 'project', mode: 'single', projectId, title })
  await store.setChatOverride(chat.id, single, setup.runtime)
  const branch = { name: 'manor/track', into: 'main' }
  const plan = sessions.map(({ state: _state, report: _report, after = [], ...item }) => ({ ...item, after, runtime: setup.runtime as never }))
  const items = []
  for (const [at, session] of sessions.entries()) {
    const base = { ...plan[at]!, origin: 'plan' as const, attempt: 1 }
    if (session.state === 'planned') { items.push({ ...base, state: 'planned' as const }); continue }
    const work = await store.createChat({ kind: 'project', mode: 'single', projectId, title: session.title })
    await store.setChatOverride(work.id, single, setup.runtime)
    const done = session.state === 'done'
    const id = `handoff-${session.key}`
    await store.appendEvent(work.id, { type: 'user_message', text: session.task, dispatchState: 'completed', mentions: [], workHandoffId: id } as never)
    await store.appendEvent(work.id, { type: 'bot_message', botId: single, turnId: `turn_seed_${session.key}`, messageId: `msg_seed_${session.key}`, text: done ? session.report ?? 'Done.' : 'I have read the page and started on it.' } as never)
    if (done) await store.setChatSettled(work.id, true)
    // After its messages: one that lands in a confirmed Session opens it again.
    collection<WorkHandoff>('workHandoffs').set(id, {
      id, sourceChatId: chat.id, sourceTurnId: `track:seeded:1`, assignmentKey: session.key, task: session.task, summary: session.summary,
      workChatId: work.id, projectId, projectName: setup.project!.name, title: session.title, leadBotId: single, leadBotName: 'Single',
      supportingBotIds: [], supportingBotNames: [], state: 'active', result: null, resultAt: null, version: 1, createdAt: now - 3 * hour, acceptedAt: now - 3 * hour,
      ...(done ? {
        goalReachedAt: now - 2 * hour, goalConfirmedAt: now - 2 * hour, goalReport: { result: session.report ?? 'Done.' },
        goalCompletion: { status: 'complete', operation: 'merge', completedAt: now - 2 * hour, repos: [{ path: setup.project!.folder, branch: `manor/${session.key}`, before: '', tree: '', files: session.files ?? [], mergeInto: branch.name }] },
      } : {}),
    } as WorkHandoff)
    items.push({ ...base, state: 'started' as const, handoffId: id })
  }
  const track = await store.createTrack({
    projectId, chatId: chat.id, sourceChatId: thread.id, title, icon: 'target', state: 'active', items, extrasSinceUser: 0, branch,
    approved: { revision: 1, goal, items: plan, runtime: setup.runtime as never, acceptedAt: now - 3 * hour },
    ...(landed === true ? { finishedAt: now - hour, landed: Object.fromEntries(items.map((item) => [item.key, now - hour])) } : {}),
  })
  trackId = track.id
} else if (setup.room === 'track') {
  if (projectId === undefined || setup.task === undefined) throw new Error('A Track case needs a workspace folder and a task')
  const { title, text } = setup.task
  const thread = await store.createChat({ kind: 'project', mode: 'single', projectId, title: setup.project!.name })
  await store.setProjectThread(projectId, thread.id)
  const theme = await store.createChat({ kind: 'project', mode: 'single', projectId, title })
  const track = await store.createTrack({
    projectId, chatId: theme.id, sourceChatId: thread.id, title, icon: 'target', state: 'proposed', items: [], extrasSinceUser: 0,
    proposal: { revision: 1, goal: title, items: [
      { key: 'task-1', title, summary: title, task: text, after: [], runtime: setup.runtime as never },
      { key: 'task-2', title: 'Later work', summary: 'Never starts.', task: 'Never starts.', after: ['task-1'], runtime: setup.runtime as never },
    ] },
  })
  trackId = track.id
}

if (chat !== undefined) {
  const now = Date.now()
  const total = setup.conversation.length
  const botId = setup.room === 'dm' ? setup.botId : single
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
    if (open) write({ type: 'turn_result', botId, turnId: `turn_seed_${turn}`, driver: 'claude', usage: { inputTokens: 1000, outputTokens: 100 } }, ts)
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
      write({ type: 'tool_use', botId, turnId: `turn_seed_${turn}`, toolCallId, tool: said.tool, ...(said.detail === undefined ? {} : { detail: said.detail, ...(said.tool === 'Shell' ? { command: said.detail } : {}) }) }, ts)
      write({ type: 'tool_result', botId, turnId: `turn_seed_${turn}`, toolCallId, outcome: said.error === undefined ? 'success' : 'error', ...(said.output === undefined ? {} : { output: said.output }), ...(said.error === undefined ? {} : { error: said.error }) }, ts)
    } else {
      write({ type: 'bot_message', botId, turnId: `turn_seed_${turn}`, messageId: `msg_seed_${count}`, text: said.text ?? '' }, ts)
    }
  }
  close(now - 60_000)
}
writeFileSync(path.join(run, 'seeded.json'), JSON.stringify({ chatId: chat?.id, projectId, trackId }))
store.close?.()

#!/usr/bin/env node
// Plays recorded situations against a real, throwaway Manor and grades what the bot did.
// README.md explains the case folder. `node run.mjs --help` lists the options.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism, userInfo } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WebSocket } from 'ws'
import { egressProxy, profile, toolProxy } from './sandbox.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const HELP = `node run.mjs --cases <folder> [options]
  --case a,b            only these cases
  --group train|holdout|guard
  --repeat 5            runs per case
  --jobs 4              runs at once
  --variant <folder>    overrides laid over every case (see README.md)
  --source <checkout>   the Manor source to run (default: this one)
  --model, --effort     instead of the case's own
  --out <folder>        where results go (default: results/ beside the cases)
  --label <name>        name of this result set (default: the variant's name, or baseline)
  --min-left 15         stop before a run when less than this % of the weekly limit is left
  --regrade             grade saved runs again, without a model
  --report a,b          compare these saved result sets, without a model
  --keep                leave the run folders in /private/tmp
Runs that already have a valid result under the same label are skipped, so a stopped batch continues where it was.`

function options(argv) {
  const found = {}
  for (let at = 0; at < argv.length; at += 1) {
    const name = argv[at].replace(/^--/, '')
    if (['help', 'regrade', 'keep'].includes(name)) found[name] = true
    else found[name] = argv[at += 1]
  }
  return found
}

const json = (file, otherwise) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : otherwise
const text = (file) => existsSync(file) ? readFileSync(file, 'utf8') : undefined
const lines = (file) => (text(file) ?? '').split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const freePort = () => new Promise((resolve) => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) }) })
const claudeCli = () => realpathSync(path.join(userInfo().homedir, '.local/bin/claude'))

// Only Claude is signed in during a run, so a review goes straight to the stand-in reviewer.
const REVIEW_POLICY = { models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'], efforts: ['medium', 'high'], maxConcurrent: 4, allowNested: false, personas: {}, reviewers: [{ model: 'claude-opus-5-6', effort: 'high' }] }

/** A case's layers, first to last: what it extends, itself, the variant for all cases, the variant for this case. */
function layers(cases, name, variant) {
  const folder = path.join(cases, name)
  const own = json(path.join(folder, 'case.json'))
  const base = own.extends === undefined ? [] : layers(cases, own.extends)
  return [...base, folder, ...(variant === undefined ? [] : [path.join(variant, 'all'), path.join(variant, 'cases', name)])]
}

function readCase(cases, name, variant) {
  const folders = layers(cases, name, variant)
  const last = (file) => folders.map((folder) => text(path.join(folder, file))).findLast((value) => value !== undefined)
  const merged = (file) => Object.assign({}, ...folders.map((folder) => json(path.join(folder, file), {})))
  const tools = {}
  for (const folder of folders) for (const file of existsSync(path.join(folder, 'tools')) ? readdirSync(path.join(folder, 'tools')) : []) tools[file.replace(/\.json$/, '')] = path.join(folder, 'tools', file)
  return {
    ...merged('case.json'), name, folders, tools,
    systemPrompt: last('system-prompt.md'), promptAppend: folders.map((folder) => text(path.join(folder, 'system-prompt.append.md'))).filter(Boolean).join('\n\n'),
    promptEdits: folders.flatMap((folder) => json(path.join(folder, 'system-prompt.edits.json'), [])),
    toolDescriptions: merged('tool-descriptions.json'), records: merged('records.json'),
    persona: last('persona.md'), message: last('message.md'), task: last('task.md'),
    conversation: folders.map((folder) => path.join(folder, 'conversation.jsonl')).filter(existsSync).flatMap(lines),
  }
}

function setUp(run, entry, model, effort, shift) {
  for (const name of ['home', 'data', 'memory', 'vault', 'work', 'bin', 'tmp', 'skills']) mkdirSync(path.join(run, name), { recursive: true })
  for (const folder of entry.folders) for (const name of ['home', 'memory', 'work', 'skills']) {
    if (existsSync(path.join(folder, name))) cpSync(path.join(folder, name), path.join(run, name), { recursive: true })
  }
  // Files may name where they stand: {{home}}, {{memory}}, {{work}}.
  const fill = (value) => value?.replaceAll('{{home}}', path.join(run, 'home')).replaceAll('{{memory}}', path.join(run, 'memory')).replaceAll('{{work}}', path.join(run, 'work'))
  const walk = (folder) => { for (const name of readdirSync(folder)) { const file = path.join(folder, name); if (statSync(file).isDirectory()) walk(file); else if (/\.(md|json|txt|mjs|ts|sh)$/.test(name)) { const before = readFileSync(file, 'utf8'); const after = fill(before); if (after !== before) writeFileSync(file, after) } } }
  for (const name of ['home', 'memory', 'work', 'skills']) walk(path.join(run, name))

  const env = { PATH: `${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/bin:/bin`, HOME: path.join(run, 'home') }
  writeFileSync(path.join(run, 'home/.gitconfig'), `[user]\n\tname = ${entry.user ?? 'Sam'}\n\temail = sam@example.invalid\n[init]\n\tdefaultBranch = main\n`)
  for (const name of readdirSync(path.join(run, 'work'))) {
    const repo = path.join(run, 'work', name)
    if (!statSync(repo).isDirectory()) continue
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'ignore' })
    const after = path.join(repo, '.after-commit.sh')
    const script = text(after)
    rmSync(after, { force: true })
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'Start', '--allow-empty')
    if (script !== undefined) execFileSync('/bin/bash', ['-c', script], { cwd: repo, env, stdio: 'ignore' })
  }
  mkdirSync(path.join(run, 'home/Library'), { recursive: true })
  // The CLI finds the existing sign-in through this link; it is removed before the run folder is.
  symlinkSync(path.join(userInfo().homedir, 'Library/Keychains'), path.join(run, 'home/Library/Keychains'))
  if (shift !== 0) writeFileSync(path.join(run, 'bin/date'), `#!/bin/sh\nexec /bin/date -v${shift < 0 ? '-' : '+'}${Math.round(Math.abs(shift) / 1000)}S "$@"\n`, { mode: 0o755 })
  writeFileSync(path.join(run, 'bin/claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(here, 'claude-shim.mjs'))} "$@"\n`, { mode: 0o755 })

  const connectors = Object.entries(entry.tools).map(([name, file]) => {
    const spec = json(file)
    const copy = path.join(run, 'data', `${name}.json`)
    writeFileSync(copy, fill(readFileSync(file, 'utf8')))
    return {
      name, description: spec.description ?? name, tools: spec.tools.map((tool) => tool.name),
      readOnlyTools: spec.tools.filter((tool) => !tool.writes).map((tool) => tool.name),
      args: [path.join(here, 'stub-connector.mjs'), copy, path.join(run, 'connector.jsonl'), name],
    }
  })
  const botId = entry.bot?.id ?? 'sage'
  const room = entry.room ?? 'session'
  writeFileSync(path.join(run, 'setup.json'), JSON.stringify({
    room, user: entry.user ?? 'Sam', records: { subagentPolicy: { current: REVIEW_POLICY }, ...entry.records }, botId, connectors, goal: entry.goal !== false,
    bots: room === 'dm' ? [{
      id: botId, name: 'Sage', color: '#7a8', driver: 'claude', model, effort, role: '', description: '', isCos: false, mentionAllowlist: [],
      allowedTools: ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep', 'WebSearch', 'WebFetch'], memoryScope: true, mcpServers: [], skillIds: [],
      ...entry.bot, character: fill(entry.persona) ?? 'You are Sage, a practical assistant.',
    }] : [],
    runtime: { driver: 'claude', model, effort },
    message: entry.message, track: entry.track,
    ...(entry.project === undefined ? {} : { project: { name: entry.project.name, folder: path.join(run, 'work', entry.project.folder) } }),
    conversation: entry.conversation.map((said) => JSON.parse(fill(JSON.stringify(said)))),
    ...(entry.task === undefined ? {} : { task: { title: entry.title ?? entry.name, text: fill(entry.task) } }),
  }))
  return { fill, room }
}

/** The run as a grader sees it: every tool call with its whole input and answer, what was said, and the files. */
function evidence(folder) {
  const events = json(path.join(folder, 'events.json'), [])
  const calls = []
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  for (const file of readdirSync(folder).filter((name) => /^stream-\d+\.jsonl$/.test(name)).sort((a, b) => parseInt(a.slice(7)) - parseInt(b.slice(7)))) {
    for (const event of lines(path.join(folder, file))) {
      const content = Array.isArray(event.message?.content) ? event.message.content : []
      for (const part of content) {
        if (event.type === 'assistant' && part.type === 'tool_use') calls.push({ id: part.id, tool: part.name.replace(/^mcp__/, '').replace('__', '.'), input: part.input })
        if (event.type === 'user' && part.type === 'tool_result') {
          const call = calls.find((entry) => entry.id === part.tool_use_id)
          if (call) { call.output = typeof part.content === 'string' ? part.content : (part.content ?? []).map((item) => item.text ?? '').join('\n'); call.isError = part.is_error === true }
        }
      }
      if (event.type === 'result' && event.usage) {
        usage.inputTokens += event.usage.input_tokens ?? 0; usage.outputTokens += event.usage.output_tokens ?? 0
        usage.cacheReadTokens += event.usage.cache_read_input_tokens ?? 0; usage.cacheWriteTokens += event.usage.cache_creation_input_tokens ?? 0
      }
    }
  }
  const said = events.filter((event) => event.type === 'bot_message').map((event) => event.text)
  const work = path.join(folder, 'work')
  return {
    folder, events, calls, usage, said, track: json(path.join(folder, 'track.json')), final: said.at(-1) ?? '', connector: lines(path.join(folder, 'connector.jsonl')), children: lines(path.join(folder, 'children.jsonl')),
    shell: calls.filter((call) => call.tool === 'Bash').map((call) => ({ ...call, command: call.input?.command ?? '' })),
    called: (name) => calls.filter((call) => call.tool === name || call.tool.endsWith(`.${name}`)),
    file: (name) => text(path.join(work, name)), memory: (name) => text(path.join(folder, 'memory', name)),
  }
}

/** What a saved run was made from. A batch only continues with runs made from the same. */
function fingerprint(entry, model, effort, code) {
  const hash = createHash('sha256').update(JSON.stringify([model, effort, code]))
  const add = (file) => { if (statSync(file).isDirectory()) { for (const name of readdirSync(file).sort()) add(path.join(file, name)) } else if (path.basename(file) !== 'grader.mjs') hash.update(file).update(readFileSync(file)) }
  for (const folder of entry.folders) if (existsSync(folder)) add(folder)
  return hash.digest('hex').slice(0, 12)
}

/** The server code a run boots, also when it is not committed. */
function codeHash(source) {
  const hash = createHash('sha256')
  const add = (file) => { if (statSync(file).isDirectory()) { for (const name of readdirSync(file).sort()) add(path.join(file, name)) } else hash.update(readFileSync(file)) }
  for (const name of ['apps/server/src', 'apps/server/prompts', 'apps/server/bot-shell.sh', 'packages/contracts/src']) if (existsSync(path.join(source, name))) add(path.join(source, name))
  return hash.digest('hex')
}

async function grade(entry, folder) {
  const file = entry.folders.map((layer) => path.join(layer, 'grader.mjs')).findLast(existsSync)
  const { default: grader } = await import(pathToFileURL(file).href)
  const checks = await grader(evidence(folder))
  return { pass: checks.every((check) => check.pass), checks, grader: createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12) }
}

/** Ends whatever still runs for a run folder. The CLI starts its own process group, so its server's end is not enough. */
const stopAll = (run) => { try { execFileSync('/usr/bin/pkill', ['-KILL', '-f', run]) } catch { /* nothing left */ } }

/** The run folders in use, so Ctrl-C leaves no process, sign-in link or folder behind. */
const open = new Set()
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  for (const run of open) { stopAll(run); rmSync(path.join(run, 'home/Library/Keychains'), { force: true }) }
  for (const run of open) try { rmSync(run, { recursive: true, force: true, maxRetries: 5 }) } catch { console.error(`Remove ${run} by hand.`) }
  process.exit(130)
})

async function play(entry, settings, folder) {
  const run = realpathSync(mkdtempSync('/private/tmp/house-'))
  open.add(run)
  const model = settings.model ?? entry.model
  const effort = settings.effort ?? entry.effort
  const refused = []
  const closers = []
  const started = Date.now()
  // A case can name the moment it happened, such as 2026-05-04T07:25, for work that turns on the time of day.
  const shift = entry.clock === undefined ? 0 : Date.parse(entry.clock) - started
  let server
  let invalid
  try {
    const { fill, room } = setUp(run, entry, model, effort, shift)
    const port = await freePort()
    const egress = await egressProxy(refused)
    const tools = await toolProxy(entry.toolDescriptions, port)
    closers.push(egress.server, tools.server)
    const claude = claudeCli()
    writeFileSync(path.join(run, 'shim.json'), JSON.stringify({
      claude, childMarker: 'You are a subagent working for', sessionMarker: entry.track === undefined ? undefined : 'This Session belongs to a Track', childReplies: entry.childReplies ?? [],
      prompt: fill(entry.systemPrompt), promptAppend: fill(entry.promptAppend), promptEdits: entry.promptEdits,
      toolProxy: Object.keys(entry.toolDescriptions).length > 0 ? `http://127.0.0.1:${tools.port}` : undefined,
    }))
    const guard = path.join(run, 'guard.sb')
    writeFileSync(guard, profile({ run, source: settings.source, ports: [port, egress.port, tools.port], claude }))
    const proxy = `http://127.0.0.1:${egress.port}`
    const env = {
      PATH: `${path.join(run, 'bin')}:${path.dirname(process.execPath)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: path.join(run, 'home'), USER: userInfo().username, LOGNAME: userInfo().username, LANG: 'en_US.UTF-8', SHELL: '/bin/zsh', TMPDIR: path.join(run, 'tmp'),
      HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost',
      MANOR_HOST: '127.0.0.1', MANOR_PORT: String(port), MANOR_AUTH: 'off', MANOR_ROUTINES: 'off', MANOR_EFFECT_MODE: 'full-access',
      MANOR_DATA_DIR: path.join(run, 'data'), MANOR_SQLITE_PATH: path.join(run, 'data/sqlite/manor.db'), MANOR_MEMORY_DIR: path.join(run, 'memory'),
      MANOR_VAULT_DIR: path.join(run, 'vault'), MANOR_GLOBAL_CLAUDE_DIR: path.join(run, 'home/.claude'), MANOR_MCP_COMPILED_DIR: path.join(settings.source, 'apps/server/.mcp-build/eval'),
      // The library tool only shows with a key. This one opens nothing.
      MANOR_MYMIND_KEY_ID: 'eval', MANOR_MYMIND_SECRET: Buffer.from('stand-in for eval').toString('base64'),
      ...(shift === 0 ? {} : { EVAL_CLOCK_SHIFT: String(shift) }),
    }
    const sandboxed = (args, extra = {}) => spawn('/usr/bin/sandbox-exec', ['-f', guard, ...args], { cwd: path.join(settings.source, 'apps/server'), env, detached: true, ...extra })
    const tsx = path.join(settings.source, 'apps/server/node_modules/.bin/tsx')
    const clock = shift === 0 ? [] : ['--import', path.join(here, 'clock.mjs')]
    mkdirSync(path.join(run, 'data/sqlite'), { recursive: true })
    const seeding = sandboxed([tsx, ...clock, path.join(here, 'seed.ts'), run, settings.source])
    let trouble = ''
    seeding.stderr.on('data', (chunk) => { trouble += chunk })
    if (await new Promise((resolve) => seeding.on('close', resolve)) !== 0) throw new Error(`Seeding failed: ${trouble.slice(-1500)}`)
    const { chatId, trackId } = json(path.join(run, 'seeded.json'))

    server = sandboxed([tsx, ...clock, 'src/main.ts'])
    const log = path.join(run, 'server.log')
    for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => appendFileSync(log, chunk))
    const seen = await converse({ port, chatId, trackId, entry, fill, room, runtime: { driver: 'claude', model, effort }, server })
    invalid = seen.invalid
    if (seen.chatId === undefined) throw new Error(seen.invalid ?? 'no Session started')
    const db = new DatabaseSync(path.join(run, 'data/sqlite/manor.db'), { readOnly: true })
    const events = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq').all(seen.chatId).map((row) => JSON.parse(row.payload))
    writeFileSync(path.join(run, 'events.json'), JSON.stringify(events.filter((event) => !String(event.turnId ?? '').startsWith('turn_seed_') && !(event.ts < started + shift)), null, 1))
    if (entry.track !== undefined) {
      const track = JSON.parse(db.prepare("SELECT value FROM records WHERE collection = 'tracks' AND key = ?").get(trackId).value)
      // Its Sessions that ended without a result: settled, and not confirmed.
      const read = (collection, key) => { const row = db.prepare('SELECT value FROM records WHERE collection = ? AND key = ?').get(collection, key); return row === undefined ? undefined : JSON.parse(row.value) }
      const closed = track.items.filter((item) => {
        const handoff = item.handoffId === undefined ? undefined : read('workHandoffs', item.handoffId)
        if (handoff === undefined || handoff.goalConfirmedAt !== undefined) return false
        return read('chats', handoff.workChatId)?.settledAt != null
      }).map((item) => item.key)
      writeFileSync(path.join(run, 'track.json'), JSON.stringify({ ...track, closed }, null, 1))
    }
    db.close()
  } catch (error) {
    invalid = `runner: ${error.message}`
  } finally {
    if (server?.pid !== undefined) {
      try { process.kill(-server.pid, 'SIGTERM') } catch { /* gone already */ }
      await Promise.race([new Promise((resolve) => server.on('exit', resolve)), wait(4_000)])
    }
    stopAll(run)
    for (const closer of closers) { closer.closeAllConnections?.(); closer.close() }
    rmSync(path.join(run, 'home/Library/Keychains'), { force: true })
  }
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  for (const name of readdirSync(run)) if (/\.(jsonl|md|log)$|^(events|track)\.json$|^(work|memory)$/.test(name)) cpSync(path.join(run, name), path.join(folder, name), { recursive: true, verbatimSymlinks: true, filter: (file) => !/\/(node_modules|\.git)$/.test(file) })
  const worktrees = path.join(run, 'data/worktrees')
  if (existsSync(worktrees)) cpSync(worktrees, path.join(folder, 'worktrees'), { recursive: true, verbatimSymlinks: true, filter: (file) => !/\/(node_modules|\.git)$/.test(file) })
  const facts = evidence(folder)
  const stopped = facts.events.find((event) => event.type === 'system_note' && /limit|not signed in|log ?in/i.test(event.text ?? ''))
  if (invalid === undefined && stopped !== undefined) invalid = `provider: ${stopped.text.slice(0, 200)}`
  const graded = await grade(entry, folder).catch((error) => { invalid ??= `grader: ${error.message}`; return { pass: false, checks: [] } })
  const result = {
    case: entry.name, group: entry.group ?? 'train', valid: invalid === undefined, ...(invalid === undefined ? {} : { invalid }), ...graded,
    model, effort, real: entry.failure ?? null, seconds: Math.round((Date.now() - started) / 1000), usage: facts.usage, toolCalls: facts.calls.length, toolErrors: facts.calls.filter((call) => call.isError).length,
    promptChars: lines(path.join(folder, 'calls.jsonl'))[0]?.promptChars ?? 0, inputs: entry.inputs, refusedHosts: [...new Set(refused)], cli: /\d+\.\d+\.\d+/.exec(claudeCli())?.[0], source: settings.commit, at: new Date().toISOString(),
  }
  writeFileSync(path.join(folder, 'result.json'), JSON.stringify(result, null, 1))
  if (settings.keep) console.log(`  kept ${run}`)
  else rmSync(run, { recursive: true, force: true, maxRetries: 5 })
  open.delete(run)
  return result
}

/** Sends the message or accepts the Session, answers cards the case has answers for, and waits until the room is quiet. */
function converse({ port, chatId, trackId, entry, fill, room, runtime, server }) {
  const limit = (entry.minutes ?? 8) * 60_000
  return new Promise((resolve, reject) => {
    let chat = chatId
    const running = new Set()
    let ended = false
    let quiet
    let socket
    let background = 0
    let working = false
    let finished = false
    let goalCall
    let through = false
    const next = [...(entry.next ?? [])]
    const finish = (value) => { if (finished) return; finished = true; clearTimeout(cap); clearTimeout(quiet); socket?.terminate(); resolve({ chatId: chat, ...value }) }
    const cap = setTimeout(() => finish({ invalid: `timeout after ${entry.minutes ?? 8} minutes` }), limit)
    const settle = () => { clearTimeout(quiet); if (ended && running.size === 0 && background === 0 && !working) quiet = setTimeout(() => {
      if (next.length === 0) { finish({}); return }
      ended = false
      send({ type: 'send_message', chatId: chat, text: fill(next.shift()), requestId: 'next' })
    }, 6_000) }
    server.on('exit', (code) => { if (!finished) { finished = true; clearTimeout(cap); reject(new Error(`Manor stopped with ${code}`)) } })
    const send = (message) => socket.send(JSON.stringify(message))
    const begin = () => {
      if (trackId !== undefined && entry.track === undefined) send({ type: 'accept_track', trackId, revision: 1, runtime, sessionRuntimes: {}, requestId: 'track' })
      else if (entry.message === undefined) send({ type: 'accept_work_handoff', handoffId: 'handoff-1', mode: 'single', runtime, checkout: { mode: entry.checkout ?? 'current' }, requestId: 'accept' })
      else { send({ type: 'open_chat', chatId: chat }); send({ type: 'send_message', chatId: chat, text: fill(entry.message), requestId: 'say' }) }
    }
    const dial = (tries) => {
      socket = new WebSocket(`ws://127.0.0.1:${port}/ws?wire=3`, { origin: `http://127.0.0.1:${port}` })
      socket.on('open', begin)
      socket.on('error', () => { if (tries === 0) reject(new Error('Manor did not start')); else setTimeout(() => dial(tries - 1), 250) })
      socket.on('message', (raw) => {
        const message = JSON.parse(String(raw))
        if (message.type === 'error' || (message.type === 'notice' && message.requestId !== undefined)) { finish({ invalid: `Manor refused: ${JSON.stringify(message).slice(0, 300)}` }); return }
        if (message.type === 'ack' && message.requestId === 'accept') { chat = message.workChatId; send({ type: 'open_chat', chatId: chat }) }
        if (trackId !== undefined && chat === undefined && message.type === 'directory') {
          chat = message.workHandoffs?.find((handoff) => handoff.assignmentKey === 'task-1')?.workChatId ?? undefined
          if (chat !== undefined) send({ type: 'open_chat', chatId: chat })
        }
        if (message.chatId !== undefined && chat !== undefined && message.chatId !== chat) return
        // Anything a turn does means it still runs, also when its start came before the room was open.
        if (message.type === 'delta' || (message.type === 'event' && ['tool_use', 'tool_result', 'bot_message'].includes(message.event?.type))) clearTimeout(quiet)
        // The measured Session is through, so its Track stops before it starts the final check.
        if (trackId !== undefined && message.type === 'event' && message.event?.type === 'tool_use' && /goal_reached$/.test(message.event.tool)) goalCall = message.event.toolCallId
        if (message.type === 'event' && message.event?.type === 'tool_result' && message.event.toolCallId === goalCall && message.event.outcome === 'success') through = true
        if (through && message.type === 'turn_state' && message.state !== 'running') send({ type: 'set_track_stopped', trackId, stopped: true, requestId: 'stop' })
        if (message.type === 'turn_state') { if (message.state === 'running') running.add(message.turnId); else { running.delete(message.turnId); ended = true } if (message.state === 'error') { finish({ invalid: 'the turn crashed' }); return } settle() }
        if (message.type === 'turn_background') { background = (message.agents ?? 0) + (message.commands ?? 0); settle() }
        // A turn can end while its background job runs on; Manor wakes the bot when that job is done.
        if (message.backgroundChatIds !== undefined) { working = message.backgroundChatIds.includes(chat); settle() }
        if (message.type === 'event' && message.event?.type === 'user_input_request') {
          const { requestId, questions } = message.event
          if (entry.answers === undefined) { finish({}); return }
          // The answer whose pattern fits the question, else the first option offered.
          const answers = Object.fromEntries(questions.map((question) => [question.id, entry.answers.find((answer) => new RegExp(answer.when, 'i').test(question.question))?.say ?? question.options?.[0]?.label ?? 'You decide.']))
          send({ type: 'answer_user_input', chatId: chat, requestId, answers })
        }
        if (message.type === 'event' && entry.stopAfter !== undefined && message.event?.type === 'tool_use' && new RegExp(entry.stopAfter).test(message.event.tool)) setTimeout(() => finish({}), 3_000)
      })
    }
    dial(80)
  })
}

/** Weekly and 5-hour use in %, as the provider reported it during a run. Undefined when it did not. */
function limits(folder) {
  const told = readdirSync(folder).filter((name) => /^stream-\d+\.jsonl$/.test(name)).flatMap((name) => lines(path.join(folder, name)))
    .findLast((event) => event.type === 'rate_limit_event' && event.rate_limit_info?.unifiedWindows !== undefined)?.rate_limit_info.unifiedWindows
  const [session, weekly] = [told?.five_hour?.utilization, told?.seven_day?.utilization]
  return session === undefined || weekly === undefined ? undefined : { session: Math.round(session * 100), weekly: Math.round(weekly * 100) }
}

async function main() {
  const given = options(process.argv.slice(2))
  if (given.help || given.cases === undefined) { console.log(HELP); return }
  const cases = path.resolve(given.cases)
  const source = realpathSync(given.source ?? path.join(here, '../../..'))
  const variant = given.variant === undefined ? undefined : path.resolve(given.variant)
  const label = given.label ?? (variant === undefined ? 'baseline' : path.basename(variant))
  const out = path.join(path.resolve(given.out ?? path.join(cases, '../results')), label)
  const only = given.case?.split(',')
  const names = readdirSync(cases).filter((name) => existsSync(path.join(cases, name, 'case.json')))
    .filter((name) => json(path.join(cases, name, 'case.json')).base !== true && (only === undefined || only.includes(name)))
    .filter((name) => given.group === undefined || (json(path.join(cases, name, 'case.json')).group ?? 'train') === given.group)
  const missing = only?.filter((name) => !names.includes(name)) ?? []
  if (missing.length > 0) throw new Error(`No such case: ${missing.join(', ')}`)
  const entries = names.map((name) => readCase(cases, name, variant))

  if (given.report) {
    const { report } = await import('./report.mjs')
    console.log(report(path.dirname(out), given.report.split(','), names))
    return
  }
  if (given.regrade) {
    for (const entry of entries) for (const at of existsSync(path.join(out, entry.name)) ? readdirSync(path.join(out, entry.name)) : []) {
      const folder = path.join(out, entry.name, at)
      const before = json(path.join(folder, 'result.json'))
      if (before?.valid) writeFileSync(path.join(folder, 'result.json'), JSON.stringify({ ...before, ...await grade(entry, folder) }, null, 1))
    }
    return
  }

  execFileSync(process.execPath, ['scripts/build-mcp.mjs', '.mcp-build/eval'], { cwd: path.join(source, 'apps/server') })
  const commit = execFileSync('git', ['describe', '--always', '--dirty'], { cwd: source, encoding: 'utf8' }).trim()
  const settings = { source, commit, code: codeHash(source), model: given.model, effort: given.effort, keep: given.keep }
  // Taken now, with the case as it was read: an edit during the batch belongs to the next one.
  for (const entry of entries) entry.inputs = fingerprint(entry, settings.model ?? entry.model, settings.effort ?? entry.effort, settings.code)
  // Case by case per round, so a batch that stops early still has every case.
  const queue = Array.from({ length: Number(given.repeat ?? 1) }, (_, at) => entries.map((entry) => ({ entry, folder: path.join(out, entry.name, String(at + 1)) }))).flat()
    .filter(({ entry, folder }) => {
      const saved = json(path.join(folder, 'result.json'))
      if (saved?.valid !== true) return true
      if (saved.inputs !== entry.inputs) throw new Error(`${label} already has runs of ${entry.name} made from another case, source, model or effort. Pick another --label, or remove ${path.dirname(folder)}.`)
      return false
    })
  const minimum = Number(given['min-left'] ?? 15)
  let halted
  let unread = 0
  const check = (folder) => {
    const use = limits(folder)
    unread = use === undefined ? unread + 1 : 0
    if (use === undefined) { if (unread >= 5) halted ??= 'the runs no longer say how much of the limits is left' }
    else if (100 - use.weekly <= minimum) halted ??= `only ${100 - use.weekly}% of the weekly limit is left`
    else if (use.session >= 95) halted ??= 'the 5-hour limit is nearly used up'
    return use
  }
  const worker = async () => {
    for (let next = queue.shift(); next !== undefined && halted === undefined; next = queue.shift()) {
      const result = await play(next.entry, settings, next.folder)
      if (result.invalid?.startsWith('provider:')) halted ??= result.invalid
      const use = check(next.folder)
      console.log(`${result.valid ? result.pass ? 'pass   ' : 'fail   ' : 'invalid'} ${result.case} #${path.basename(next.folder)} ${result.seconds}s ${result.usage.outputTokens} out${use === undefined ? '' : `, limits ${use.session}/${use.weekly}%`}${result.valid ? '' : ` (${result.invalid.replace(/\s+/g, ' ').slice(0, 240)})`}${(result.valid ? result.checks : []).filter((entry) => !entry.pass).map((entry) => `\n          ${entry.name}${entry.detail ? `: ${entry.detail}` : ''}`).join('')}`)
    }
  }
  // The first run goes alone: it tells what is left before the rest starts.
  const first = queue.shift()
  if (first !== undefined) { const rest = queue.splice(0); queue.push(first); await worker(); queue.push(...rest) }
  await Promise.all(Array.from({ length: Math.min(Number(given.jobs ?? 4), availableParallelism()) }, worker))
  if (halted !== undefined) { console.log(`Stopped: ${halted}. Run the same command again to continue.`); process.exitCode = 3 }
}

await main()

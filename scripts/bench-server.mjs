#!/usr/bin/env node
/**
 * Memory, CPU and processes of the Manor server on an isolated house in /tmp, never on
 * ~/.manor or port 43179. The bundled server runs with the flags of the installed one on a
 * made-up busy house (`apps/server/scripts/seed-bench-server.ts`). The provider CLI is a
 * stand-in that connects to every connector as the real one does, so a turn starts the same
 * helper processes and costs nothing.
 *
 *   node scripts/bench-server.mjs                 # build, seed, then one round
 *   node scripts/bench-server.mjs --skip-build    # reuse the bundle in <dir>
 *   node scripts/bench-server.mjs --soak 20       # 20 minutes of turns without a pause
 *
 * A round reads the server after its start, at rest, during one turn, during one turn that
 * calls a connector, during five turns at once, and at rest again. Memory is the physical
 * footprint. `git` counts the Git processes the server started.
 */
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { toMb } from './lib/memoryRecorder.mjs'

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: '/tmp/manor-bench-server' },
    port: { type: 'string', default: '43188' },
    'skip-build': { type: 'boolean', default: false },
    soak: { type: 'string' },
    inspect: { type: 'string' },
    out: { type: 'string' },
  },
})
const DIR = resolve(args.dir)
const PORT = Number(args.port)
if (!DIR.startsWith('/tmp/')) throw new Error('--dir must live under /tmp')
if (!Number.isInteger(PORT) || PORT < 1024 || PORT === 43179) throw new Error('--port must be free, and never the live app')

const BUNDLE = join(DIR, 'server')
const SEED = join(DIR, 'seed')
const RUN = join(DIR, 'run')
const METER = join(RUN, 'meter.json')
let running
let stopping
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = (message) => console.error(`[bench-server] ${message}`)
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

function prepare() {
  if (!args['skip-build']) {
    execFileSync('node', [join(REPO, 'apps/server/scripts/build-bundle.mjs'), BUNDLE], { stdio: ['ignore', 'ignore', 'inherit'] })
    for (const stale of [SEED, join(DIR, 'repo')]) rmSync(stale, { recursive: true, force: true })
  }
  if (!existsSync(SEED)) {
    log('seeding')
    // The shared connector rows name the bundle's own files, so the seed belongs to one bundle.
    writeFileSync(join(DIR, 'seed.json'), execFileSync(join(REPO, 'apps/server/node_modules/.bin/tsx'), [
      join(REPO, 'apps/server/scripts/seed-bench-server.ts'), join(SEED, 'manor.db'), join(DIR, 'repo'), join(REPO, 'scripts/bench-server/connector.mjs'),
    ], { env: { ...process.env, MANOR_MCP_COMPILED_DIR: join(BUNDLE, 'mcp') }, stdio: ['ignore', 'pipe', 'inherit'] }))
  }
  rmSync(RUN, { recursive: true, force: true })
  cpSync(SEED, join(RUN, 'sqlite'), { recursive: true })
  const bin = join(RUN, 'bin')
  mkdirSync(bin, { recursive: true })
  // First on PATH, so no provider the Mac has installed is ever found.
  writeFileSync(join(bin, 'claude'), readFileSync(join(REPO, 'scripts/bench-server/provider.mjs')))
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}')
  for (const name of ['codex', 'grok', 'cursor-agent', 'agy']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n')
  for (const name of ['claude', 'codex', 'grok', 'cursor-agent', 'agy']) chmodSync(join(bin, name), 0o755)
  symlinkNode(bin)
}

/** The stand-in starts through `env node`, which must be the Node that runs this bench. */
function symlinkNode(bin) {
  execFileSync('ln', ['-s', process.execPath, join(bin, 'node')])
}

async function startServer() {
  if (await fetch(`http://127.0.0.1:${PORT}/health`).catch(() => undefined)) throw new Error(`port ${PORT} is in use`)
  const child = spawn(process.execPath, [
    '--optimize-for-size', ...(args.inspect === undefined ? [] : [`--inspect=${args.inspect}`]),
    '--import', join(REPO, 'scripts/bench-server/meter.mjs'), join(BUNDLE, 'dist/main.mjs'),
  ], {
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      HOME: join(RUN, 'home'),
      USER: 'bench',
      LANG: 'en_US.UTF-8',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      PATH: `${join(RUN, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      METER_FILE: METER,
      MANOR_STORE: 'sqlite',
      MANOR_SQLITE_PATH: join(RUN, 'sqlite/manor.db'),
      MANOR_DATA_DIR: RUN,
      MANOR_AUTH: 'off',
      MANOR_EFFECT_MODE: 'full-access',
      MANOR_HOST: '127.0.0.1',
      MANOR_PORT: String(PORT),
      MANOR_REMINDERS: 'off',
      // Placeholders, and a mail host on this Mac that nothing answers.
      MANOR_MAIL_IMAP_USER: 'bench@example.invalid',
      MANOR_MAIL_IMAP_PASSWORD: 'bench',
      MANOR_MAIL_IMAP_HOST: '127.0.0.1',
      MANOR_MAIL_IMAP_PORT: '1',
      MANOR_ICLOUD_CALDAV_USER: 'bench',
      MANOR_ICLOUD_CALDAV_PASSWORD: 'bench',
    },
  })
  let errors = ''
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-8_000) })
  running = child
  const from = Date.now()
  while (Date.now() - from < 60_000) {
    if (child.exitCode !== null) throw new Error(`the server exited:\n${errors}`)
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((answer) => answer.ok, () => false)) return { child, readyMs: Date.now() - from, errors: () => errors }
    await sleep(50)
  }
  throw new Error(`the server never answered:\n${errors}`)
}

/** Asks first: connectors run in groups of their own, so only the server can stop them. */
const stopServer = () => (stopping ??= stop(running))

async function stop(child) {
  if (child === undefined || child.exitCode !== null) return
  const gone = new Promise((done) => child.once('exit', done))
  child.kill('SIGTERM')
  await Promise.race([gone, sleep(15_000)])
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
}

/** The server's own CPU time, heap and count of started processes. */
async function meter(pid) {
  const asked = Date.now()
  process.kill(pid, 'SIGUSR2')
  for (;;) {
    await sleep(25)
    try {
      const read = JSON.parse(readFileSync(METER, 'utf8'))
      if (read.at >= asked) return { at: read.at, cpuMs: read.cpuMs, heapMb: toMb(read.heapUsed), git: read.started.git ?? 0 }
    } catch {}
    if (Date.now() - asked > 60_000) throw new Error('the server did not answer the meter')
  }
}

function roleOf(command) {
  if (/\/bin\/claude\b/.test(command)) return 'provider'
  if (/\/mcp\/\w+Mcp\.mjs/.test(command)) return command.includes('effectProxyMcp') ? 'proxy' : 'shared connector'
  if (command.includes('bench-server/connector.mjs')) return 'connector'
  return 'other'
}

/** Footprint and count per role of everything under the server. */
function processes(serverPid) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return found === null ? [] : [{ pid: Number(found[1]), ppid: Number(found[2]), command: found[3] }]
  })
  const roles = new Map([[serverPid, 'server']])
  const walk = (parent) => {
    for (const row of rows) {
      if (row.ppid !== parent || roles.has(row.pid)) continue
      roles.set(row.pid, roleOf(row.command))
      walk(row.pid)
    }
  }
  walk(serverPid)
  const file = join(RUN, 'footprint.json')
  // A Git process may end between the two reads; footprint then skips it.
  try { execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-j', file, ...[...roles.keys()].flatMap((pid) => ['-p', String(pid)])], { stdio: 'ignore', timeout: 30_000 }) } catch {}
  const out = {}
  for (const one of JSON.parse(readFileSync(file, 'utf8')).processes ?? []) {
    const role = roles.get(one.pid) ?? 'other'
    const sum = (out[role] ??= { count: 0, mb: 0 })
    sum.count += 1
    sum.mb = Number((sum.mb + toMb(one.footprint ?? 0)).toFixed(1))
  }
  return out
}

/** A client that keeps the directory and tells when a chat's turn speaks and ends. */
async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws?wire=2`)
  const waiting = new Map()
  let bytes = 0
  socket.addEventListener('message', (event) => {
    bytes += String(event.data).length
    const message = JSON.parse(String(event.data))
    const turn = waiting.get(message.chatId)
    if (turn === undefined) return
    if (message.type === 'delta') turn.spoke()
    if (message.type === 'turn_state' && ['done', 'error', 'stopped'].includes(message.state)) {
      waiting.delete(message.chatId)
      turn.ended(message.state)
    }
  })
  await new Promise((done, failed) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', failed, { once: true })
  })
  return {
    bytes: () => bytes,
    close: () => socket.close(),
    turn(chatId, text) {
      const sent = performance.now()
      let spoke
      const first = new Promise((done) => { spoke = () => done(Math.round(performance.now() - sent)) })
      const end = new Promise((done) => waiting.set(chatId, { spoke, ended: done }))
      socket.send(JSON.stringify({ type: 'send_message', chatId, text }))
      return { first, end }
    },
  }
}

const providerTurns = () => {
  const file = join(RUN, 'bin/turns.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []
}

async function main() {
  prepare()
  const { dms } = JSON.parse(readFileSync(join(DIR, 'seed.json'), 'utf8'))
  const server = await startServer()
  const pid = server.child.pid
  const client = await connect()
  const report = { commit: JSON.parse(readFileSync(join(BUNDLE, 'build-info.json'), 'utf8')).commit, readyMs: server.readyMs }
  const step = async (name, work) => {
    const before = await meter(pid)
    const found = await work()
    const after = await meter(pid)
    report[name] = { ...found, seconds: Math.round((after.at - before.at) / 1000), cpuMs: after.cpuMs - before.cpuMs, git: after.git - before.git, heapMb: after.heapMb }
    log(`${name}: ${JSON.stringify(report[name])}`)
  }
  /** Until the server started no Git process for five seconds, or the limit went by. */
  const settle = async (limitMs = 60_000) => {
    const until = Date.now() + limitMs
    for (let last = -1, quiet = 0; quiet < 5 && Date.now() < until;) {
      await sleep(1_000)
      const { git } = await meter(pid)
      quiet = git === last ? quiet + 1 : 0
      last = git
    }
  }
  const ended = async (turn) => {
    const state = await turn.end
    if (state !== 'done') throw new Error(`a turn ended as ${state}:\n${server.errors()}`)
  }
  const during = async (turns, at) => {
    await Promise.all(turns.map((turn) => turn.first))
    await sleep(at)
    const sampled = processes(pid)
    await Promise.all(turns.map(ended))
    await sleep(2_000)
    return { processes: sampled, twoSecondsLater: processes(pid) }
  }

  if (args.soak === undefined) {
    await step('start', async () => { await settle(180_000); return { processes: processes(pid) } })
    await step('rest', async () => { await sleep(60_000); return { processes: processes(pid) } })
    await step('ten short turns', async () => {
      const first = []
      for (let at = 0; at < 10; at += 1) {
        const turn = client.turn(dms[0], `Short turn ${at}`)
        first.push(await turn.first)
        await ended(turn)
      }
      return { firstWordMs: median(first), slowestMs: Math.max(...first) }
    })
    await step('settled', async () => { await settle(); await sleep(50_000); return {} })
    await step('one turn', () => during([client.turn(dms[1], 'One turn hold:12000')], 6_000))
    await step('one turn with a call', () => during([client.turn(dms[1], 'One turn call:bench-data.read hold:12000')], 6_000))
    await step('five turns', () => during(dms.map((chat, at) => client.turn(chat, `Turn hold:15000${at < 2 ? ' call:bench-data.read' : ''}`)), 6_000))
    await step('rest again', async () => { await settle(); await sleep(60_000); return { processes: processes(pid) } })
  } else {
    await step('start', async () => { await settle(180_000); return { processes: processes(pid) } })
    const until = Date.now() + Number(args.soak) * 60_000
    let turns = 0
    const samples = []
    const busy = Promise.all(dms.map(async (chat, at) => {
      while (Date.now() < until) {
        await ended(client.turn(chat, `Soak turn hold:300${(turns + at) % 3 === 0 ? ' call:bench-data.read' : ''}`))
        turns += 1
      }
    }))
    await step('soak', async () => {
      while (Date.now() < until) {
        await sleep(30_000)
        const { server: own, ...rest } = processes(pid)
        const { heapMb, cpuMs } = await meter(pid)
        samples.push({ turns, serverMb: own.mb, heapMb, cpuMs, children: Object.values(rest).reduce((sum, role) => sum + role.count, 0) })
        log(JSON.stringify(samples.at(-1)))
      }
      await busy
      return { turns, samples }
    })
    await step('rest again', async () => { await settle(); await sleep(60_000); return { processes: processes(pid) } })
  }
  const played = providerTurns()
  report.connectMs = median(played.map((turn) => turn.connectedMs))
  report.failures = [...new Set(played.flatMap((turn) => turn.failures))]
  report.clientMb = toMb(client.bytes())
  client.close()

  await stopServer()
  await sleep(500)
  // Everything the server started has this run's folder or the bench connector on its command line.
  report.leftAfterStop = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n')
    .filter((line) => line.includes(DIR) && line.includes('Mcp.mjs') || line.includes(RUN) || line.includes('bench-server/connector.mjs')).length
  console.log(JSON.stringify(report, null, 2))
  if (args.out !== undefined) writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`)
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void stopServer().finally(() => process.exit(1)) })
try {
  await main()
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await stopServer()
}
process.exit()

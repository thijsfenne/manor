#!/usr/bin/env node
// Streaming load benchmark: RAM and renderer work while several Sessions stream at once.
//
//   node scripts/bench-streaming.mjs                     build, then run every scenario three times
//   node scripts/bench-streaming.mjs --skip-build        reuse the last build in the bench folder
//   node scripts/bench-streaming.mjs --runs 1 --scenarios 5x3 --label after --out /tmp/after.json
//   node scripts/bench-streaming.mjs --runs 1 --scenarios 10x4 --trace /tmp/stream   a DevTools trace per run
//   node scripts/bench-streaming.mjs --behind              the one on screen stays still
//
// Each run starts a fresh, isolated Manor: the bundled server under Electron's Node
// (memory store, mock driver, auth off, its own HOME) and the desktop shell from this
// checkout with its own profile, both under the bench folder (default /tmp/manor-bench).
// Nothing reads or writes ~/.manor, the live app on 43179 or a provider sign-in.
//
// A scenario `NxK` creates N standalone Sessions with a finished reply each, opens every
// one in the window and leaves the last one on screen. The window keeps only that one and
// the two before it in memory (`threadEviction.ts`), so N above 3 adds sidebar rows and
// stored history, not threads held by the page. It then streams a long mock reply in K of
// them at once: the one on screen and K-1 behind it. With `--behind` all K stream behind
// it and the screen holds a finished reply, which isolates what background work costs:
// sidebar marks and store updates.
// Measured over the middle of the stream:
//   - resident memory (RSS) of every process in the Electron tree plus the server,
//     sampled each second, mean and peak, also split by process role;
//   - renderer layout, style, script and task time per second, from the page's
//     Chromium performance counters, plus JS heap and DOM node count;
//   - CPU time of the renderer and of the whole tree, from `ps`, which a busy Mac
//     distorts far less than the wall-clock durations above.
//
// Needs the verify-manor helpers for Playwright (`npm ci` in .cursor/skills/verify-manor).
// The window shows on screen; Chromium's occlusion and background throttling are off, so
// another window on top does not change the numbers.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values: args } = parseArgs({
  options: {
    scenarios: { type: 'string', default: '5x3,10x4' },
    runs: { type: 'string', default: '3' },
    dir: { type: 'string', default: '/tmp/manor-bench' },
    port: { type: 'string', default: '43171' },
    'cdp-port': { type: 'string', default: '9347' },
    'skip-build': { type: 'boolean', default: false },
    behind: { type: 'boolean', default: false },
    label: { type: 'string', default: 'run' },
    out: { type: 'string' },
    trace: { type: 'string' },
    'warmup-s': { type: 'string', default: '4' },
    'measure-s': { type: 'string', default: '20' },
    'history-lines': { type: 'string', default: '40' },
  },
})

const BENCH = resolve(args.dir)
const underTmp = (path) => path.startsWith('/tmp/') || path.startsWith('/private/tmp/')
if (!underTmp(BENCH)) fail('--dir must live under /tmp')
/** A whole number from an option, at least `min`. */
function count(name, min = 1) {
  const value = Number(args[name])
  if (!Number.isInteger(value) || value < min) fail(`--${name} must be a whole number of at least ${min}`)
  return value
}
const PORT = count('port')
const CDP_PORT = count('cdp-port')
const ORIGIN = `http://127.0.0.1:${PORT}`
if (PORT === 43179 || CDP_PORT === 43179) fail('43179 is the live app')
const WEB_DIST = join(BENCH, 'web')
const SERVER_BUNDLE = join(BENCH, 'server')
const RUNS = count('runs')
const WARMUP_MS = count('warmup-s') * 1000
// Memory and CPU are sampled once a second, and CPU needs two samples.
const MEASURE_MS = count('measure-s', 3) * 1000
const HISTORY_LINES = count('history-lines')
// 200 lines of four deltas at the mock's 40ms: about 32 seconds of streaming per chat.
// The measured window has to end before the replies do, which `runScenario` checks.
const STREAM_PROMPT = 'reply of 200 lines'
if (HISTORY_LINES > 200) fail('--history-lines goes up to 200, the mock reply cap')
if (WARMUP_MS + MEASURE_MS > 30_000) fail('--warmup-s plus --measure-s must stay under the 30 second stream')
const SCENARIOS = args.scenarios.split(',').map((spec) => {
  const [total, streaming] = spec.split('x').map(Number)
  const most = args.behind ? total - 1 : total
  if (!Number.isInteger(total) || !Number.isInteger(streaming) || streaming < 1 || streaming > most) fail(`scenario ${spec} is not NxK with 1 <= K <= ${args.behind ? 'N-1' : 'N'}`)
  return [total, streaming]
})

const requireDesktop = createRequire(join(REPO, 'apps/desktop/package.json'))
const ELECTRON = requireDesktop('electron')
const requireVerify = createRequire(join(REPO, '.cursor/skills/verify-manor/package.json'))
let chromium
try {
  ;({ chromium } = requireVerify('playwright'))
} catch {
  fail('Playwright is missing. Run `npm ci` in .cursor/skills/verify-manor first.')
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
function fail(message) {
  console.error(`bench: ${message}`)
  process.exit(1)
}
const log = (message) => console.error(`[bench] ${message}`)

// Server and desktop run as their own process groups, so a stop takes their helpers too.
// Every group is tracked from its spawn until it is gone, and Ctrl-C stops them all.
const groups = new Set()
function spawnGroup(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true })
  groups.add(child)
  // A failed spawn leaves exitCode null, so the start waits time out and throw.
  child.on('error', (error) => log(`could not start ${command}: ${error.message}`))
  return child
}
function signalGroup(child, signal) {
  try { process.kill(-child.pid, signal) } catch {}
}
async function stopGroups() {
  for (const child of groups) signalGroup(child, 'SIGTERM')
  const start = Date.now()
  while ([...groups].some((child) => child.exitCode === null && child.signalCode === null) && Date.now() - start < 8000) await sleep(100)
  // The leader may be gone while a helper of its group lingers; the group signal reaches it.
  for (const child of groups) signalGroup(child, 'SIGKILL')
  groups.clear()
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    for (const child of groups) signalGroup(child, 'SIGKILL')
    process.exit(130)
  })
}

function portListening(port) {
  try {
    execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function build() {
  log('building the web app (auth off) into the bench folder')
  const web = join(REPO, 'apps/web')
  const viteRoot = resolve(createRequire(join(web, 'package.json')).resolve('vite/package.json'), '..')
  const { build: viteBuild } = await import(pathToFileURL(join(viteRoot, 'dist/node/index.js')).href)
  Object.assign(process.env, { VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '', VITE_MANOR_WS: '', VITE_MANOR_AUTH: 'off' })
  await viteBuild({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'error', build: { outDir: WEB_DIST, emptyOutDir: true, reportCompressedSize: false } })
  log('bundling the server')
  execFileSync('node', [join(REPO, 'apps/server/scripts/build-bundle.mjs'), SERVER_BUNDLE], { cwd: join(REPO, 'apps/server'), stdio: 'inherit' })
  log('building the desktop shell')
  execFileSync('pnpm', ['--filter', '@manor/desktop', 'build'], { cwd: REPO, stdio: 'inherit' })
}

/** `ps` CPU time, `[[D-]H:]M:SS.cc`, in seconds. */
function cpuSeconds(text) {
  const [days, clock] = text.includes('-') ? text.split('-') : ['0', text]
  return Number(days) * 86400 + clock.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

/** Every process as pid, parent pid, RSS in KB, CPU seconds so far and command. */
function processTable() {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,time=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return out.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    return match === null ? [] : [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpu: cpuSeconds(match[4]), command: match[5] }]
  })
}

function treeOf(table, rootPid) {
  const byParent = new Map()
  for (const row of table) byParent.set(row.ppid, [...(byParent.get(row.ppid) ?? []), row])
  const seen = []
  const walk = (pid) => {
    const row = table.find((candidate) => candidate.pid === pid)
    if (row !== undefined) seen.push(row)
    for (const child of byParent.get(pid) ?? []) walk(child.pid)
  }
  walk(rootPid)
  return seen
}

function electronRole(command) {
  if (command.includes('--type=renderer')) return 'renderer'
  if (command.includes('--type=gpu-process')) return 'gpu'
  if (command.includes('--type=utility')) return 'utility'
  return command.includes('--type=') ? 'other' : 'main'
}

function sampleMemory(electronPid, serverPid) {
  const table = processTable()
  const shell = treeOf(table, electronPid).map((row) => ({ row, role: electronRole(row.command) }))
  const backend = treeOf(table, serverPid).map((row) => ({ row, role: row.pid === serverPid ? 'server' : 'server-child' }))
  const rows = [...shell, ...backend]
  const byRole = {}
  const cpuByPid = new Map()
  let total = 0
  for (const { row, role } of rows) {
    const mb = row.rssKb / 1024
    byRole[role] = (byRole[role] ?? 0) + mb
    cpuByPid.set(row.pid, { role, cpu: row.cpu })
    total += mb
  }
  return { at: performance.now(), total, byRole, cpuByPid, processes: rows.length }
}

/** A plain client on the bench server: makes Sessions and sends their messages, like a second window. */
async function openDriverSocket() {
  const socket = new WebSocket(`${ORIGIN.replace('http', 'ws')}/ws?wire=2`)
  const state = { directory: null, turnEnds: [] }
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.type === 'directory') state.directory = message
    if (message.type === 'turn_state' && message.state !== 'running') state.turnEnds.push(message.chatId)
  })
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const send = (message) => socket.send(JSON.stringify(message))
  const waitFor = async (check, timeoutMs, what) => {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      const value = check()
      if (value) return value
      await sleep(50)
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  return { socket, state, send, waitFor }
}

async function startServer(runDir) {
  if (portListening(PORT)) throw new Error(`port ${PORT} is taken; pick another with --port`)
  const home = join(runDir, 'home')
  mkdirSync(home, { recursive: true })
  const env = {
    HOME: home, USER: process.env.USER ?? '', LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR ?? '/tmp',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    ELECTRON_RUN_AS_NODE: '1',
    MANOR_STORE: 'memory', MANOR_DRIVER: 'mock', MANOR_AUTH: 'off', MANOR_EFFECT_MODE: 'full-access',
    MANOR_DATA_DIR: join(runDir, 'data'), MANOR_HOST: '127.0.0.1', MANOR_PORT: String(PORT), MANOR_WEB_DIST: WEB_DIST,
  }
  const child = spawnGroup(ELECTRON, [join(SERVER_BUNDLE, 'dist/main.mjs')], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000) })
  const start = Date.now()
  while (Date.now() - start < 60_000) {
    if (child.exitCode !== null) throw new Error(`the server stopped while starting:\n${stderr}`)
    try {
      if ((await fetch(`${ORIGIN}/health`)).ok) return child
    } catch {}
    await sleep(200)
  }
  throw new Error(`the server did not answer on ${PORT}:\n${stderr}`)
}

function startDesktop(runDir) {
  if (portListening(CDP_PORT)) throw new Error(`port ${CDP_PORT} is taken; pick another with --cdp-port`)
  const env = {
    HOME: join(runDir, 'home'), USER: process.env.USER ?? '', LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR ?? '/tmp', PATH: process.env.PATH,
    MANOR_DATA_DIR: join(runDir, 'data'), MANOR_DESKTOP_URL: `${ORIGIN}/`,
  }
  return spawnGroup(ELECTRON, [
    join(REPO, 'apps/desktop'),
    `--user-data-dir=${join(runDir, 'desktop')}`,
    `--remote-debugging-port=${CDP_PORT}`,
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion',
  ], { env, stdio: 'ignore' })
}

async function connectPage() {
  const start = Date.now()
  while (Date.now() - start < 60_000) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`)
      for (const context of browser.contexts()) {
        const page = context.pages().find((candidate) => candidate.url().startsWith(`${ORIGIN}/`))
        if (page !== undefined) return { browser, page }
      }
      await browser.close()
    } catch {}
    await sleep(300)
  }
  throw new Error('the desktop window never loaded the bench origin')
}

const METRICS = ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration', 'JSHeapUsedSize', 'Nodes', 'LayoutCount', 'RecalcStyleCount']
async function readMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(metrics.filter((metric) => METRICS.includes(metric.name)).map((metric) => [metric.name, metric.value]))
}

// Timeline plus JS samples, the set the DevTools Performance panel records.
const TRACE_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing']
async function startTrace(cdp) {
  await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: TRACE_CATEGORIES, excludedCategories: ['*'] } })
}

async function endTrace(cdp, file) {
  const done = new Promise((resolveDone) => cdp.once('Tracing.tracingComplete', resolveDone))
  await cdp.send('Tracing.end')
  const { stream } = await done
  let text = ''
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle: stream })
    text += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data
    if (chunk.eof) break
  }
  await cdp.send('IO.close', { handle: stream })
  writeFileSync(file, text)
  log(`trace written to ${file}`)
}

async function runScenario(total, streaming, runIndex) {
  const runDir = join(BENCH, `run-${total}x${streaming}-${runIndex}`)
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })
  let browser
  try {
    const server = await startServer(runDir)
    const driver = await openDriverSocket()
    await driver.waitFor(() => driver.state.directory, 10_000, 'the first directory')
    const project = driver.state.directory.projects.find((candidate) => candidate.name === 'Manor') ?? driver.state.directory.projects[0]
    if (project === undefined) throw new Error('the fixture has no project')

    // N Sessions, each with one finished reply, so every transcript has history to lay out.
    const chatIds = []
    for (let index = 0; index < total; index += 1) {
      const known = new Set(driver.state.directory.chats.map((chat) => chat.id))
      driver.send({ type: 'create_chat', projectId: project.id, mode: 'single', openingMessage: { text: `Bench ${index + 1}: reply of ${HISTORY_LINES} lines` } })
      const chat = await driver.waitFor(() => driver.state.directory.chats.find((candidate) => !known.has(candidate.id) && candidate.projectId === project.id), 10_000, 'the new Session')
      chatIds.push(chat.id)
    }
    await driver.waitFor(() => chatIds.every((id) => driver.state.turnEnds.includes(id)), 120_000, 'the history replies')

    const desktop = startDesktop(runDir)
    const connected = await connectPage()
    browser = connected.browser
    const { page } = connected
    await page.getByRole('navigation', { name: 'Destinations' }).waitFor({ timeout: 60_000 })
    await page.getByRole('navigation', { name: 'Destinations' }).getByRole('button', { name: 'Sessions', exact: true }).click()

    // Open every Session in turn, oldest first, so the newest stays on screen.
    const titles = chatIds.map((id) => driver.state.directory.chats.find((chat) => chat.id === id)?.title ?? '')
    const list = page.getByRole('navigation', { name: 'Sessions navigation' })
    for (let index = 0; index < total; index += 1) {
      await list.getByRole('button', { name: `Open ${titles[index]}`, exact: true }).click()
      await page.getByText(`Line ${HISTORY_LINES}, a few words of streamed text.`).first().waitFor({ timeout: 20_000 })
      await sleep(300)
    }
    const front = chatIds[total - 1]
    await sleep(3000)

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable', { timeDomain: 'timeTicks' })
    // The word fade only runs without Reduce Motion, so a Mac with it on would measure less.
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })

    const idleMemory = []
    for (let tick = 0; tick < 5; tick += 1) {
      idleMemory.push(sampleMemory(desktop.pid, server.pid))
      await sleep(1000)
    }

    // The one on screen streams, plus K-1 of the others behind it; with --behind, K of the others.
    const streamIds = args.behind ? chatIds.slice(0, streaming) : [front, ...chatIds.slice(0, streaming - 1)]
    const endsBefore = driver.state.turnEnds.length
    for (const id of streamIds) driver.send({ type: 'send_message', chatId: id, text: STREAM_PROMPT })
    await sleep(WARMUP_MS)
    if (args.trace !== undefined) await startTrace(cdp)
    const before = await readMetrics(cdp)
    const startedAt = performance.now()
    const memory = []
    while (performance.now() - startedAt < MEASURE_MS) {
      memory.push(sampleMemory(desktop.pid, server.pid))
      await sleep(1000)
    }
    const after = await readMetrics(cdp)
    const seconds = (performance.now() - startedAt) / 1000
    if (driver.state.turnEnds.length > endsBefore) throw new Error('a streamed reply ended inside the measured window; shorten --measure-s')
    if (memory.length < 2) throw new Error('fewer than two memory samples in the measured window; lengthen --measure-s')
    if (args.trace !== undefined) await endTrace(cdp, `${args.trace}-${total}x${streaming}-${runIndex}.json`)
    await driver.waitFor(() => driver.state.turnEnds.length - endsBefore >= streamIds.length, 120_000, 'the streamed replies to end')
    driver.socket.close()

    const perSecond = (name) => ((after[name] - before[name]) * 1000) / seconds
    const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length
    const roles = [...new Set(memory.flatMap((sample) => Object.keys(sample.byRole)))]
    // CPU time per wall second, in percent of one core: unlike the trace durations it does
    // not grow when other work on the Mac preempts the renderer.
    // Summed per process: a helper that starts inside the window counts from zero, one that
    // exits inside it drops out, which undercounts it rather than subtracting its lifetime.
    const cpuPercent = (role) => {
      const first = memory[0].cpuByPid
      let cpu = 0
      for (const [pid, last] of memory.at(-1).cpuByPid) {
        if (last.role === role) cpu += last.cpu - (first.get(pid)?.cpu ?? 0)
      }
      return (cpu * 100 * 1000) / (memory.at(-1).at - memory[0].at)
    }
    return {
      scenario: `${total}x${streaming}`,
      run: runIndex,
      idleRssMb: mean(idleMemory.map((sample) => sample.total)),
      streamRssMeanMb: mean(memory.map((sample) => sample.total)),
      streamRssPeakMb: Math.max(...memory.map((sample) => sample.total)),
      rssByRoleMb: Object.fromEntries(roles.map((role) => [role, mean(memory.map((sample) => sample.byRole[role] ?? 0))])),
      layoutMsPerS: perSecond('LayoutDuration'),
      styleMsPerS: perSecond('RecalcStyleDuration'),
      scriptMsPerS: perSecond('ScriptDuration'),
      taskMsPerS: perSecond('TaskDuration'),
      layoutsPerS: (after.LayoutCount - before.LayoutCount) / seconds,
      styleRecalcsPerS: (after.RecalcStyleCount - before.RecalcStyleCount) / seconds,
      rendererCpuPct: cpuPercent('renderer'),
      totalCpuPct: roles.reduce((sum, role) => sum + cpuPercent(role), 0),
      jsHeapMb: after.JSHeapUsedSize / 1024 / 1024,
      domNodes: after.Nodes,
      processes: memory.at(-1)?.processes,
    }
  } finally {
    if (browser !== undefined) await browser.close().catch(() => {})
    await stopGroups()
  }
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

async function main() {
  mkdirSync(BENCH, { recursive: true })
  // A symlink on the way could point the deletes below at another folder.
  const bench = realpathSync(BENCH)
  if (!underTmp(bench)) fail('--dir must resolve to a folder under /tmp')
  for (const [path, name] of [[WEB_DIST, 'web'], [SERVER_BUNDLE, 'server']]) {
    if (existsSync(path) && realpathSync(path) !== join(bench, name)) fail(`${path} must be a plain folder inside --dir`)
  }
  if (!args['skip-build'] || !existsSync(join(WEB_DIST, 'index.html')) || !existsSync(join(SERVER_BUNDLE, 'dist/main.mjs'))) await build()
  const results = []
  for (const [total, streaming] of SCENARIOS) {
    for (let run = 1; run <= RUNS; run += 1) {
      log(`${total} Sessions open, ${streaming} streaming, run ${run}`)
      const result = await runScenario(total, streaming, run)
      log(JSON.stringify(result))
      results.push(result)
    }
  }
  const summary = SCENARIOS.map(([total, streaming]) => {
    const rows = results.filter((result) => result.scenario === `${total}x${streaming}`)
    const pick = (key) => median(rows.map((row) => row[key]))
    return {
      scenario: `${total} open, ${streaming} streaming${args.behind ? ' behind' : ''}`,
      idleRssMb: pick('idleRssMb'), streamRssMeanMb: pick('streamRssMeanMb'), streamRssPeakMb: pick('streamRssPeakMb'),
      layoutMsPerS: pick('layoutMsPerS'), styleMsPerS: pick('styleMsPerS'), scriptMsPerS: pick('scriptMsPerS'), taskMsPerS: pick('taskMsPerS'),
      layoutsPerS: pick('layoutsPerS'), styleRecalcsPerS: pick('styleRecalcsPerS'), rendererCpuPct: pick('rendererCpuPct'), totalCpuPct: pick('totalCpuPct'),
      jsHeapMb: pick('jsHeapMb'), domNodes: pick('domNodes'),
    }
  })
  const fixed = (value) => (typeof value === 'number' ? Number(value.toFixed(1)) : value)
  console.table(summary.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, fixed(value)]))))
  if (args.out !== undefined) {
    writeFileSync(args.out, `${JSON.stringify({ label: args.label, at: new Date().toISOString(), summary, results }, null, 2)}\n`)
    log(`wrote ${args.out}`)
  }
}

main().catch(async (error) => {
  console.error(error)
  await stopGroups()
  process.exit(1)
})

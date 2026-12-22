#!/usr/bin/env node
// Idle load benchmark: what Manor costs while nobody does anything.
//
//   node scripts/bench-idle.mjs                          build, then measure every phase once
//   node scripts/bench-idle.mjs --skip-build --label after --out /tmp/idle-after.json
//   node scripts/bench-idle.mjs --skip-build --trace /tmp/idle   a DevTools trace of each phase
//
// Starts a fresh, isolated Manor like `bench-streaming.mjs`: the bundled server under
// Electron's Node (memory store, mock driver, auth off, its own HOME) and the desktop
// shell from this checkout with its own profile, all under --dir (default
// /tmp/manor-bench-idle). Nothing reads or writes ~/.manor, the live app on 43179 or a
// provider sign-in.
//
// The fixture: six Sessions with a finished reply each, one waiting on an answer and one
// waiting for Confirm, and three in-app browser tabs on local pages that animate and
// tick like ordinary sites (one with a cross-site frame), parked behind the other views.
// Chromium's own throttling stays on, so hidden and occluded work is measured as the app
// ships. The window is kept on top while it is meant to be visible, so another window
// over it cannot change the numbers.
//
// Three views idle in turn: an agent's empty DM, which shows the new-chat stage and its
// animated backdrop, the same DM after one exchange, and a project thread. Each is
// measured for --phase-s seconds in three phases:
//   focused  the window shown and focused (focus is emulated, so the bench steals none)
//   visible  shown, the keyboard elsewhere: Manor beside the app you work in
//   hidden   the window hidden, as after Cmd+H
// Then a running turn (`dm-working`), which must still move, and a closed tab, whose
// renderer must exit. `--switches 400` first opens that many rooms, one after the other,
// and samples memory after a garbage collection every tenth of the way (`growth`): a day
// of use in minutes, which shows whether anything creeps up.
// Per phase: CPU per process role in percent of one core (from `ps`), resident memory and
// physical footprint per role, renderer count with what each renderer is, the main
// window's style, layout and task time per second from its Chromium performance counters,
// running animations, who asks for animation frames, and how many resting-face blinks
// start in 8 seconds.

import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: '/tmp/manor-bench-idle' },
    port: { type: 'string', default: '43174' },
    'pages-port': { type: 'string', default: '43175' },
    'cdp-port': { type: 'string', default: '9348' },
    'inspect-port': { type: 'string', default: '9349' },
    'skip-build': { type: 'boolean', default: false },
    label: { type: 'string', default: 'run' },
    out: { type: 'string' },
    trace: { type: 'string' },
    'phase-s': { type: 'string', default: '30' },
    'settle-s': { type: 'string', default: '8' },
    sessions: { type: 'string', default: '6' },
    tabs: { type: 'string', default: '3' },
    switches: { type: 'string', default: '0' },
  },
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
function fail(message) {
  console.error(`bench-idle: ${message}`)
  process.exit(1)
}
const log = (message) => console.error(`[bench-idle] ${message}`)

const BENCH = resolve(args.dir)
const underTmp = (path) => path.startsWith('/tmp/') || path.startsWith('/private/tmp/')
if (!underTmp(BENCH)) fail('--dir must live under /tmp')
function count(name, min = 1) {
  const value = Number(args[name])
  if (!Number.isInteger(value) || value < min) fail(`--${name} must be a whole number of at least ${min}`)
  return value
}
const PORT = count('port')
const PAGES_PORT = count('pages-port')
const CDP_PORT = count('cdp-port')
const INSPECT_PORT = count('inspect-port')
if ([PORT, PAGES_PORT, CDP_PORT, INSPECT_PORT].includes(43179)) fail('43179 is the live app')
const ORIGIN = `http://127.0.0.1:${PORT}`
const WEB_DIST = join(BENCH, 'web')
const SERVER_BUNDLE = join(BENCH, 'server')
const PHASE_MS = count('phase-s', 4) * 1000
const SETTLE_MS = count('settle-s', 0) * 1000
const SESSIONS = count('sessions')
const TABS = count('tabs', 0)
const SWITCHES = count('switches', 0)

const requireDesktop = createRequire(join(REPO, 'apps/desktop/package.json'))
const ELECTRON = requireDesktop('electron')
const requireVerify = createRequire(join(REPO, '.cursor/skills/verify-manor/package.json'))
// Playwright's own Electron launcher turns Chromium's background throttling off, which
// would hide exactly what this bench measures, so the shell starts plain and is reached
// over CDP for the page and the Node inspector for its main process.
let chromium
try {
  ;({ chromium } = requireVerify('playwright'))
} catch {
  fail('Playwright is missing. Run `npm ci` in .cursor/skills/verify-manor first.')
}

const groups = new Set()
function spawnGroup(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true })
  groups.add(child)
  child.on('error', (error) => log(`could not start ${command}: ${error.message}`))
  return child
}
async function stopGroups() {
  for (const child of groups) try { process.kill(-child.pid, 'SIGTERM') } catch {}
  const start = Date.now()
  while ([...groups].some((child) => child.exitCode === null && child.signalCode === null) && Date.now() - start < 8000) await sleep(100)
  for (const child of groups) try { process.kill(-child.pid, 'SIGKILL') } catch {}
  groups.clear()
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    for (const child of groups) try { process.kill(-child.pid, 'SIGKILL') } catch {}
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

/** Role of a shell process; the main window's renderer is told apart from the others. */
function roleOf(row, mainRendererPid) {
  if (row.command.includes('--type=renderer')) return row.pid === mainRendererPid ? 'window' : 'renderer'
  if (row.command.includes('--type=gpu-process')) return 'gpu'
  if (row.command.includes('--type=utility')) return 'utility'
  return row.command.includes('--type=') ? 'other' : 'main'
}

function sample(electronPid, serverPid, mainRendererPid) {
  const table = processTable()
  const rows = [
    ...treeOf(table, electronPid).map((row) => ({ row, role: roleOf(row, mainRendererPid) })),
    ...treeOf(table, serverPid).map((row) => ({ row, role: row.pid === serverPid ? 'server' : 'server-child' })),
  ]
  return { at: performance.now(), rows }
}

/** Physical footprint in MB per pid, the number that says what a process really costs. */
function footprints(pids) {
  const file = join(BENCH, 'footprint.json')
  // It exits non-zero when one process went away meanwhile, and still writes the others.
  try { execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-j', file, ...pids.flatMap((pid) => ['-p', String(pid)])], { stdio: 'ignore', timeout: 30_000 }) } catch {}
  const { processes } = JSON.parse(readFileSync(file, 'utf8'))
  rmSync(file)
  return new Map(processes.map((each) => [each.pid, (each.footprint ?? each.auxiliary?.phys_footprint ?? 0) / 1048576]))
}

function footprintByRole(rows) {
  const byPid = footprints(rows.map(({ row }) => row.pid))
  const byRole = {}
  for (const { row, role } of rows) byRole[role] = (byRole[role] ?? 0) + (byPid.get(row.pid) ?? 0)
  byRole.total = Object.values(byRole).reduce((sum, value) => sum + value, 0)
  return Object.fromEntries(Object.entries(byRole).map(([role, value]) => [role, Number(value.toFixed(1))]))
}

function summarize(first, last) {
  const seconds = (last.at - first.at) / 1000
  const before = new Map(first.rows.map(({ row }) => [row.pid, row.cpu]))
  const cpuPct = {}
  const rssMb = {}
  const processes = {}
  for (const { row, role } of last.rows) {
    cpuPct[role] = (cpuPct[role] ?? 0) + ((row.cpu - (before.get(row.pid) ?? row.cpu)) * 100) / seconds
    rssMb[role] = (rssMb[role] ?? 0) + row.rssKb / 1024
    processes[role] = (processes[role] ?? 0) + 1
  }
  const round = (object) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, Number(value.toFixed(1))]))
  return {
    cpuPct: round(cpuPct),
    rssMb: round(rssMb),
    totalRssMb: Number(Object.values(rssMb).reduce((sum, value) => sum + value, 0).toFixed(0)),
    processes,
  }
}

/** Local pages that behave like ordinary sites: an animation, a ticking clock, a frame from another site. */
function startPages() {
  const page = (index) => `<!doctype html><title>Bench page ${index}</title>
<style>body{font:16px system-ui;margin:40px}.spin{width:40px;height:40px;border:4px solid #888;border-top-color:transparent;border-radius:50%;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}</style>
<h1>Bench page ${index}</h1><div class="spin"></div><p id="clock"></p>
${index === 1 ? `<iframe src="http://localhost:${PAGES_PORT}/frame" width="300" height="120"></iframe>` : ''}
<script>setInterval(() => { document.getElementById('clock').textContent = new Date().toISOString() }, 1000)</script>`
  const frame = '<!doctype html><style>div{width:20px;height:20px;background:#c33;animation:pulse 2s ease-in-out infinite}@keyframes pulse{50%{opacity:.2}}</style><div></div>'
  const server = createServer((request, response) => {
    const match = /^\/page(\d+)$/.exec(request.url ?? '')
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(match ? page(Number(match[1])) : frame)
  })
  return new Promise((done) => server.listen(PAGES_PORT, '127.0.0.1', () => done(server)))
}

async function openDriverSocket() {
  const socket = new WebSocket(`${ORIGIN.replace('http', 'ws')}/ws`)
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

const METRICS = ['RecalcStyleDuration', 'LayoutDuration', 'ScriptDuration', 'TaskDuration', 'RecalcStyleCount', 'LayoutCount', 'JSHeapUsedSize', 'Nodes']
async function readMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(metrics.filter((metric) => METRICS.includes(metric.name)).map((metric) => [metric.name, metric.value]))
}

const TRACE_CATEGORIES = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'v8.execute', 'blink.user_timing', 'cc', 'viz']
async function trace(cdp, file, ms) {
  await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: TRACE_CATEGORIES, excludedCategories: ['*'] } })
  await sleep(ms)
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

/** Evaluates an expression in the shell's main process, with `BrowserWindow` and `webContents` in scope. */
async function connectMain() {
  const start = Date.now()
  let url
  while (url === undefined && Date.now() - start < 60_000) {
    try { url = (await (await fetch(`http://127.0.0.1:${INSPECT_PORT}/json/list`)).json())[0]?.webSocketDebuggerUrl } catch {}
    if (url === undefined) await sleep(200)
  }
  if (url === undefined) throw new Error('the shell main process never opened its inspector')
  const socket = new WebSocket(url)
  await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let next = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    pending.get(message.id)?.done(message)
    pending.delete(message.id)
  })
  // A shell that dies mid-request must fail the run, so the cleanup still stops the servers.
  socket.addEventListener('close', () => {
    for (const { fail } of pending.values()) fail(new Error('the shell main process closed its inspector'))
    pending.clear()
  })
  return async (expression) => {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('the shell main process closed its inspector')
    const id = ++next
    const reply = new Promise((done, fail) => pending.set(id, { done, fail }))
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
      expression: `(async () => { const { BrowserWindow, webContents } = require('electron'); return (${expression}) })()`,
      includeCommandLineAPI: true, awaitPromise: true, returnByValue: true,
    } }))
    const { result, error } = await reply
    if (error !== undefined || result.exceptionDetails !== undefined) throw new Error(`main eval failed: ${JSON.stringify(error ?? result.exceptionDetails)}`)
    return result.result.value
  }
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

async function run() {
  const runDir = join(BENCH, 'run')
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })
  if (portListening(PAGES_PORT)) throw new Error(`port ${PAGES_PORT} is taken; pick another with --pages-port`)
  const pages = await startPages()
  let desktop
  let browser
  let page
  try {
    const server = await startServer(runDir)
    const driver = await openDriverSocket()
    await driver.waitFor(() => driver.state.directory, 10_000, 'the first directory')
    const project = driver.state.directory.projects.find((candidate) => candidate.name === 'Manor') ?? driver.state.directory.projects[0]
    if (project === undefined) throw new Error('the fixture has no project')
    const threadButton = `Open project thread ${project.name}`
    const chatIds = []
    for (let index = 0; index < SESSIONS; index += 1) {
      const known = new Set(driver.state.directory.chats.map((chat) => chat.id))
      driver.send({ type: 'create_chat', projectId: project.id, mode: 'single', openingMessage: { text: `Idle ${index + 1}: reply of 40 lines` } })
      const chat = await driver.waitFor(() => driver.state.directory.chats.find((candidate) => !known.has(candidate.id) && candidate.projectId === project.id), 10_000, 'the new Session')
      chatIds.push(chat.id)
    }
    await driver.waitFor(() => chatIds.every((id) => driver.state.turnEnds.includes(id)), 120_000, 'the history replies')
    // States that sit for hours in real use: a Session waiting on the user's answer, one
    // whose result waits for Confirm, and a DM with an exchange in it.
    for (const text of ['mock ask: Which colour should the chart use?|Red|Blue', 'mock goal: Tidied the idle bench']) {
      const known = new Set(driver.state.directory.chats.map((chat) => chat.id))
      driver.send({ type: 'create_chat', projectId: project.id, mode: 'single', openingMessage: { text } })
      await driver.waitFor(() => driver.state.directory.chats.find((candidate) => !known.has(candidate.id) && candidate.projectId === project.id), 10_000, 'the waiting Session')
    }
    log(`chat kinds: ${JSON.stringify([...new Set(driver.state.directory.chats.map((chat) => `${chat.kind}/${chat.mode}`))])}`)
    const dm = driver.state.directory.chats.find((chat) => chat.kind === 'dm')
    if (dm !== undefined) {
      driver.send({ type: 'send_message', chatId: dm.id, text: 'Morning, anything on today?' })
      await driver.waitFor(() => driver.state.turnEnds.includes(dm.id), 60_000, 'the DM reply')
    } else log('the fixture has no DM')
    // The project's own thread, with the turn that greets it.
    driver.send({ type: 'create_project_thread', projectId: project.id })
    const thread = await driver.waitFor(() => driver.state.directory.chats.find((chat) => chat.projectId === project.id && chat.title === project.name), 10_000, 'the project thread')
    await driver.waitFor(() => driver.state.turnEnds.includes(thread.id), 60_000, 'the first thread turn')
    await sleep(2000)

    for (const port of [CDP_PORT, INSPECT_PORT]) if (portListening(port)) throw new Error(`port ${port} is taken`)
    desktop = spawnGroup(ELECTRON, [
      join(REPO, 'apps/desktop'), `--user-data-dir=${join(runDir, 'desktop')}`,
      `--remote-debugging-port=${CDP_PORT}`, `--inspect=${INSPECT_PORT}`,
    ], {
      env: {
        HOME: join(runDir, 'home'), USER: process.env.USER ?? '', LANG: 'en_US.UTF-8', TMPDIR: process.env.TMPDIR ?? '/tmp', PATH: process.env.PATH,
        MANOR_DATA_DIR: join(runDir, 'data'), MANOR_DESKTOP_URL: `${ORIGIN}/`,
      },
      stdio: 'ignore',
    })
    const shell = await connectMain()
    ;({ browser, page } = await connectPage())
    await shell(`(() => {
      const window = BrowserWindow.getAllWindows()[0]
      window.setBounds({ x: 40, y: 40, width: 1280, height: 820 })
      window.setAlwaysOnTop(true, 'floating')
      window.showInactive()
    })()`)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable', { timeDomain: 'timeTicks' })
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const rail = page.getByRole('navigation', { name: 'Destinations' })
    await rail.waitFor({ timeout: 60_000 })

    if (TABS > 0) {
      await rail.getByRole('button', { name: 'Browser', exact: true }).click()
      for (let index = 1; index <= TABS; index += 1) {
        if (index > 1) await page.getByLabel('New tab', { exact: true }).click()
        const address = page.getByRole('combobox', { name: 'Address' }).or(page.getByRole('textbox', { name: 'Address' })).first()
        await address.click()
        await address.fill(`http://127.0.0.1:${PAGES_PORT}/page${index}`)
        await address.press('Enter')
        await page.getByRole('button', { name: new RegExp(`Bench page ${index}`) }).first().waitFor({ timeout: 20_000 }).catch(() => log(`tab ${index}: title not seen in the strip`))
        await sleep(1500)
      }
    }

    await rail.getByRole('button', { name: /^Sessions/ }).click({ timeout: 10_000 }).catch(async (error) => {
      await page.screenshot({ path: join(BENCH, 'failed.png') })
      throw error
    })
    const titles = chatIds.map((id) => driver.state.directory.chats.find((chat) => chat.id === id)?.title ?? '')
    const list = page.getByRole('navigation', { name: 'Sessions navigation' })
    for (const title of titles) {
      await list.getByRole('button', { name: `Open ${title}`, exact: true }).click()
      await page.getByText('Line 40, a few words of streamed text.').first().waitFor({ timeout: 20_000 })
      await sleep(300)
    }

    // The view the bench idles on: a DM, where the household's faces sit in the sidebar.
    await rail.getByRole('button', { name: /^Agents/ }).click()
    await sleep(2000)
    await page.screenshot({ path: join(BENCH, 'stage.png') })

    const contents = () => shell(`({
      mainPid: BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(),
      all: webContents.getAllWebContents().map((each) => ({ id: each.id, type: each.getType(), pid: each.getOSProcessId(), url: each.getURL().slice(0, 80) })),
    })`)
    const phases = {}
    const runPhase = async (name, enter) => {
      await enter()
      await sleep(SETTLE_MS)
      const { mainPid, all } = await contents()
      const before = await readMetrics(cdp)
      const first = sample(desktop.pid, server.pid, mainPid)
      const start = performance.now()
      if (args.trace !== undefined) await trace(cdp, `${args.trace}-${name}.json`, Math.min(PHASE_MS, 6000))
      await sleep(Math.max(0, PHASE_MS - (performance.now() - start)))
      const last = sample(desktop.pid, server.pid, mainPid)
      const after = await readMetrics(cdp)
      const seconds = (last.at - first.at) / 1000
      const perSecond = (key) => Number((((after[key] - before[key]) * (key.endsWith('Duration') ? 1000 : 1)) / seconds).toFixed(2))
      const renderers = last.rows.filter(({ role }) => role === 'window' || role === 'renderer').map(({ row }) => ({
        pid: row.pid,
        rssMb: Math.round(row.rssKb / 1024),
        contents: all.filter((each) => each.pid === row.pid).map((each) => `${each.type} ${each.url}`),
      }))
      phases[name] = {
        ...summarize(first, last),
        footprintMb: footprintByRole(last.rows),
        window: { styleMsPerS: perSecond('RecalcStyleDuration'), layoutMsPerS: perSecond('LayoutDuration'), scriptMsPerS: perSecond('ScriptDuration'), taskMsPerS: perSecond('TaskDuration'), stylesPerS: perSecond('RecalcStyleCount'), layoutsPerS: perSecond('LayoutCount'), jsHeapMb: Number((after.JSHeapUsedSize / 1048576).toFixed(1)), domNodes: after.Nodes },
        renderers,
      }
      phases[name].animations = await page.evaluate(() => {
        const tally = {}
        for (const animation of document.getAnimations()) {
          if (animation.playState !== 'running') continue
          const target = animation.effect?.target
          const where = target ? `${target.tagName.toLowerCase()}.${String(target.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}` : '?'
          const key = `${animation.animationName ?? animation.id ?? animation.constructor.name} @ ${where}`
          tally[key] = (tally[key] ?? 0) + 1
        }
        return tally
      })
      phases[name].rafCallers = await page.evaluate(async () => {
        if (document.visibilityState !== 'visible') return {}
        const seen = {}
        const original = window.requestAnimationFrame
        window.requestAnimationFrame = function (callback) {
          const line = (new Error().stack ?? '').split('\n').slice(2, 4).join(' | ').slice(0, 300)
          seen[line] = (seen[line] ?? 0) + 1
          return original.call(window, callback)
        }
        await new Promise((done) => setTimeout(done, 2000))
        window.requestAnimationFrame = original
        return seen
      })
      // Resting faces blink one at a time on their own beat; count the blinks that start.
      phases[name].blinksIn8s = await page.evaluate(async () => {
        let blinks = 0
        const observer = new MutationObserver((records) => {
          for (const record of records) if (record.target instanceof Element && record.target.hasAttribute('data-blink')) blinks += 1
        })
        observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-blink'] })
        await new Promise((done) => setTimeout(done, 8000))
        observer.disconnect()
        return blinks
      })
      phases[name].visibility = await page.evaluate(() => document.visibilityState)
      log(`${name}: ${JSON.stringify(phases[name])}`)
    }
    // Each view idles focused, then visible without focus, then hidden, and is shown again after.
    const idleIn = async (view) => {
      await runPhase(`${view}-focused`, () => cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }))
      // The keyboard is elsewhere, as when the user works in another app beside Manor. Chromium
      // keeps reporting focus once emulation was on, so the page is told directly.
      await runPhase(`${view}-visible`, async () => {
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
        await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')) })
      })
      await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')) })
      await runPhase(`${view}-hidden`, () => shell('BrowserWindow.getAllWindows()[0].hide()'))
      await shell('BrowserWindow.getAllWindows()[0].showInactive()')
    }
    const growth = []
    if (SWITCHES > 0) {
      const { mainPid } = await contents()
      const rooms = [...titles.map((title) => `Open ${title}`), threadButton]
      await rail.getByRole('button', { name: /^Sessions/ }).click()
      const step = Math.max(1, Math.round(SWITCHES / 10))
      for (let index = 0; index <= SWITCHES; index += 1) {
        await page.getByRole('button', { name: rooms[index % rooms.length], exact: true }).first().click()
        await sleep(250)
        if (index % step !== 0) continue
        await sleep(3000)
        await cdp.send('HeapProfiler.collectGarbage')
        const { JSHeapUsedSize, Nodes } = await readMetrics(cdp)
        growth.push({ switches: index, jsHeapMb: Number((JSHeapUsedSize / 1048576).toFixed(1)), domNodes: Nodes, footprintMb: footprintByRole(sample(desktop.pid, server.pid, mainPid).rows) })
        log(`growth: ${JSON.stringify(growth.at(-1))}`)
      }
      await rail.getByRole('button', { name: /^Agents/ }).click()
    }
    // The empty DM opens on the new-chat stage and its animated backdrop.
    await idleIn('stage')
    // One exchange turns it into an ordinary DM: the faces stay, the stage goes.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.locator('[data-composer-editor]').click()
    await page.keyboard.type('Morning, anything on today?')
    await page.keyboard.press('Enter')
    await page.getByText('Morning, anything on today?').first().waitFor({ timeout: 20_000 })
    await sleep(6000)
    await page.screenshot({ path: join(BENCH, 'dm.png') })
    await idleIn('dm')
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await rail.getByRole('button', { name: /^Sessions/ }).click()
    await page.getByRole('button', { name: threadButton, exact: true }).click()
    await sleep(2000)
    await page.screenshot({ path: join(BENCH, 'thread.png') })
    await idleIn('thread')
    // A running turn must still move: the face works and the thought dots play.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await rail.getByRole('button', { name: /^Agents/ }).click()
    await sleep(1000)
    await page.locator('[data-composer-editor]').click()
    await page.keyboard.type('slow turn, please')
    await page.keyboard.press('Enter')
    await sleep(3000)
    await page.screenshot({ path: join(BENCH, 'working.png') })
    await runPhase('dm-working', async () => {})
    // A closed tab gives its renderer back, the cross-site frame inside it included.
    let tabClose
    if (TABS > 0) {
      const renderers = async () => {
        const { mainPid } = await contents()
        return sample(desktop.pid, server.pid, mainPid).rows.filter(({ role }) => role === 'window' || role === 'renderer').length
      }
      const before = await renderers()
      await rail.getByRole('button', { name: 'Browser', exact: true }).click()
      await page.getByRole('button', { name: /^Close Bench page 1/ }).first().click()
      await sleep(4000)
      tabClose = { renderersBefore: before, renderersAfter: await renderers() }
      log(`tab close: ${JSON.stringify(tabClose)}`)
    }
    driver.socket.close()
    return { label: args.label, at: new Date().toISOString(), sessions: SESSIONS, tabs: TABS, phaseSeconds: PHASE_MS / 1000, phases, growth, tabClose }
  } finally {
    if (browser !== undefined) await browser.close().catch(() => {})
    await stopGroups()
    pages.close()
  }
}

async function main() {
  mkdirSync(BENCH, { recursive: true })
  const bench = realpathSync(BENCH)
  if (!underTmp(bench)) fail('--dir must resolve to a folder under /tmp')
  if (!args['skip-build'] || !existsSync(join(WEB_DIST, 'index.html')) || !existsSync(join(SERVER_BUNDLE, 'dist/main.mjs'))) await build()
  const result = await run()
  const rows = Object.entries(result.phases).map(([phase, value]) => ({
    phase,
    gpuCpu: value.cpuPct.gpu ?? 0,
    windowCpu: value.cpuPct.window ?? 0,
    otherRenderersCpu: value.cpuPct.renderer ?? 0,
    mainCpu: value.cpuPct.main ?? 0,
    serverCpu: value.cpuPct.server ?? 0,
    stylesPerS: value.window.stylesPerS,
    renderers: (value.processes.window ?? 0) + (value.processes.renderer ?? 0),
    totalRssMb: value.totalRssMb,
    totalFootprintMb: value.footprintMb.total,
  }))
  console.table(rows)
  if (args.out !== undefined) {
    writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`)
    log(`wrote ${args.out}`)
  }
}

main().catch(async (error) => {
  console.error(error)
  await stopGroups()
  process.exit(1)
})

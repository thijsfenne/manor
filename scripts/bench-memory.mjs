#!/usr/bin/env node
/**
 * Repeatable physical memory benchmark and profiler for Manor (idle + heavy use).
 *
 * Measures macOS physical footprint (`footprint`), RSS (`ps`), V8 heap spaces,
 * Chromium `memory-infra` counters, and thread-switch latency against an isolated
 * bundled server + desktop shell in /tmp (never touching ~/.manor or port 43179).
 *
 * Usage:
 *   node scripts/bench-memory.mjs                    # build + idle + heavy
 *   node scripts/bench-memory.mjs --skip-build       # reuse existing bench build
 *   node scripts/bench-memory.mjs --mode idle        # only idle scenarios
 *   node scripts/bench-memory.mjs --mode heavy       # only heavy scenario
 *   node scripts/bench-memory.mjs --profile          # print full per-process breakdown
 *   node scripts/bench-memory.mjs --runs 3           # run N times and report medians
 *   node scripts/bench-memory.mjs --check            # fail if budgets are exceeded
 */

import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: '/tmp/manor-bench-mem' },
    mode: { type: 'string', default: 'both' },
    port: { type: 'string', default: '43176' },
    'pages-port': { type: 'string', default: '43177' },
    'cdp-port': { type: 'string', default: '9350' },
    'main-inspect': { type: 'string', default: '9351' },
    'server-inspect': { type: 'string', default: '9352' },
    'skip-build': { type: 'boolean', default: false },
    profile: { type: 'boolean', default: false },
    runs: { type: 'string', default: '1' },
    'settle-s': { type: 'string', default: '6' },
    out: { type: 'string' },
    check: { type: 'boolean', default: false },
  },
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = (message) => console.error(`[bench-mem] ${message}`)
function fail(message) {
  console.error(`bench-mem: ${message}`)
  process.exit(1)
}

const VALID_MODES = new Set(['idle', 'heavy', 'both'])
if (!VALID_MODES.has(args.mode)) fail(`--mode must be one of: idle, heavy, both (got "${args.mode}")`)
const BENCH = resolve(args.dir)
const underTmp = (p) => p.startsWith('/tmp/') || p.startsWith('/private/tmp/')
if (!underTmp(BENCH)) fail('--dir must live under /tmp')

const num = (name, min = 0) => {
  const v = Number(args[name])
  if (!Number.isInteger(v) || v < min) fail(`--${name} must be an integer >= ${min}`)
  return v
}
const PORT = num('port', 1024)
const PAGES_PORT = num('pages-port', 1024)
const CDP_PORT = num('cdp-port', 1024)
const MAIN_INSPECT = num('main-inspect', 1024)
const SERVER_INSPECT = num('server-inspect', 1024)
if ([PORT, PAGES_PORT, CDP_PORT, MAIN_INSPECT, SERVER_INSPECT].includes(43179)) {
  fail('43179 is the live app port')
}
const RUNS = num('runs', 1)
const SETTLE_MS = num('settle-s', 1) * 1000
const ORIGIN = `http://127.0.0.1:${PORT}`
const WEB_DIST = join(BENCH, 'web')
const SERVER_BUNDLE = join(BENCH, 'server')

const requireDesktop = createRequire(join(REPO, 'apps/desktop/package.json'))
const ELECTRON = requireDesktop('electron')

const groups = new Set()
function spawnGroup(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true })
  groups.add(child)
  child.on('error', (error) => log(`spawn error (${command}): ${error.message}`))
  return child
}
async function stopGroups() {
  for (const child of groups) {
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
  }
  const start = Date.now()
  while ([...groups].some((c) => c.exitCode === null && c.signalCode === null) && Date.now() - start < 8000) {
    await sleep(100)
  }
  for (const child of groups) {
    try { process.kill(-child.pid, 'SIGKILL') } catch {}
  }
  groups.clear()
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    for (const child of groups) {
      try { process.kill(-child.pid, 'SIGKILL') } catch {}
    }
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

async function buildArtifacts() {
  log('building web app (auth off)')
  const web = join(REPO, 'apps/web')
  const viteRoot = resolve(createRequire(join(web, 'package.json')).resolve('vite/package.json'), '..')
  const { build: viteBuild } = await import(pathToFileURL(join(viteRoot, 'dist/node/index.js')).href)
  Object.assign(process.env, {
    VITE_SUPABASE_URL: '',
    VITE_SUPABASE_PUBLISHABLE_KEY: '',
    VITE_MANOR_WS: '',
    VITE_MANOR_AUTH: 'off',
  })
  await viteBuild({
    root: web,
    configFile: join(web, 'vite.config.ts'),
    logLevel: 'error',
    build: { outDir: WEB_DIST, emptyOutDir: true, reportCompressedSize: false },
  })
  log('bundling server')
  execFileSync('node', [join(REPO, 'apps/server/scripts/build-bundle.mjs'), SERVER_BUNDLE], {
    cwd: join(REPO, 'apps/server'),
    stdio: 'inherit',
  })
  log('building desktop shell')
  execFileSync('pnpm', ['--filter', '@manor/desktop', 'build'], { cwd: REPO, stdio: 'inherit' })
}

function processTable() {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  return out.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return m === null ? [] : [{ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), command: m[4] }]
  })
}

function treeOf(table, rootPid) {
  const byParent = new Map()
  for (const row of table) byParent.set(row.ppid, [...(byParent.get(row.ppid) ?? []), row])
  const seen = []
  const walk = (pid) => {
    const row = table.find((c) => c.pid === pid)
    if (row !== undefined) seen.push(row)
    for (const child of byParent.get(pid) ?? []) walk(child.pid)
  }
  walk(rootPid)
  return seen
}

function roleOf(row, mainRendererPid, serverPid) {
  if (row.pid === serverPid) return 'server'
  if (row.command.includes('--type=renderer')) return row.pid === mainRendererPid ? 'window' : 'browser-renderer'
  if (row.command.includes('--type=gpu-process')) return 'gpu'
  if (row.command.includes('--type=utility')) {
    if (row.command.includes('network.mojom.NetworkService')) return 'network'
    if (row.command.includes('storage.mojom.StorageService')) return 'storage'
    return 'utility'
  }
  return row.command.includes('--type=') ? 'other' : 'main'
}

const MB = 1024 * 1024
const toMb = (bytes) => Number((bytes / MB).toFixed(1))

function runFootprint(pids) {
  if (pids.length === 0) return { byPid: new Map(), totalBytes: 0 }
  const outFile = join(BENCH, `fp-${process.pid}-${Date.now()}.json`)
  try {
    const fpArgs = ['-f', 'bytes', '-j', outFile, ...pids.flatMap((pid) => ['-p', String(pid)])]
    execFileSync('/usr/bin/footprint', fpArgs, { stdio: 'ignore', timeout: 30_000 })
    const data = JSON.parse(readFileSync(outFile, 'utf8'))
    const byPid = new Map()
    let totalBytes = 0
    for (const proc of data.processes ?? []) {
      const fp = proc.footprint ?? proc.auxiliary?.phys_footprint ?? 0
      totalBytes += fp
      const cats = {}
      for (const [name, val] of Object.entries(proc.categories ?? {})) {
        const dirtyPlusSwapped = (val.dirty ?? 0) + (val.swapped ?? 0)
        if (dirtyPlusSwapped > 0 || (val.reclaimable ?? 0) > 0) {
          cats[name] = {
            dirtyMb: toMb(val.dirty ?? 0),
            swappedMb: toMb(val.swapped ?? 0),
            reclaimableMb: toMb(val.reclaimable ?? 0),
            cleanMb: toMb(val.clean ?? 0),
          }
        }
      }
      byPid.set(proc.pid, {
        footprintBytes: fp,
        footprintMb: toMb(fp),
        peakMb: toMb(proc.auxiliary?.phys_footprint_peak ?? fp),
        categories: cats,
      })
    }
    return { byPid, totalBytes }
  } finally {
    rmSync(outFile, { force: true })
  }
}

class WsRpc {
  constructor(ws) {
    this.ws = ws
    this.nextId = 0
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id)
        if (p) {
          this.pending.delete(msg.id)
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
          else p.resolve(msg.result)
        }
      } else if (msg.method) {
        const fns = this.listeners.get(msg.method)
        if (fns) for (const fn of [...fns]) fn(msg.params)
      }
    })
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('inspector/CDP socket closed'))
      this.pending.clear()
    })
  }
  send(method, params = {}) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  once(method) {
    return new Promise((resolve) => {
      const set = this.listeners.get(method) ?? new Set()
      const wrapper = (params) => {
        set.delete(wrapper)
        resolve(params)
      }
      set.add(wrapper)
      this.listeners.set(method, set)
    })
  }
  close() {
    try { this.ws.close() } catch {}
  }
}

async function connectInspector(port, matchUrl = () => true) {
  const start = Date.now()
  let wsUrl
  while (!wsUrl && Date.now() - start < 45_000) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const hit = list.find((item) => item.webSocketDebuggerUrl && matchUrl(item))
      if (hit) wsUrl = hit.webSocketDebuggerUrl
    } catch {}
    if (!wsUrl) await sleep(200)
  }
  if (!wsUrl) throw new Error(`inspector on port ${port} never opened`)
  const ws = new WebSocket(wsUrl)
  await new Promise((done, reject) => {
    ws.addEventListener('open', done, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  return new WsRpc(ws)
}

async function evalNode(rpc, expr) {
  const res = await rpc.send('Runtime.evaluate', {
    expression: `(async () => (${expr}))()`,
    includeCommandLineAPI: true,
    awaitPromise: true,
    returnByValue: true,
  })
  if (res.exceptionDetails) throw new Error(`eval failed: ${JSON.stringify(res.exceptionDetails)}`)
  return res.result?.value
}

async function evalPage(cdp, expr) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${expr} })()`,
    awaitPromise: true,
    returnByValue: true,
  })
  if (res.exceptionDetails) throw new Error(`page eval failed: ${JSON.stringify(res.exceptionDetails)}`)
  return res.result?.value
}

async function waitForPage(cdp, predicateJs, timeoutMs, label) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ok = await evalPage(cdp, `return Boolean(${predicateJs})`).catch(() => false)
    if (ok) return true
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function readV8Stats(rpc) {
  return evalNode(rpc, `(() => {
    const v8 = process.getBuiltinModule ? process.getBuiltinModule('node:v8') : require('node:v8')
    const mem = process.memoryUsage()
    const stats = v8.getHeapStatistics()
    const spaces = v8.getHeapSpaceStatistics().map((s) => ({
      name: s.space_name,
      usedMb: Number((s.space_used_size / 1048576).toFixed(2)),
      sizeMb: Number((s.space_size / 1048576).toFixed(2)),
    }))
    return {
      rssMb: Number((mem.rss / 1048576).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
      heapTotalMb: Number((mem.heapTotal / 1048576).toFixed(1)),
      externalMb: Number((mem.external / 1048576).toFixed(1)),
      arrayBuffersMb: Number((mem.arrayBuffers / 1048576).toFixed(1)),
      mallocedMb: Number((stats.malloced_memory / 1048576).toFixed(1)),
      spaces,
    }
  })()`)
}

async function captureMemoryInfra(cdp) {
  const categories = ['disabled-by-default-memory-infra']
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: {
      recordMode: 'recordUntilFull',
      includedCategories: categories,
      excludedCategories: ['*'],
    },
  })
  await cdp.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' }).catch(() => {})
  await sleep(500)
  const done = Promise.race([
    cdp.once('Tracing.tracingComplete'),
    sleep(10_000).then(() => { throw new Error('Tracing.tracingComplete timeout') }),
  ])
  await cdp.send('Tracing.end')
  const { stream } = await done
  let raw = ''
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle: stream })
    raw += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data
    if (chunk.eof) break
  }
  await cdp.send('IO.close', { handle: stream })
  const parsed = JSON.parse(raw)
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? [])
  const dumpsByPid = new Map()
  for (const ev of events) {
    if (ev.ph !== 'v' || !ev.args?.dumps?.allocators) continue
    const pid = ev.pid
    const allocs = ev.args.dumps.allocators
    const summary = {}
    for (const [k, v] of Object.entries(allocs)) {
      const sizeHex = v?.attrs?.size?.value
      const size = typeof sizeHex === 'string' ? parseInt(sizeHex, 16) : Number(sizeHex ?? 0)
      if (!size || Number.isNaN(size)) continue
      const depth = k.split('/').length
      if (depth <= 2) summary[k] = toMb(size)
    }
    if (Object.keys(summary).length > 0) dumpsByPid.set(pid, summary)
  }
  return Object.fromEntries([...dumpsByPid.entries()].map(([pid, s]) => [String(pid), s]))
}

function startLocalPages() {
  // Realistic local pages: DOM nodes, CSS animations, a 2D canvas, decoded SVG/PNG data,
  // ~4 MB of JS objects per tab, and a cross-site iframe on page 1.
  const page = (index) => `<!doctype html><title>Bench site ${index}</title>
<style>
  body { font: 15px/1.5 system-ui; margin: 24px; color: #222; background: #fafafa; }
  .spin { width: 32px; height: 32px; border: 3px solid #888; border-top-color: transparent; border-radius: 50%; animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 12px; }
  .card { padding: 8px; border: 1px solid #ddd; border-radius: 6px; background: #fff; }
</style>
<h1>Bench site ${index}</h1>
<div class="spin"></div>
<canvas id="c" width="640" height="360"></canvas>
<p id="clock"></p>
${index === 1 ? `<iframe src="http://localhost:${PAGES_PORT}/frame" width="320" height="120"></iframe>` : ''}
<div class="grid" id="grid"></div>
<script>
  const ctx = document.getElementById('c').getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 640, 360);
  g.addColorStop(0, '#3b82f6'); g.addColorStop(1, '#10b981');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 640, 360);
  // Hold ~3 MB of realistic SPA state (normalized store + strings)
  window.__spaState = Array.from({ length: 1500 }, (_, i) => ({
    id: 'item-' + i,
    title: 'Document item number ' + i + ' on bench site ${index}',
    body: 'Sample realistic page content text block for memory testing. '.repeat(20),
  }));
  const grid = document.getElementById('grid');
  for (let i = 0; i < 120; i++) {
    const el = document.createElement('div');
    el.className = 'card';
    el.textContent = window.__spaState[i].title;
    grid.appendChild(el);
  }
  setInterval(() => { document.getElementById('clock').textContent = new Date().toISOString(); }, 1000);
</script>`
  const frame = `<!doctype html><style>div{width:24px;height:24px;background:#c33;animation:pulse 2s ease-in-out infinite}@keyframes pulse{50%{opacity:.2}}</style><div></div><p>Cross-site embed</p>`
  const server = createServer((req, res) => {
    const m = /^\/page(\d+)$/.exec(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(m ? page(Number(m[1])) : frame)
  })
  return new Promise((done) => server.listen(PAGES_PORT, '127.0.0.1', () => done(server)))
}

function seedHeavyDatabase(dbPath) {
  log(`seeding heavy SQLite database at ${dbPath}`)
  const seeder = `
import { createSqliteStore } from ${JSON.stringify(pathToFileURL(join(REPO, 'apps/server/src/stores/sqliteStore.ts')).href)}
import { SqliteRecords } from ${JSON.stringify(pathToFileURL(join(REPO, 'apps/server/src/stores/sqliteDatabase.ts')).href)}
import { FRESH_DATABASE_MARK } from ${JSON.stringify(pathToFileURL(join(REPO, 'apps/server/src/stores/index.ts')).href)}

const dbPath = process.argv[2]
const store = createSqliteStore({ filename: dbPath, seed: true })
new SqliteRecords(store.db, 'migration').set(FRESH_DATABASE_MARK, { at: Date.now() })

const projectNames = ['Manor', 'Design System', 'Client Portal', 'Research']
const projects = await store.listProjects()
while (projects.length < projectNames.length) {
  projects.push(await store.createProject(projectNames[projects.length]))
}

const filler = 'Architecture review note: verify latency, physical memory footprint, cache eviction, and SQLite durability across threads. '.repeat(14)
const codeBlock = '\\n\\n\`\`\`ts\\nexport function reconcileState(prev: State, delta: Delta): State {\\n  return { ...prev, revision: prev.revision + 1, updatedAt: Date.now() }\\n}\\n\`\`\`\\n'

const createdChats = []
const insertStmt = store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
const metaStmt = store.db.prepare("INSERT INTO records(collection, key, value) VALUES('transcriptMetadata', ?, ?) ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value")

let evSeq = 0
async function populateChat(title, projectId, turns, toolsPerTurn) {
  const chat = await store.createChat({ kind: 'project', projectId, mode: 'single', title })
  store.db.exec('BEGIN IMMEDIATE')
  let count = 0
  let lastPreview = ''
  for (let t = 0; t < turns; t++) {
    evSeq++
    const uid = 'evt_' + evSeq
    insertStmt.run(chat.id, uid, JSON.stringify({
      id: uid, ts: 1730000000000 + evSeq * 1000, type: 'user_message',
      text: 'Turn ' + t + ' in ' + title + ': inspect module behaviour and check memory.',
      mentions: [], dispatchState: 'completed',
    }))
    count++
    for (let s = 0; s < toolsPerTurn; s++) {
      evSeq++
      const tid = 'evt_' + evSeq
      insertStmt.run(chat.id, tid, JSON.stringify({
        id: tid, ts: 1730000000000 + evSeq * 1000, type: 'tool_use',
        agentId: 'single', turnId: 'turn_' + chat.id + '_' + t,
        toolCallId: 'call_' + evSeq, tool: s % 2 === 0 ? 'Read' : 'Edit',
        detail: 'apps/server/src/module_' + s + '.ts ' + filler.slice(0, 600),
        status: 'done',
      }))
      count++
    }
    evSeq++
    const aid = 'evt_' + evSeq
    const replyText = 'Reply ' + t + ' for ' + title + '.\\n\\n' + filler + (t % 3 === 0 ? codeBlock : '')
    lastPreview = 'Reply ' + t + ' for ' + title
    insertStmt.run(chat.id, aid, JSON.stringify({
      id: aid, ts: 1730000000000 + evSeq * 1000, type: 'agent_message',
      agentId: 'single', turnId: 'turn_' + chat.id + '_' + t,
      messageId: 'msg_' + evSeq, text: replyText,
      usage: { inputTokens: 1400, outputTokens: 320 },
    }))
    count++
    evSeq++
    const rid = 'evt_' + evSeq
    insertStmt.run(chat.id, rid, JSON.stringify({
      id: rid, ts: 1730000000000 + evSeq * 1000, type: 'turn_result',
      agentId: 'single', turnId: 'turn_' + chat.id + '_' + t,
      ok: true, durationMs: 950, usage: { inputTokens: 1400, outputTokens: 320 },
    }))
    count++
  }
  metaStmt.run(chat.id, JSON.stringify({ eventCount: count, preview: lastPreview, fromUser: false, lastActivityAt: Date.now() }))
  store.db.exec('COMMIT')
  createdChats.push({ id: chat.id, title, turns, events: count })
}

// 2 huge chats (~640 events each, ~1.8 MB JSON each)
await populateChat('Huge Architecture Thread', projects[0].id, 80, 5)
await populateChat('Huge Renderer Audit', projects[0].id, 80, 5)
// 10 medium chats (~120 events each)
for (let i = 1; i <= 10; i++) {
  await populateChat('Medium Session ' + i, projects[i % projects.length].id, 20, 3)
}
// 18 smaller sessions (~32 events each)
for (let i = 1; i <= 18; i++) {
  await populateChat('Quick Task ' + i, projects[i % projects.length].id, 8, 1)
}

const stats = store.db.prepare('SELECT count(*) AS cnt, sum(length(payload)) AS bytes FROM events').get()
console.log(JSON.stringify({ chats: createdChats.length, events: stats.cnt, jsonMb: Number((stats.bytes / 1048576).toFixed(2)), titles: createdChats.slice(0, 8).map(c => c.title) }))
store.close()
`
  const seederPath = join(BENCH, 'seed-heavy.mts')
  writeFileSync(seederPath, seeder)
  const tsxBin = existsSync(join(REPO, 'apps/server/node_modules/.bin/tsx'))
    ? join(REPO, 'apps/server/node_modules/.bin/tsx')
    : join(REPO, 'node_modules/.bin/tsx')
  const out = execFileSync(tsxBin, [seederPath, dbPath], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return JSON.parse(out.trim().split('\n').at(-1))
}

async function startBundledServerProcess(runDir, dbPath) {
  if (portListening(PORT)) throw new Error(`port ${PORT} already in use`)
  if (portListening(SERVER_INSPECT)) throw new Error(`server inspect port ${SERVER_INSPECT} already in use`)
  const home = join(runDir, 'home')
  mkdirSync(home, { recursive: true })
  const env = {
    HOME: home,
    USER: process.env.USER ?? '',
    LANG: 'en_US.UTF-8',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    ELECTRON_RUN_AS_NODE: '1',
    MANOR_STORE: 'sqlite',
    MANOR_SQLITE_PATH: dbPath,
    MANOR_DRIVER: 'mock',
    MANOR_AUTH: 'off',
    MANOR_EFFECT_MODE: 'full-access',
    MANOR_DATA_DIR: join(runDir, 'data'),
    MANOR_HOST: '127.0.0.1',
    MANOR_PORT: String(PORT),
    MANOR_WEB_DIST: WEB_DIST,
  }
  const serverOptimizeFlag = readFileSync(join(REPO, 'apps/desktop/src/bundledServer.ts'), 'utf8').includes('--optimize-for-size')
    ? ['--optimize-for-size']
    : []
  const child = spawnGroup(ELECTRON, [...serverOptimizeFlag, `--inspect=${SERVER_INSPECT}`, join(SERVER_BUNDLE, 'dist/main.mjs')], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4000) })
  const start = Date.now()
  while (Date.now() - start < 45_000) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${stderr}`)
    try {
      if ((await fetch(`${ORIGIN}/health`)).ok) return child
    } catch {}
    await sleep(150)
  }
  throw new Error(`server never answered on ${PORT}:\n${stderr}`)
}

function startDesktopProcess(runDir) {
  for (const p of [CDP_PORT, MAIN_INSPECT]) {
    if (portListening(p)) throw new Error(`port ${p} already in use`)
  }
  return spawnGroup(
    ELECTRON,
    [
      join(REPO, 'apps/desktop'),
      `--user-data-dir=${join(runDir, 'desktop')}`,
      `--remote-debugging-port=${CDP_PORT}`,
      `--inspect=${MAIN_INSPECT}`,
    ],
    {
      env: {
        HOME: join(runDir, 'home'),
        USER: process.env.USER ?? '',
        LANG: 'en_US.UTF-8',
        TMPDIR: process.env.TMPDIR ?? '/tmp',
        PATH: process.env.PATH,
        MANOR_DATA_DIR: join(runDir, 'data'),
        MANOR_DESKTOP_URL: `${ORIGIN}/`,
      },
      stdio: 'ignore',
    },
  )
}

async function sampleMemory(label, electronPid, serverPid, mainRpc, serverRpc, pageCdp, includeInfra) {
  const mainMeta = await evalNode(mainRpc, `(() => {
    const { BrowserWindow, webContents } = require('electron')
    const win = BrowserWindow.getAllWindows()[0]
    return {
      mainRendererPid: win ? win.webContents.getOSProcessId() : -1,
      contents: webContents.getAllWebContents().map((c) => ({
        id: c.id, type: c.getType(), pid: c.getOSProcessId(), url: c.getURL().slice(0, 80)
      })),
    }
  })()`)
  const table = processTable()
  const rows = [
    ...treeOf(table, electronPid).map((row) => ({ row, role: roleOf(row, mainMeta.mainRendererPid, serverPid) })),
    ...treeOf(table, serverPid).map((row) => ({ row, role: row.pid === serverPid ? 'server' : 'server-child' })),
  ]
  const pids = [...new Set(rows.map((r) => r.row.pid))]
  const fp = runFootprint(pids)

  const byRoleFp = {}
  const byRoleRss = {}
  const counts = {}
  const procs = []
  for (const { row, role } of rows) {
    const info = fp.byPid.get(row.pid)
    const fpMb = info?.footprintMb ?? 0
    const rssMb = toMb(row.rssKb * 1024)
    byRoleFp[role] = Number(((byRoleFp[role] ?? 0) + fpMb).toFixed(1))
    byRoleRss[role] = Number(((byRoleRss[role] ?? 0) + rssMb).toFixed(1))
    counts[role] = (counts[role] ?? 0) + 1
    procs.push({
      pid: row.pid,
      role,
      footprintMb: fpMb,
      peakMb: info?.peakMb ?? fpMb,
      rssMb,
      contents: mainMeta.contents.filter((c) => c.pid === row.pid).map((c) => `${c.type}:${c.url}`),
      ...(args.profile && info ? { topCategories: topCategories(info.categories, 12) } : {}),
    })
  }

  const perf = await pageCdp.send('Performance.getMetrics')
  const metrics = Object.fromEntries(perf.metrics.map((m) => [m.name, m.value]))
  const domCounters = await pageCdp.send('Memory.getDOMCounters').catch(() => ({}))
  const mainV8 = await readV8Stats(mainRpc).catch(() => null)
  const serverV8 = await readV8Stats(serverRpc).catch(() => null)
  const memoryInfra = includeInfra ? await captureMemoryInfra(pageCdp).catch(() => null) : null

  return {
    label,
    processCount: rows.length,
    totalFootprintMb: toMb(fp.totalBytes),
    totalRssMb: Number(Object.values(byRoleRss).reduce((a, b) => a + b, 0).toFixed(1)),
    footprintByRoleMb: byRoleFp,
    rssByRoleMb: byRoleRss,
    counts,
    renderer: {
      jsHeapUsedMb: toMb(metrics.JSHeapUsedSize ?? 0),
      jsHeapTotalMb: toMb(metrics.JSHeapTotalSize ?? 0),
      nodes: domCounters.nodes ?? metrics.Nodes ?? 0,
      documents: domCounters.documents ?? metrics.Documents ?? 0,
      jsEventListeners: domCounters.jsEventListeners ?? metrics.JSEventListeners ?? 0,
      layoutObjects: metrics.LayoutObjects ?? 0,
    },
    mainV8,
    serverV8,
    processes: procs,
    ...(memoryInfra ? { memoryInfra } : {}),
  }
}

function topCategories(cats, limit) {
  return Object.entries(cats)
    .sort((a, b) => (b[1].dirtyMb + b[1].swappedMb) - (a[1].dirtyMb + a[1].swappedMb))
    .slice(0, limit)
    .map(([name, v]) => ({ name, dirtyMb: v.dirtyMb, swappedMb: v.swappedMb, reclaimableMb: v.reclaimableMb }))
}

async function runIdleScenario() {
  const runDir = join(BENCH, 'idle-run')
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })
  const dbPath = join(runDir, 'data', 'sqlite', 'manor.db')
  let mainRpc, serverRpc, pageCdp
  try {
    const server = await startBundledServerProcess(runDir, dbPath)
    serverRpc = await connectInspector(SERVER_INSPECT)
    const desktop = startDesktopProcess(runDir)
    mainRpc = await connectInspector(MAIN_INSPECT)
    pageCdp = await connectInspector(CDP_PORT, (item) => item.type === 'page' && String(item.url).startsWith(`${ORIGIN}/`))
    await pageCdp.send('Performance.enable', { timeDomain: 'timeTicks' })
    await pageCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await evalNode(mainRpc, `(() => {
      const { BrowserWindow } = require('electron')
      const w = BrowserWindow.getAllWindows()[0]
      w.setBounds({ x: 40, y: 40, width: 1280, height: 820 })
      w.showInactive()
    })()`)
    await waitForPage(pageCdp, `document.body && document.body.innerText.trim().length > 20`, 30_000, 'initial paint')
    await sleep(SETTLE_MS)

    const idleColdVisible = await sampleMemory('idle-cold-visible', desktop.pid, server.pid, mainRpc, serverRpc, pageCdp, false)

    await evalNode(mainRpc, `require('electron').BrowserWindow.getAllWindows()[0].hide()`)
    await sleep(4000)
    const idleColdHidden = await sampleMemory('idle-cold-hidden', desktop.pid, server.pid, mainRpc, serverRpc, pageCdp, false)

    if (args.profile) {
      await evalNode(mainRpc, `require('electron').BrowserWindow.getAllWindows()[0].showInactive()`)
      await sleep(1000)
      idleColdVisible.memoryInfra = await captureMemoryInfra(pageCdp).catch(() => null)
    }

    return { idleColdVisible, idleColdHidden }
  } finally {
    pageCdp?.close()
    mainRpc?.close()
    serverRpc?.close()
    await stopGroups()
  }
}

async function runHeavyScenario() {
  const runDir = join(BENCH, 'heavy-run')
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })
  const dbPath = join(runDir, 'data', 'sqlite', 'manor.db')
  const seeded = seedHeavyDatabase(dbPath)
  const dbSizeMb = toMb(statSync(dbPath).size)
  if (portListening(PAGES_PORT)) throw new Error(`pages port ${PAGES_PORT} already in use`)
  const pagesServer = await startLocalPages()
  let mainRpc, serverRpc, pageCdp
  try {
    const server = await startBundledServerProcess(runDir, dbPath)
    serverRpc = await connectInspector(SERVER_INSPECT)
    const desktop = startDesktopProcess(runDir)
    mainRpc = await connectInspector(MAIN_INSPECT)
    pageCdp = await connectInspector(CDP_PORT, (item) => item.type === 'page' && String(item.url).startsWith(`${ORIGIN}/`))
    await pageCdp.send('Performance.enable', { timeDomain: 'timeTicks' })
    await pageCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await evalNode(mainRpc, `(() => {
      const { BrowserWindow } = require('electron')
      const w = BrowserWindow.getAllWindows()[0]
      w.setBounds({ x: 40, y: 40, width: 1280, height: 820 })
      w.showInactive()
    })()`)
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Destinations"]')`, 30_000, 'Destinations nav')
    await sleep(2000)

    // Measure idle-seeded (1 window on seeded workspace before heavy clicks/tabs)
    const idleSeeded = await sampleMemory('idle-seeded', desktop.pid, server.pid, mainRpc, serverRpc, pageCdp, false)

    // Click Sessions nav
    await evalPage(pageCdp, `
      const nav = document.querySelector('nav[aria-label="Destinations"]');
      const btn = [...nav.querySelectorAll('button')].find(b => /^Sessions/i.test(b.getAttribute('aria-label') || b.textContent || ''));
      if (!btn) throw new Error('Sessions button not found');
      btn.click();
    `)
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Sessions navigation"]')`, 15_000, 'Sessions navigation')

    // Click through 8 chats (2 huge + 6 medium) and measure thread-switch latency
    const switchLatenciesMs = []
    for (const title of seeded.titles) {
      const t0 = performance.now()
      const clicked = await evalPage(pageCdp, `
        const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
        const btn = [...nav.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').includes(${JSON.stringify(title)}) || (b.textContent || '').includes(${JSON.stringify(title)}));
        if (!btn) return false;
        btn.click();
        return true;
      `)
      if (!clicked) {
        throw new Error(`could not find chat button for "${title}"`)
      }
      await waitForPage(pageCdp, `document.body.innerText.includes(${JSON.stringify(`for ${title}`)})`, 20_000, `chat ${title}`)
      switchLatenciesMs.push(Number((performance.now() - t0).toFixed(1)))
      await sleep(300)
    }

    // Re-click the first huge chat to measure warm thread-switch latency
    const tWarm = performance.now()
    const warmClicked = await evalPage(pageCdp, `
      const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
      const btn = [...nav.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').includes(${JSON.stringify(seeded.titles[0])}) || (b.textContent || '').includes(${JSON.stringify(seeded.titles[0])}));
      if (!btn) return false;
      btn.click();
      return true;
    `)
    if (!warmClicked) throw new Error(`could not find warm-switch chat button for "${seeded.titles[0]}"`)
    await waitForPage(pageCdp, `document.body.innerText.includes(${JSON.stringify(`for ${seeded.titles[0]}`)})`, 15_000, 'warm huge chat')
    const warmSwitchMs = Number((performance.now() - tWarm).toFixed(1))

    // Open Browser destination and load 3 local pages (page 1 has cross-site iframe)
    await evalPage(pageCdp, `
      const nav = document.querySelector('nav[aria-label="Destinations"]');
      const btn = [...nav.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent || '').trim() === 'Browser');
      if (!btn) throw new Error('Browser button not found');
      btn.click();
    `)
    await sleep(1000)

    for (let i = 1; i <= 3; i++) {
      const targetUrl = `http://127.0.0.1:${PAGES_PORT}/page${i}`
      if (i === 1) {
        await evalPage(pageCdp, `await window.manorDesktop.browser.navigate(${JSON.stringify(targetUrl)}, 'browser:home')`)
      } else {
        await evalPage(pageCdp, `await window.manorDesktop.browser.newTab('browser:home', ${JSON.stringify(targetUrl)})`)
      }
      await sleep(1500)
    }

    // Sample while 3 browser tabs are loaded and a filling sidebar webview is visible,
    // so the check catches any GPU rounded-mask regression on `<webview>` containers.
    await waitForPage(
      pageCdp,
      `(() => { const el = document.querySelector('[data-browser-webview][data-presentation="sidebar"]'); return el && el.getBoundingClientRect().width > 100 && el.getBoundingClientRect().height > 100; })()`,
      10_000,
      'visible sidebar browser webview',
    )
    await sleep(1500)
    const heavyBrowserVisible = await sampleMemory('heavy-browser-visible', desktop.pid, server.pid, mainRpc, serverRpc, pageCdp, false)

    // Switch back to Sessions -> Huge Architecture Thread while 3 tabs stay parked
    await evalPage(pageCdp, `
      const nav = document.querySelector('nav[aria-label="Destinations"]');
      const btn = [...nav.querySelectorAll('button')].find(b => /^Sessions/i.test(b.getAttribute('aria-label') || b.textContent || ''));
      if (btn) btn.click();
    `)
    await sleep(600)

    // Trigger 2 concurrent streaming turns over WebSocket on two chats and confirm both stay active concurrently
    const ws = new WebSocket(`${ORIGIN.replace('http', 'ws')}/ws`)
    let dirMsg = null
    const streamingChats = new Set()
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.type === 'directory') dirMsg = m
      if (typeof m.chatId === 'string') {
        if (m.type === 'delta' || (m.type === 'turn_state' && m.state === 'running')) {
          streamingChats.add(m.chatId)
        } else if (m.type === 'turn_state' && (m.state === 'done' || m.state === 'error' || m.state === 'stopped')) {
          streamingChats.delete(m.chatId)
        }
      }
    })
    await new Promise((done, reject) => {
      ws.addEventListener('open', done, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    const waitDirStart = Date.now()
    while (!dirMsg && Date.now() - waitDirStart < 10_000) await sleep(50)
    const targetChats = (dirMsg?.chats ?? []).filter((c) => c.title?.startsWith('Huge ')).slice(0, 2)
    if (targetChats.length < 2) throw new Error(`expected 2 huge chats for concurrent turns, found ${targetChats.length}`)
    for (const c of targetChats) {
      ws.send(JSON.stringify({ type: 'send_message', chatId: c.id, text: 'slow turn, please' }))
    }
    const waitStreamStart = Date.now()
    while (targetChats.some((c) => !streamingChats.has(c.id)) && Date.now() - waitStreamStart < 10_000) {
      await sleep(50)
    }
    if (targetChats.some((c) => !streamingChats.has(c.id))) {
      throw new Error(`concurrent streaming turns did not start (active=${streamingChats.size}/${targetChats.length})`)
    }
    await sleep(1500)

    const heavyActive = await sampleMemory('heavy-active', desktop.pid, server.pid, mainRpc, serverRpc, pageCdp, args.profile)

    ws.close()

    return {
      seeded: { ...seeded, dbSizeMb },
      idleSeeded,
      heavyBrowserVisible,
      heavyActive,
      latency: {
        switchLatenciesMs,
        medianSwitchMs: median(switchLatenciesMs),
        warmSwitchMs,
      },
    }
  } finally {
    pageCdp?.close()
    mainRpc?.close()
    serverRpc?.close()
    await stopGroups()
    pagesServer.close()
  }
}

function median(arr) {
  if (arr.length === 0) return 0
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

function printBreakdown(sample) {
  console.log(`\n=== ${sample.label} ===`)
  console.log(`Total physical footprint: ${sample.totalFootprintMb} MB | Total RSS: ${sample.totalRssMb} MB | Processes: ${sample.processCount}`)
  console.log('Footprint by role (MB):', sample.footprintByRoleMb)
  console.log('RSS by role (MB):      ', sample.rssByRoleMb)
  console.log('Renderer metrics:      ', sample.renderer)
  if (sample.mainV8) console.log('Main V8:               ', { heapUsedMb: sample.mainV8.heapUsedMb, heapTotalMb: sample.mainV8.heapTotalMb, externalMb: sample.mainV8.externalMb, arrayBuffersMb: sample.mainV8.arrayBuffersMb, mallocedMb: sample.mainV8.mallocedMb })
  if (sample.serverV8) console.log('Server V8:             ', { heapUsedMb: sample.serverV8.heapUsedMb, heapTotalMb: sample.serverV8.heapTotalMb, externalMb: sample.serverV8.externalMb, arrayBuffersMb: sample.serverV8.arrayBuffersMb, mallocedMb: sample.serverV8.mallocedMb })
  if (args.profile) {
    for (const p of sample.processes) {
      console.log(`  [pid ${p.pid}] ${p.role}: footprint=${p.footprintMb} MB (peak=${p.peakMb} MB) rss=${p.rssMb} MB ${p.contents.length ? `contents=${JSON.stringify(p.contents)}` : ''}`)
      if (p.topCategories) {
        for (const c of p.topCategories.slice(0, 8)) {
          console.log(`      ${c.name.padEnd(28)} dirty=${String(c.dirtyMb).padStart(6)} MB  swap=${String(c.swappedMb).padStart(5)} MB  reclaim=${String(c.reclaimableMb).padStart(5)} MB`)
        }
      }
    }
    if (sample.memoryInfra) {
      console.log('  Chromium memory-infra allocators (MB):')
      for (const [pid, allocs] of Object.entries(sample.memoryInfra)) {
        const top = Object.entries(allocs).sort((a, b) => b[1] - a[1]).slice(0, 15)
        console.log(`    pid ${pid}:`, Object.fromEntries(top))
      }
    }
  }
}

async function main() {
  mkdirSync(BENCH, { recursive: true })
  const realBench = realpathSync(BENCH)
  if (!underTmp(realBench)) fail('--dir must resolve under /tmp')
  for (const [childPath, name] of [[WEB_DIST, 'web'], [SERVER_BUNDLE, 'server']]) {
    let stat
    try { stat = lstatSync(childPath) } catch (err) { if (err?.code === 'ENOENT') continue; throw err }
    if (stat.isSymbolicLink() || realpathSync(childPath) !== join(realBench, name)) {
      fail(`${childPath} must be a plain folder inside --dir`)
    }
  }
  if (!args['skip-build'] || !existsSync(join(WEB_DIST, 'index.html')) || !existsSync(join(SERVER_BUNDLE, 'dist/main.mjs'))) {
    await buildArtifacts()
  }

  const allRuns = []
  for (let r = 0; r < RUNS; r++) {
    log(`--- run ${r + 1}/${RUNS} ---`)
    const entry = {}
    if (args.mode === 'idle' || args.mode === 'both') {
      entry.idle = await runIdleScenario()
      printBreakdown(entry.idle.idleColdVisible)
      printBreakdown(entry.idle.idleColdHidden)
    }
    if (args.mode === 'heavy' || args.mode === 'both') {
      entry.heavy = await runHeavyScenario()
      printBreakdown(entry.heavy.idleSeeded)
      printBreakdown(entry.heavy.heavyBrowserVisible)
      printBreakdown(entry.heavy.heavyActive)
      console.log('Thread switch latency (ms):', entry.heavy.latency)
    }
    allRuns.push(entry)
  }

  const summary = {
    runs: RUNS,
    at: new Date().toISOString(),
    ...(allRuns[0]?.idle ? {
      idleColdVisibleFootprintMb: median(allRuns.map((r) => r.idle.idleColdVisible.totalFootprintMb)),
      idleColdVisibleRssMb: median(allRuns.map((r) => r.idle.idleColdVisible.totalRssMb)),
      idleColdHiddenFootprintMb: median(allRuns.map((r) => r.idle.idleColdHidden.totalFootprintMb)),
    } : {}),
    ...(allRuns[0]?.heavy ? {
      idleSeededFootprintMb: median(allRuns.map((r) => r.heavy.idleSeeded.totalFootprintMb)),
      heavyBrowserVisibleFootprintMb: median(allRuns.map((r) => r.heavy.heavyBrowserVisible.totalFootprintMb)),
      heavyFootprintMb: median(allRuns.map((r) => r.heavy.heavyActive.totalFootprintMb)),
      heavyRssMb: median(allRuns.map((r) => r.heavy.heavyActive.totalRssMb)),
      medianSwitchMs: median(allRuns.map((r) => r.heavy.latency.medianSwitchMs)),
      warmSwitchMs: median(allRuns.map((r) => r.heavy.latency.warmSwitchMs)),
    } : {}),
  }
  console.log('\n=== SUMMARY (MEDIANS) ===')
  console.log(JSON.stringify(summary, null, 2))

  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify({ summary, runs: allRuns }, null, 2)}\n`)
    log(`wrote ${args.out}`)
  }

  if (args.check) {
    // Regression ceilings over measured post-optimization medians, with headroom for
    // macOS display/memory variance while still failing loudly if a GPU render-pass
    // mask, eager server bundle, or thread-cache regression returns.
    const budgets = [
      { name: 'idleColdVisibleFootprintMb', value: summary.idleColdVisibleFootprintMb, max: 260, unit: 'MB' },
      { name: 'idleSeededFootprintMb', value: summary.idleSeededFootprintMb, max: 380, unit: 'MB' },
      { name: 'heavyBrowserVisibleFootprintMb', value: summary.heavyBrowserVisibleFootprintMb, max: 540, unit: 'MB' },
      { name: 'heavyFootprintMb', value: summary.heavyFootprintMb, max: 580, unit: 'MB' },
      { name: 'warmSwitchMs', value: summary.warmSwitchMs, max: 300, unit: 'ms' },
    ].filter((b) => typeof b.value === 'number')
    if (budgets.length === 0) fail('no memory budgets were evaluated')
    const table = budgets.map((b) => ({
      metric: b.name,
      measured: `${b.value} ${b.unit}`,
      budget: `<= ${b.max} ${b.unit}`,
      status: b.value <= b.max ? 'ok' : 'OVER_BUDGET',
    }))
    console.log('\n=== MEMORY BUDGET CHECK ===')
    console.table(table)
    const failures = table.filter((row) => row.status !== 'ok')
    if (failures.length > 0) {
      console.error('Memory budget exceeded:', failures)
      process.exit(1)
    }
  }
}

main().catch(async (error) => {
  console.error(error)
  await stopGroups()
  process.exit(1)
})

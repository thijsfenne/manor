#!/usr/bin/env node
/**
 * Repeatable view-opening and heavy-load benchmark for Manor desktop.
 *
 * Measures press-to-feedback, press-to-first-paint, press-to-complete-still-frame,
 * layout shift (CLS + element bounding-box shift in px), scroll drift, late parts,
 * and fast 10-chat switching across chats (small DM, long project thread, Session
 * with result cards, picture-heavy chat) and every other screen (Mail, Knowledge,
 * Files, Design, Scheduled, Agents, Sessions, Usage, Settings, and the Agent settings,
 * Design and Browser panels) — first open, warm, and after an app restart, quiet and under
 * repeatable heavy-load profiles. A screen is opened as a hand does it: the pointer reaches
 * the door 120 ms before the press.
 *
 * Also measures the start of the app, from the launch of the desktop process to the window,
 * the rail, the last chat and a still frame: with an empty profile, on the second start,
 * on later starts (warm code cache), and when a closed window is opened again.
 *
 * `--parts motion` (not in the default set) measures a long, heavy Session and DM with code,
 * tables, pictures and file cards in use: a fast scroll up while older messages load, a
 * scroll while a reply streams, and typing while a reply streams. It reports late frames,
 * the longest main thread block, input delay and jumps of the reading position.
 *
 * `--parts search` (not in the default set) measures the four searches with as much data as a
 * busy Mac holds: from the last key to the drawn results in the palette, find in thread,
 * the Knowledge filter and Mail, with the longest main thread block of each.
 *
 * Runs completely isolated under /tmp (never touching ~/.manor or port 43179).
 *
 * Usage:
 *   node scripts/bench-open.mjs [--runs 5] [--load quiet|cpu16|cpu32|real-jobs|mem-pressure]
 *     [--parts chats,screens,restart,start,motion,search] [--skip-build] [--out result.json] [--capture-dir /tmp/manor-open-frames]
 */

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)))
const { values: args } = parseArgs({
  options: {
    dir: { type: 'string', default: '/tmp/manor-bench-open' },
    load: { type: 'string', default: 'quiet' },
    runs: { type: 'string', default: '3' },
    port: { type: 'string', default: '43172' },
    'cdp-port': { type: 'string', default: '9355' },
    'main-inspect': { type: 'string', default: '9356' },
    'server-inspect': { type: 'string', default: '9357' },
    'skip-build': { type: 'boolean', default: false },
    // How long the pointer is on a door before the press; 0 is a keyboard or a very quick hand.
    hover: { type: 'string', default: '120' },
    parts: { type: 'string', default: 'chats,screens,restart,start' },
    // A DevTools trace per motion case, written next to this path prefix.
    trace: { type: 'string' },
    // Settled Sessions in the seeded directory, which every start has to receive and draw.
    settled: { type: 'string', default: '600' },
    'capture-dir': { type: 'string' },
    out: { type: 'string' },
  },
})

const VALID_LOADS = new Set(['quiet', 'cpu16', 'cpu32', 'real-jobs', 'mem-pressure'])
if (!VALID_LOADS.has(args.load)) {
  console.error(`--load must be one of ${[...VALID_LOADS].join(', ')}`)
  process.exit(1)
}
const PARTS = new Set(args.parts.split(','))
for (const part of PARTS) {
  if (!['chats', 'screens', 'restart', 'start', 'motion', 'search'].includes(part)) {
    console.error(`--parts knows chats, screens, restart, start, motion and search, not ${part}`)
    process.exit(1)
  }
}
const BENCH = resolve(args.dir)
const underTmp = (p) => p.startsWith('/tmp/') || p.startsWith('/private/tmp/')
if (!underTmp(BENCH)) {
  console.error('--dir must live under /tmp')
  process.exit(1)
}

const num = (name, min = 1) => {
  const v = Number(args[name])
  if (!Number.isInteger(v) || v < min) {
    console.error(`--${name} must be an integer >= ${min}`)
    process.exit(1)
  }
  return v
}
const RUNS = num('runs', 1)
const SETTLED = num('settled', 0)
const HOVER_MS = num('hover', 0)
const PORT = num('port', 1024)
const CDP_PORT = num('cdp-port', 1024)
const MAIN_INSPECT = num('main-inspect', 1024)
const SERVER_INSPECT = num('server-inspect', 1024)
if ([PORT, CDP_PORT, MAIN_INSPECT, SERVER_INSPECT].includes(43179)) {
  console.error('43179 is the live app port')
  process.exit(1)
}
const ORIGIN = `http://127.0.0.1:${PORT}`
const WEB_DIST = join(BENCH, 'web')
const SERVER_BUNDLE = join(BENCH, 'server')

const requireDesktop = createRequire(join(REPO, 'apps/desktop/package.json'))
const ELECTRON = requireDesktop('electron')

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = (msg) => console.error(`[bench-open] ${msg}`)

const groups = new Set()
function spawnGroup(command, argv, options) {
  const child = spawn(command, argv, { ...options, detached: true })
  groups.add(child)
  child.on('error', (error) => log(`spawn error (${command}): ${error.message}`))
  return child
}
async function stopGroup(child) {
  groups.delete(child)
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  const start = Date.now()
  while (child.exitCode === null && child.signalCode === null && Date.now() - start < 4000) {
    await sleep(80)
  }
  try { process.kill(-child.pid, 'SIGKILL') } catch {}
}
async function stopGroups() {
  for (const child of [...groups]) {
    try { process.kill(-child.pid, 'SIGTERM') } catch {}
  }
  const start = Date.now()
  while ([...groups].some((c) => c.exitCode === null && c.signalCode === null) && Date.now() - start < 6000) {
    await sleep(80)
  }
  for (const child of [...groups]) {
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
      for (const { reject } of this.pending.values()) reject(new Error('CDP socket closed'))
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
  on(method, fn) {
    const set = this.listeners.get(method) ?? new Set()
    set.add(fn)
    this.listeners.set(method, set)
    return () => set.delete(fn)
  }
  close() {
    try { this.ws.close() } catch {}
  }
}

async function connectInspector(port, pick = () => true, timeoutMs = 25_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (res.ok) {
        const list = await res.json()
        const target = list.find((item) => item.webSocketDebuggerUrl && pick(item))
        if (target) {
          const ws = new WebSocket(target.webSocketDebuggerUrl)
          await new Promise((done, reject) => {
            ws.addEventListener('open', done, { once: true })
            ws.addEventListener('error', reject, { once: true })
          })
          return new WsRpc(ws)
        }
      }
    } catch {}
    await sleep(120)
  }
  throw new Error(`Timed out waiting for inspector on port ${port}`)
}

async function evalNode(rpc, expression) {
  const res = await rpc.send('Runtime.evaluate', {
    expression: `(async () => (${expression}))()`,
    includeCommandLineAPI: true,
    returnByValue: true,
    awaitPromise: true,
  })
  if (res.exceptionDetails) throw new Error(`eval error: ${JSON.stringify(res.exceptionDetails)}`)
  return res.result?.value
}

async function evalPage(cdp, fnBody) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${fnBody} })()`,
    returnByValue: true,
    awaitPromise: true,
  })
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'page eval error'
    throw new Error(desc)
  }
  return res.result?.value
}

async function waitForPage(cdp, predicateJs, timeoutMs, label) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ok = await evalPage(cdp, `return Boolean(${predicateJs})`).catch(() => false)
    if (ok) return
    await sleep(50)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

/**
 * Runs in the built page before anything else and notes, on the page's own clock, when the
 * window first painted, when the rail and the last chat stood in it, and the last visible
 * change and layout shift after that. `performance.timeOrigin` ties it to the launch.
 */
const START_PROBE = `(() => {
  const probe = window.__manorStart = { origin: performance.timeOrigin, railMs: null, chatMs: null, stillMs: null, cls: 0, loadingMs: 0, late: [] };
  let previous = null;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (probe.railMs === null) continue;
        probe.cls += entry.value;
        probe.stillMs = Math.max(probe.stillMs || 0, entry.startTime);
        if (probe.late.length < 12) probe.late.push({ atMs: Math.round(entry.startTime), kind: 'shift', value: Number(entry.value.toFixed(4)), what: (entry.sources || []).slice(0, 3).map((s) => s.node && (s.node.className || s.node.nodeName || '').toString().slice(0, 50)) });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
  new MutationObserver((records, observer) => {
    // Once the start is over it must not cost the later parts a layout per change.
    if (probe.done) { observer.disconnect(); return; }
    if (probe.chatMs === null) return;
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      const box = node.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.bottom < 0 || box.top > innerHeight) continue;
      probe.stillMs = performance.now();
      if (probe.late.length < 12) probe.late.push({ atMs: Math.round(probe.stillMs), kind: 'add', what: (node.tagName + ' ' + (node.getAttribute('class') || '')).slice(0, 60) });
      return;
    }
  }).observe(document, { childList: true, subtree: true });
  const tick = (now) => {
    if (probe.railMs === null && document.querySelector('nav[aria-label=\\"Destinations\\"]')) probe.railMs = now;
    const stage = document.querySelector('.stage-canvas');
    const text = stage ? stage.textContent : (document.body ? document.body.textContent : '');
    const notes = [...document.querySelectorAll('.late-note')];
    const unseen = notes.length > 0 && notes.every((note) => getComputedStyle(note).opacity === '0');
    if (previous !== null && !unseen && /(Loading|Opening|Connecting)[^]{0,40}\u2026/.test(text)) probe.loadingMs += now - previous;
    previous = now;
    if (probe.chatMs === null && [...document.querySelectorAll('.stage-canvas [data-transcript-row]')].some((row) => row.textContent.includes('FINAL_MARKER_'))) { probe.chatMs = now; probe.stillMs = Math.max(now, probe.stillMs || 0); }
    if (now < 20000 && (probe.chatMs === null || now - probe.stillMs < 1500)) requestAnimationFrame(tick);
    else probe.done = true;
  };
  requestAnimationFrame(tick);
})()`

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
  const index = join(WEB_DIST, 'index.html')
  writeFileSync(index, readFileSync(index, 'utf8').replace('<head>', `<head><script>${START_PROBE}</script>`))
  log('bundling server')
  execFileSync('node', [join(REPO, 'apps/server/scripts/build-bundle.mjs'), SERVER_BUNDLE], {
    cwd: join(REPO, 'apps/server'),
    stdio: 'inherit',
  })
  log('building desktop shell')
  execFileSync('pnpm', ['--filter', '@manor/desktop', 'build'], { cwd: REPO, stdio: 'inherit' })
}

/** Seeds a rich isolated house: SQLite DB, temp vault, temp git repo, PNG images, delivered HTML page, designs, routines. */
function seedFixture(runDir) {
  const dbPath = join(runDir, 'data', 'sqlite', 'manor.db')
  const vaultDir = join(runDir, 'vault')
  const repoDir = join(runDir, 'repo')
  const mediaDir = join(runDir, 'data', 'media')
  mkdirSync(join(runDir, 'data', 'sqlite'), { recursive: true })
  mkdirSync(vaultDir, { recursive: true })
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(mediaDir, { recursive: true })

  // Yesterday's price list, as large as the real one: the day's first Usage visit finds it a day old.
  const price = { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7, cache_creation_input_token_cost: 3.75e-6 }
  writeFileSync(join(runDir, 'data', 'usage-rates.json'), JSON.stringify({
    fetchedAt: Date.now() - 25 * 60 * 60_000,
    document: Object.fromEntries(Array.from({ length: 2_800 }, (_, i) => [`provider-${i % 40}/bench-model-${i}`, { ...price, notes: 'x'.repeat(1_500) }])),
  }))

  // Seed vault notes for Knowledge
  for (let i = 1; i <= 900; i += 1) {
    const folder = i <= 8 ? 'Projects' : i <= 14 ? 'Notes' : i <= 20 ? 'Daily' : `Archive/${2000 + (i % 24)}`
    mkdirSync(join(vaultDir, folder), { recursive: true })
    writeFileSync(
      join(vaultDir, folder, `Note-${String(i).padStart(2, '0')}.md`),
      `# Note ${i}\n\nSummary for knowledge note ${i} with concrete architecture points.\n\n- Action item ${i}A\n- Action item ${i}B\n`,
    )
  }

  // Seed a small git repo for Files panel
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Bench',
    GIT_AUTHOR_EMAIL: 'bench@example.invalid',
    GIT_COMMITTER_NAME: 'Bench',
    GIT_COMMITTER_EMAIL: 'bench@example.invalid',
  }
  for (const sub of ['src/components', 'src/lib', 'src/hooks', 'docs']) {
    mkdirSync(join(repoDir, sub), { recursive: true })
    for (let f = 1; f <= 10; f += 1) {
      writeFileSync(join(repoDir, sub, `module_${f}.ts`), `export const item_${f} = ${f}\n`)
    }
  }
  execFileSync('git', ['init', '-q'], { cwd: repoDir, env: gitEnv, stdio: 'ignore' })
  execFileSync('git', ['add', '-A'], { cwd: repoDir, env: gitEnv, stdio: 'ignore' })
  execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repoDir, env: gitEnv, stdio: 'ignore' })

  // Seed a delivered HTML page on disk for Picture Heavy DM
  const deliveredHtmlPath = join(runDir, 'data', 'delivered-chart.html')
  writeFileSync(
    deliveredHtmlPath,
    `<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;background:#111316;color:#eee;">
      <h2 style="margin:0 0 12px">Weekly render report</h2>
      <div style="height:420px;display:flex;align-items:flex-end;gap:12px;">
        <div style="flex:1;height:60%;background:#4a7cff;border-radius:6px"></div>
        <div style="flex:1;height:85%;background:#39b56a;border-radius:6px"></div>
        <div style="flex:1;height:45%;background:#e39b38;border-radius:6px"></div>
        <div style="flex:1;height:95%;background:#d95b7a;border-radius:6px"></div>
      </div>
      <p style="margin-top:16px">Report rendered cleanly at final height.</p>
    </body></html>`,
  )

  // Real valid 640x420 solid PNG (small compressed size, real image decode)
  const seeder = `
import { createSqliteStore } from ${JSON.stringify(join(REPO, 'apps/server/src/stores/sqliteStore.ts'))}
import { SqliteRecords } from ${JSON.stringify(join(REPO, 'apps/server/src/stores/sqliteDatabase.ts'))}
import { FRESH_DATABASE_MARK } from ${JSON.stringify(join(REPO, 'apps/server/src/stores/index.ts'))}
import { deflateSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'

function makePng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 4, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
    return Buffer.concat([head, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 3] = (r + (x & 31)) & 255
      raw[row + 2 + x * 3] = (g + (y & 31)) & 255
      raw[row + 3 + x * 3] = b
    }
  }
  const idat = deflateSync(raw)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const dbPath = process.argv[2]!
const repoDir = process.argv[3]!
const deliveredHtmlPath = process.argv[4]!
const pngDir = process.argv[5]!

const store = createSqliteStore({ filename: dbPath, seed: true })
new SqliteRecords(store.db, 'migration').set(FRESH_DATABASE_MARK, { at: Date.now() })
const roster = await store.loadRoster()
const marlow = roster.find((a) => a.id === 'marlow') ?? roster[0]!
const sage = roster.find((a) => a.id === 'sage') ?? roster[1] ?? roster[0]!
const smith = roster.find((a) => a.id === 'smith') ?? roster[2] ?? roster[0]!

// Write 8 distinct PNGs to disk (for evidence and delivered images)
const pngPaths: string[] = []
const pngBufs: Buffer[] = []
const pngDataUrls: string[] = []
for (let i = 0; i < 8; i += 1) {
  const w = i % 2 === 0 ? 640 : 480
  const h = i % 2 === 0 ? 380 : 600
  const buf = makePng(w, h, 40 + i * 22, 80 + i * 15, 140 + i * 10)
  const p = pngDir + '/img-' + i + '.png'
  writeFileSync(p, buf)
  pngPaths.push(p)
  pngBufs.push(buf)
  pngDataUrls.push('data:image/png;base64,' + buf.toString('base64'))
}

// Create projects Atlas (linked repo) and Studio
const atlas = await store.createProject('Atlas')
await store.updateProject(atlas.id, 'Atlas', [repoDir], 'compass', '#3b82f6', 'project')
const studio = await store.createProject('Studio')

// 1. Small DM (Marlow)
const existingChats = await store.listChats()
let smallDm = existingChats.find((c) => c.kind === 'dm' && c.memberIds[0] === marlow.id)
if (!smallDm) smallDm = await store.createChat({ kind: 'dm', title: marlow.name, memberIds: [marlow.id] })
const insertStmt = store.db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
const metaStmt = store.db.prepare("INSERT INTO records(collection, key, value) VALUES('transcriptMetadata', ?, ?) ON CONFLICT(collection, key) DO UPDATE SET value = excluded.value")

function fillChat(chatId: string, turns: number, toolsPerTurn: number, agentId: string, marker: string) {
  const filler = 'Measured transcript paragraph with **bold** details, \`inlineCode\`, and clear spacing for realistic rendering. '.repeat(3)
  let seq = 0
  // The last event ends now, as the listing says it does, so the chat's disk copy counts as current.
  const baseTs = Date.now() - turns * (3 + toolsPerTurn) * 1000
  store.db.exec('BEGIN IMMEDIATE')
  for (let t = 0; t < turns; t += 1) {
    seq += 1
    const uId = chatId.slice(0, 6) + '_u_' + t
    insertStmt.run(chatId, uId, JSON.stringify({
      id: uId, ts: baseTs + seq * 1000, type: 'user_message',
      text: t === turns - 1 ? 'Latest question for ' + marker : (t % 3 === 0 ? 'Quick check #' + t : 'User message ' + t + ' in ' + marker + ' with enough text to wrap onto two lines.'),
      mentions: [], dispatchState: 'completed',
    }))
    for (let s = 0; s < toolsPerTurn; s += 1) {
      seq += 1
      const sId = chatId.slice(0, 6) + '_t_' + t + '_' + s
      insertStmt.run(chatId, sId, JSON.stringify({
        id: sId, ts: baseTs + seq * 1000, type: 'tool_use',
        agentId, turnId: 'turn_' + t, toolCallId: 'call_' + t + '_' + s,
        tool: 'Read', detail: 'src/components/module_' + ((s % 10) + 1) + '.ts', status: 'done',
      }))
    }
    seq += 1
    const aId = chatId.slice(0, 6) + '_a_' + t
    insertStmt.run(chatId, aId, JSON.stringify({
      id: aId, ts: baseTs + seq * 1000, type: 'agent_message',
      agentId, turnId: 'turn_' + t, messageId: 'msg_' + t,
      text: t === turns - 1
        ? 'FINAL_MARKER_' + marker + ': Everything is ready and verified.'
        : (t % 4 === 0 ? 'Done.' : 'Reply #' + t + ' for ' + marker + '.\\n\\n' + filler),
      usage: { inputTokens: 1200, outputTokens: 280 },
    }))
    seq += 1
    const rId = chatId.slice(0, 6) + '_r_' + t
    insertStmt.run(chatId, rId, JSON.stringify({
      id: rId, ts: baseTs + seq * 1000, type: 'turn_result',
      agentId, turnId: 'turn_' + t, ok: true, durationMs: 900,
      usage: { inputTokens: 1200, outputTokens: 280 },
    }))
  }
  metaStmt.run(chatId, JSON.stringify({
    eventCount: seq,
    preview: 'FINAL_MARKER_' + marker + ': Everything is ready and verified.',
    fromUser: false,
    lastActivityAt: baseTs + seq * 1000,
    participants: {},
  }))
  store.db.exec('COMMIT')
}

fillChat(smallDm.id, 6, 0, marlow.id, 'SMALL_DM')

// 2. Picture-heavy DM (Sage): 8 real PNGs + delivered HTML page
let picDm = existingChats.find((c) => c.kind === 'dm' && c.memberIds[0] === sage.id)
if (!picDm) picDm = await store.createChat({ kind: 'dm', title: sage.name, memberIds: [sage.id] })
{
  let seq = 0
  const baseTs = Date.now() - 600_000
  store.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < 4; i += 1) {
    seq += 1
    const uId = 'pic_u_' + i
    insertStmt.run(picDm.id, uId, JSON.stringify({
      id: uId, ts: baseTs + seq * 1000, type: 'user_message',
      text: 'Check screenshots batch ' + (i + 1),
      images: [
        { name: 'shot-' + (i * 2) + '.png', dataUrl: pngDataUrls[i * 2]!, width: 640, height: 380 },
        { name: 'shot-' + (i * 2 + 1) + '.png', dataUrl: pngDataUrls[i * 2 + 1]!, width: 480, height: 600 },
      ],
      mentions: [], dispatchState: 'completed',
    }))
    seq += 1
    const aId = 'pic_a_' + i
    const isLast = i === 3
    insertStmt.run(picDm.id, aId, JSON.stringify({
      id: aId, ts: baseTs + seq * 1000, type: 'agent_message',
      agentId: sage.id, turnId: 'pic_turn_' + i, messageId: 'pic_msg_' + i,
      text: isLast ? 'FINAL_MARKER_PIC_DM: All 8 screenshots and the HTML report look sharp.' : 'Reviewed batch ' + (i + 1) + ', layout alignment is clean.',
      usage: { inputTokens: 800, outputTokens: 120 },
    }))
    seq += 1
    const rId = 'pic_r_' + i
    insertStmt.run(picDm.id, rId, JSON.stringify({
      id: rId, ts: baseTs + seq * 1000, type: 'turn_result',
      agentId: sage.id, turnId: 'pic_turn_' + i, ok: true, durationMs: 600,
      usage: { inputTokens: 800, outputTokens: 120 },
    }))
  }
  metaStmt.run(picDm.id, JSON.stringify({
    eventCount: seq,
    preview: 'FINAL_MARKER_PIC_DM: All 8 screenshots and the HTML report look sharp.',
    fromUser: false,
    lastActivityAt: baseTs + seq * 1000,
    participants: {},
  }))
  store.db.exec('COMMIT')
}
const deliveredHtml = readFileSync(deliveredHtmlPath)
await store.appendEvent(picDm.id, {
  type: 'file_delivery',
  agentId: sage.id,
  turnId: 'pic_turn_3',
  file: {
    id: 'html_doc_1',
    name: 'weekly-report.html',
    mimeType: 'text/html',
    size: deliveredHtml.length,
    caption: 'Weekly render report',
    path: deliveredHtmlPath,
  },
}, [{ id: 'html_doc_1', bytes: deliveredHtml }])

// 3. Long Project Thread (Atlas): 4,000 events (500 turns * 8 events)
const atlasThread = await store.createChat({ kind: 'project', projectId: atlas.id, title: 'Atlas' })
await store.setProjectThread(atlas.id, atlasThread.id)
fillChat(atlasThread.id, 500, 5, marlow.id, 'LONG_THREAD_ATLAS')

// 3b. Cold Long Project Thread (Studio): 4,000 events, never opened before restart
const studioThread = await store.createChat({ kind: 'project', projectId: studio.id, title: 'Studio' })
await store.setProjectThread(studio.id, studioThread.id)
fillChat(studioThread.id, 500, 5, marlow.id, 'LONG_THREAD_STUDIO')

// 4. Session with Result Cards (Ready handoff with 3 evidence thumbnails + tasks card)
const resultSession = await store.createChat({ kind: 'project', projectId: atlas.id, title: 'Export Result Session', mode: 'single' })
fillChat(resultSession.id, 14, 2, 'single', 'RESULT_SESSION')
const { handoff } = await store.reserveWorkHandoff({
  sourceChatId: atlasThread.id,
  sourceTurnId: 'turn_499',
  projectId: atlas.id,
  projectName: 'Atlas',
  title: 'Export Result Session',
  task: 'Deliver the export view with verified screenshots.',
  leadAgentId: 'single',
  leadAgentName: 'Claude',
  supportingAgentIds: [],
  supportingAgentNames: [],
})
await store.finalizeWorkHandoff(handoff.id, resultSession.id, {
  id: 'bench_handoff_start_1',
  type: 'system_note',
  kind: 'info',
  text: 'Started Export Result Session',
  workHandoffId: handoff.id,
})
await store.acceptWorkHandoff(resultSession.id, [])
await store.appendEvent(resultSession.id, {
  id: 'bench_result_todo_1',
  type: 'todo_update',
  agentId: 'single',
  turnId: 'turn_13',
  title: 'Ship export view',
  todos: [
    { content: 'Build export formatter', status: 'completed' },
    { content: 'Add layout checks', status: 'completed' },
    { content: 'Capture final screenshots', status: 'completed' },
  ],
})
await store.reachWorkGoal(
  handoff.id,
  {
    id: 'bench_handoff_goal_1',
    type: 'system_note',
    kind: 'info',
    text: 'FINAL_MARKER_RESULT_SESSION: Export view is complete and verified.',
    workGoalHandoffId: handoff.id,
    goalReport: {
      result: 'FINAL_MARKER_RESULT_SESSION: Export view is complete and verified.',
      points: ['Zero layout shift on open', 'Three verified screenshots attached', 'Memory stays within budget'],
      commit: { subject: 'Add export view', body: 'Verified across desktop and mobile.' },
      evidence: [
        { id: 'ev_0', name: 'desktop-after.png', mimeType: 'image/png', size: pngBufs[0]!.length, width: 640, height: 380 },
        { id: 'ev_1', name: 'thread-after.png', mimeType: 'image/png', size: pngBufs[1]!.length, width: 480, height: 600 },
        { id: 'ev_2', name: 'cards-after.png', mimeType: 'image/png', size: pngBufs[2]!.length, width: 640, height: 380 },
      ],
    },
  },
  [
    { id: 'ev_0', bytes: pngBufs[0]! },
    { id: 'ev_1', bytes: pngBufs[1]! },
    { id: 'ev_2', bytes: pngBufs[2]! },
  ],
  ['src/components/module_1.ts', 'src/lib/module_2.ts'],
)

// 5. 10 Fast-Switch Sessions (in a threadless project so all 10 sit directly in Sessions navigation)
const quickProject = await store.createProject('Quick')
const switchChats: { id: string; title: string; marker: string }[] = []
for (let i = 1; i <= 10; i += 1) {
  const title = 'Switch Session ' + String(i).padStart(2, '0')
  const c = await store.createChat({ kind: 'project', projectId: quickProject.id, title, mode: 'single' })
  const marker = 'SWITCH_' + String(i).padStart(2, '0')
  fillChat(c.id, 10 + i * 2, 2, 'single', marker)
  switchChats.push({ id: c.id, title, marker })
}

// 6. 2 Background Streaming Sessions (for heavy load profile)
const bg1 = await store.createChat({ kind: 'project', projectId: studio.id, title: 'Bg Stream 1', mode: 'single' })
const bg2 = await store.createChat({ kind: 'project', projectId: studio.id, title: 'Bg Stream 2', mode: 'single' })
fillChat(bg1.id, 5, 1, 'single', 'BG_1')
fillChat(bg2.id, 5, 1, 'single', 'BG_2')

// 7. Seed 3 Routines for Scheduled screen
for (let i = 1; i <= 3; i += 1) {
  await store.saveRoutine({
    name: 'Daily Digest ' + i,
    description: 'Summarize open work',
    prompt: 'Review open tasks and report status.',
    cron: '0 ' + (8 + i) + ' * * *',
    timezone: 'Europe/Amsterdam',
    enabled: true,
    notify: false,
    projectId: atlas.id,
    chatId: null,
    agentId: marlow.id,
    model: null,
    effort: null,
    runAt: null,
    lateUntil: null,
    action: 'run',
  })
}

// 7b. A DM read for months (11,000 events, 40 files) and 16,000 counted turns, for the
// screens that read a whole history: an agent's Library and the Cost page
let heavyDm = existingChats.find((c) => c.kind === 'dm' && c.memberIds[0] === smith.id)
if (!heavyDm) heavyDm = await store.createChat({ kind: 'dm', title: smith.name, memberIds: [smith.id] })
fillChat(heavyDm.id, 1375, 5, smith.id, 'HEAVY_DM')
{
  const runs = new SqliteRecords<Record<string, unknown>>(store.db, 'usageRuns')
  const patch = store.db.prepare('UPDATE events SET payload = ? WHERE chat_id = ? AND event_id = ?')
  store.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < 40; i += 1) {
    const id = heavyDm.id.slice(0, 6) + '_u_' + i * 30
    patch.run(JSON.stringify({
      id, ts: Date.now() - (1375 - i * 30) * 120_000, type: 'user_message', text: 'Check this screenshot', mentions: [], dispatchState: 'completed',
      images: [{ name: 'heavy-' + i + '.png', dataUrl: pngDataUrls[i % 8]!, width: 640, height: 380 }],
    }), heavyDm.id, id)
  }
  for (let i = 0; i < 16_000; i += 1) {
    runs.set('bench-run-' + i, {
      chatId: heavyDm.id, agentId: [marlow.id, sage.id, smith.id][i % 3], at: Date.now() - i * 600_000,
      inputTokens: 1200 + i, outputTokens: 280, costUsd: 0.02, reportedModel: 'claude-opus-5-6', driver: 'claude', split: null, reported: true,
    })
  }
  store.db.exec('COMMIT')
}

// 8. The long tail a house collects: settled Sessions with their cards, and as many plain ones
const settledCount = Number(process.argv[6] ?? '0')
if (settledCount > 0) {
  const chatRecords = new SqliteRecords<Record<string, unknown>>(store.db, 'chats')
  const handoffRecords = new SqliteRecords<Record<string, unknown>>(store.db, 'workHandoffs')
  const chatRow = chatRecords.get(resultSession.id)!
  const handoffRow = handoffRecords.get(handoff.id)!
  const projectIds = [atlas.id, studio.id, quickProject.id]
  store.db.exec('BEGIN IMMEDIATE')
  for (let i = 0; i < settledCount * 2; i += 1) {
    const at = Date.now() - (i + 2) * 3_600_000
    const id = 'bench_settled_chat_' + i
    const projectId = projectIds[i % 3]!
    chatRecords.set(id, { ...chatRow, id, projectId, title: 'Settled Session ' + i, createdAt: at, lastMessageAt: at, settledAt: at })
    if (i % 2 === 1) continue
    const cardId = 'bench_settled_card_' + i
    handoffRecords.set(cardId, {
      ...handoffRow, id: cardId, workChatId: id, projectId, title: 'Settled Session ' + i, assignmentKey: cardId,
      sourceTurnId: 'settled_turn_' + i, state: 'settled', task: 'Deliver a settled change. '.repeat(90),
      createdAt: at, acceptedAt: at, goalReachedAt: at, goalConfirmedAt: at,
      goalCompletion: { status: 'complete', operation: 'commit', requestEventId: 'settled_' + i, completedAt: at, repos: [], commits: [], committed: [] },
    })
  }
  store.db.exec('COMMIT')
}

// 9. A long Session and a long DM full of code, tables, pictures and file cards (--parts motion)
let richSession: { id: string; name: string; marker: string } | undefined
let richDm: { id: string; name: string; marker: string } | undefined
if (process.argv[7] === 'motion') {
  const fence = '\`\`\`'
  const code = (n: number) => fence + 'ts\\n' + Array.from({ length: 28 }, (_, l) => 'export const value_' + n + '_' + l + ' = compute(' + l + ', { retries: ' + n + ', label: "row ' + l + '" })').join('\\n') + '\\n' + fence
  const table = (n: number) => '| Case | Before | After | Note |\\n| --- | --- | --- | --- |\\n' + Array.from({ length: 10 }, (_, l) => '| case ' + l + ' | ' + (n + l) + ' ms | **' + l + ' ms** | \`src/module_' + l + '.ts\` |').join('\\n')
  const prose = 'A measured paragraph with **bold** details, \`inlineCode\`, a [link](https://example.invalid/page) and enough words to wrap over a few lines of the column. '
  const fillRich = async (chatId: string, agentId: string, marker: string) => {
    const turns = 300
    const start = Date.now() - turns * 60_000
    const prefix = 'rich_' + chatId.slice(0, 6)
    const already = (store.db.prepare('SELECT count(*) AS cnt FROM events WHERE chat_id = ?').get(chatId) as { cnt: number }).cnt
    let seq = 0
    const put = (id: string, event: Record<string, unknown>) => { seq += 1; insertStmt.run(chatId, id, JSON.stringify({ id, ts: start + seq * 8_000, ...event })) }
    store.db.exec('BEGIN IMMEDIATE')
    for (let t = 0; t < turns; t += 1) {
      const turnId = 'rich_' + t
      put(prefix + '_u_' + t, { type: 'user_message', text: 'Question ' + t + ' about the plan, long enough to be a normal message.', mentions: [], dispatchState: 'completed',
        ...(t % 6 === 0 ? { images: [{ name: 'shot-' + t + '.png', dataUrl: pngDataUrls[t % 8]!, width: t % 2 === 0 ? 640 : 480, height: t % 2 === 0 ? 380 : 600 }] } : {}) })
      for (let s = 0; s < 4; s += 1) put(prefix + '_t_' + t + '_' + s, { type: 'tool_use', agentId, turnId, toolCallId: 'rich_call_' + t + '_' + s, tool: 'Read', detail: 'src/lib/module_' + (s + 1) + '.ts', status: 'done' })
      const parts = ['## Result ' + t, prose.repeat(3), ...(t % 2 === 0 ? [code(t)] : []), '- first point\\n- second point\\n- third point with \`code\`', ...(t % 3 === 0 ? [table(t)] : []), prose.repeat(2)]
      put(prefix + '_a_' + t, { type: 'agent_message', agentId, turnId, messageId: 'rich_msg_' + t, text: t === turns - 1 ? 'FINAL_MARKER_' + marker + ': ready.' : parts.join('\\n\\n'), usage: { inputTokens: 1200, outputTokens: 900 } })
      if (t % 5 === 0) put(prefix + '_f_' + t, { type: 'file_delivery', agentId, turnId, file: { id: 'rich_file_' + t, name: 'report-' + t + '.pdf', mimeType: 'application/pdf', size: 24_000 + t, caption: 'Report ' + t, path: deliveredHtmlPath } })
      put(prefix + '_r_' + t, { type: 'turn_result', agentId, turnId, ok: true, durationMs: 900, usage: { inputTokens: 1200, outputTokens: 900 } })
    }
    metaStmt.run(chatId, JSON.stringify({ eventCount: already + seq, preview: 'FINAL_MARKER_' + marker + ': ready.', fromUser: false, lastActivityAt: start + seq * 8_000, participants: {} }))
    store.db.exec('COMMIT')
  }
  const rich = await store.createChat({ kind: 'project', projectId: quickProject.id, title: 'Rich Session', mode: 'single' })
  await fillRich(rich.id, 'single', 'RICH_SESSION')
  richSession = { id: rich.id, name: 'Rich Session', marker: 'FINAL_MARKER_RICH_SESSION' }
  // The house has three agents; the small DM goes on as the long one.
  await fillRich(smallDm.id, marlow.id, 'RICH_DM')
  // A project thread whose newest row is a proposal that waits: the pill above the composer
  // leaves as its card scrolls into view.
  await fillRich(studioThread.id, marlow.id, 'RICH_THREAD')
  const waiting = await store.reserveWorkHandoff({
    sourceChatId: studioThread.id, sourceTurnId: 'rich_299', projectId: studio.id, projectName: 'Studio',
    title: 'Waiting proposal', task: 'Deliver the next change and show it with a screenshot.',
    leadAgentId: 'single', leadAgentName: 'Claude', supportingAgentIds: [], supportingAgentNames: [],
  })
  const waitingChat = await store.createChat({ kind: 'project', projectId: studio.id, title: 'Waiting proposal', mode: 'single' })
  await store.finalizeWorkHandoff(waiting.handoff.id, waitingChat.id, { id: 'bench_waiting_1', type: 'system_note', kind: 'info', text: 'Proposed Waiting proposal', workHandoffId: waiting.handoff.id })
  richDm = { id: smallDm.id, name: marlow.name, marker: 'FINAL_MARKER_RICH_DM' }
}

const totalRow = store.db.prepare('SELECT count(*) AS cnt, sum(length(payload)) AS bytes FROM events').get() as { cnt: number; bytes: number }
console.log(JSON.stringify({
  smallDm: { id: smallDm.id, name: marlow.name, marker: 'FINAL_MARKER_SMALL_DM' },
  picDm: { id: picDm.id, name: sage.name, marker: 'FINAL_MARKER_PIC_DM' },
  atlasThread: { id: atlasThread.id, name: 'Atlas', marker: 'FINAL_MARKER_LONG_THREAD_ATLAS' },
  studioThread: { id: studioThread.id, name: 'Studio', marker: 'FINAL_MARKER_LONG_THREAD_STUDIO' },
  resultSession: { id: resultSession.id, title: 'Export Result Session', marker: 'FINAL_MARKER_RESULT_SESSION' },
  heavyDm: { id: heavyDm.id, name: smith.name, marker: 'FINAL_MARKER_HEAVY_DM' },
  switchChats,
  bgChats: [bg1.id, bg2.id],
  richSession,
  richDm,
  stats: { events: totalRow.cnt, jsonMb: Number((totalRow.bytes / 1048576).toFixed(2)) },
}))
store.close()
`
  const seederPath = join(runDir, 'seed-open.mts')
  writeFileSync(seederPath, seeder)
  const tsxBin = existsSync(join(REPO, 'apps/server/node_modules/.bin/tsx'))
    ? join(REPO, 'apps/server/node_modules/.bin/tsx')
    : join(REPO, 'node_modules/.bin/tsx')
  const out = execFileSync(tsxBin, [seederPath, dbPath, repoDir, deliveredHtmlPath, mediaDir, String(SETTLED), PARTS.has('motion') ? 'motion' : ''], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  // The other events only make the file larger; bench-perf --search has them.
  if (PARTS.has('search')) rmSync(join(vaultDir, 'Archive'), { recursive: true, force: true })
  if (PARTS.has('search')) execFileSync(tsxBin, [join(REPO, 'apps/server/scripts/seed-bench-search.ts'), dbPath, vaultDir, '--events', '0'], { cwd: REPO, stdio: 'inherit' })
  return { ...JSON.parse(out.trim().split('\n').at(-1)), dbPath, vaultDir, repoDir }
}

async function startServer(runDir, fixture) {
  if (portListening(PORT)) throw new Error(`port ${PORT} already in use`)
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
    MANOR_SQLITE_PATH: fixture.dbPath,
    MANOR_VAULT_DIR: fixture.vaultDir,
    MANOR_DRIVER: 'mock',
    MANOR_AUTH: 'off',
    MANOR_EFFECT_MODE: 'full-access',
    MANOR_DATA_DIR: join(runDir, 'data'),
    MANOR_HOST: '127.0.0.1',
    MANOR_PORT: String(PORT),
    MANOR_WEB_DIST: WEB_DIST,
  }
  const child = spawnGroup(ELECTRON, ['--optimize-for-size', `--inspect=${SERVER_INSPECT}`, join(SERVER_BUNDLE, 'dist/main.mjs')], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4000) })
  const start = Date.now()
  while (Date.now() - start < 45_000) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${stderr}`)
    try { if ((await fetch(`${ORIGIN}/health`)).ok) return child } catch {}
    await sleep(25)
  }
  throw new Error(`server never answered on ${PORT}:\n${stderr}`)
}

function startDesktop(runDir) {
  return spawnGroup(
    ELECTRON,
    [
      join(REPO, 'apps/desktop'),
      `--user-data-dir=${join(runDir, 'desktop')}`,
      `--remote-debugging-port=${CDP_PORT}`,
      `--inspect=${MAIN_INSPECT}`,
      // A window covered by another one stops drawing, and with it every measured frame.
      '--disable-backgrounding-occluded-windows',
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

async function configureWindow(pageCdp, mainRpc) {
  await pageCdp.send('Performance.enable', { timeDomain: 'timeTicks' })
  await pageCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await evalNode(mainRpc, `(() => {
    const { BrowserWindow } = require('electron')
    const w = BrowserWindow.getAllWindows()[0]
    w.setBounds({ x: 40, y: 40, width: 1280, height: 820 })
    w.showInactive()
  })()`)
}

/** Check macOS memory free percentage before applying safe memory pressure. */
function memoryFreePercent() {
  try {
    const out = execFileSync('memory_pressure', [], { encoding: 'utf8', timeout: 5000 })
    const m = /System-wide memory free percentage:\s*(\d+)%/i.exec(out)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

/** Start the selected load profile; returns a cleanup handle + metadata. */
async function startLoadProfile(kind, fixture) {
  if (kind === 'quiet') return { kind, loadStart: loadavg(), stop: async () => {} }
  const loadChildren = []
  let bgWs = null
  let streamTimer = null
  let dirTimer = null
  let skipped = null

  const spawnCpuWorkers = (count) => {
    const script = 'let x = 1.0001; while (true) { for (let i = 0; i < 500000; i++) x = Math.sqrt(x * x + 1.234567); }'
    for (let i = 0; i < count; i += 1) {
      loadChildren.push(spawnGroup(process.execPath, ['-e', script], { stdio: 'ignore' }))
    }
  }

  // Concurrent streaming turns + periodic directory updates over WebSocket
  const startBgStreaming = async () => {
    bgWs = new WebSocket(`${ORIGIN.replace('http', 'ws')}/ws`)
    await new Promise((done, reject) => {
      bgWs.addEventListener('open', done, { once: true })
      bgWs.addEventListener('error', reject, { once: true })
    })
    const kick = () => {
      if (!bgWs || bgWs.readyState !== WebSocket.OPEN) return
      for (const id of fixture.bgChats) {
        bgWs.send(JSON.stringify({ type: 'send_message', chatId: id, text: 'slow turn, please' }))
      }
    }
    kick()
    streamTimer = setInterval(kick, 6000)
    let tick = 0
    dirTimer = setInterval(() => {
      if (!bgWs || bgWs.readyState !== WebSocket.OPEN) return
      tick += 1
      bgWs.send(JSON.stringify({ type: 'rename_chat', chatId: fixture.bgChats[0], title: `Bg Stream 1 (${tick})` }))
    }, 1500)
  }

  if (kind === 'cpu16') {
    spawnCpuWorkers(16)
    await startBgStreaming()
    await sleep(600)
  } else if (kind === 'cpu32') {
    spawnCpuWorkers(32)
    await startBgStreaming()
    await sleep(800)
  } else if (kind === 'real-jobs') {
    const runLoop = (cmd, argv) => {
      let alive = true
      const loop = () => {
        if (!alive) return
        const c = spawnGroup(cmd, argv, { cwd: REPO, stdio: 'ignore' })
        loadChildren.push(c)
        c.once('exit', () => { if (alive) setTimeout(loop, 200) })
      }
      loop()
      return () => { alive = false }
    }
    const stopA = runLoop('pnpm', ['--filter', '@manor/web', 'typecheck'])
    const stopB = runLoop('pnpm', ['--filter', '@manor/contracts', 'test'])
    await startBgStreaming()
    await sleep(1000)
    return {
      kind,
      loadStart: loadavg(),
      stop: async () => {
        stopA(); stopB()
        clearInterval(streamTimer); clearInterval(dirTimer)
        try { bgWs?.close() } catch {}
        for (const c of loadChildren) await stopGroup(c)
      },
    }
  } else if (kind === 'mem-pressure') {
    const freePct = memoryFreePercent()
    if (freePct === null || freePct < 45) {
      skipped = `Skipped safe memory pressure (free memory ${freePct ?? 'unknown'}% < 45%)`
      log(skipped)
    } else {
      // Safe bounded 1.2 GB touched buffer + 16 CPU workers + streaming
      const memScript = `
        const bufs = [];
        for (let i = 0; i < 12; i++) {
          const b = Buffer.alloc(100 * 1024 * 1024);
          for (let j = 0; j < b.length; j += 4096) b[j] = (i + j) & 255;
          bufs.push(b);
        }
        setInterval(() => { for (const b of bufs) b[0] = (b[0] + 1) & 255; }, 500);
      `
      loadChildren.push(spawnGroup(process.execPath, ['-e', memScript], { stdio: 'ignore' }))
      spawnCpuWorkers(16)
      await startBgStreaming()
      await sleep(800)
    }
  }

  return {
    kind,
    skipped,
    loadStart: loadavg(),
    stop: async () => {
      clearInterval(streamTimer); clearInterval(dirTimer)
      try { bgWs?.close() } catch {}
      for (const c of loadChildren) await stopGroup(c)
    },
  }
}

/**
 * Installs a measurement harness inside the page for one user click/press, measuring:
 * - feedbackMs: press -> painted frame where pressed row is selected and header shows expectedHeader
 * - firstPaintMs: press -> painted frame where expectedText is visible and no loading text appears
 * - completeMs: press -> painted frame where content + images are ready AND stays still afterwards
 * - cls: layout shift score after firstPaintMs
 * - maxShiftPx: max vertical position/height delta of visible elements after firstPaintMs
 * - scrollDriftPx: bottom scroll gap for transcripts
 * - lateParts: descriptions of late mutations/shifts
 */
async function measureOpen(pageCdp, {
  findTargetJs,
  expectedHeader,
  expectedText,
  expectImages = 0,
  isTranscript = true,
  settleWindowMs = 600,
  timeoutMs = 15_000,
  hoverMs = 0,
  capturePath = null,
}) {
  let frames = []
  let offScreencast = null
  if (capturePath) {
    mkdirSync(capturePath, { recursive: true })
    let idx = 0
    offScreencast = pageCdp.on('Page.screencastFrame', (params) => {
      idx += 1
      frames.push({ idx, at: Date.now(), data: params.data })
      pageCdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
    })
    await pageCdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
    await sleep(60)
  }

  const result = await evalPage(pageCdp, `
    const findTarget = () => { ${findTargetJs} };
    const target = findTarget();
    if (!target) throw new Error('Target element not found for ' + ${JSON.stringify(expectedHeader || expectedText)});

    const expectedHeader = ${JSON.stringify(expectedHeader ?? '')};
    const expectedText = ${JSON.stringify(expectedText)};
    const expectImages = ${JSON.stringify(expectImages)};
    const isTranscript = ${JSON.stringify(isTranscript)};
    const settleWindowMs = ${JSON.stringify(settleWindowMs)};
    const timeoutMs = ${JSON.stringify(timeoutMs)};

    let clsAll = 0;
    let clsPostFirst = 0;
    let firstPaintMs = null;
    let feedbackMs = null;
    let lastChangeMs = null;
    let maxShiftPx = 0;
    const lateParts = [];

    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        clsAll += entry.value || 0;
        if (firstPaintMs !== null) clsPostFirst += entry.value || 0;
      }
    });
    try { po.observe({ type: 'layout-shift', buffered: false }); } catch {}

    const stageRoot = () => document.querySelector('[role="dialog"][aria-modal="true"]') || document.querySelector('.stage-canvas') || document.querySelector('main');

    const elemIds = new WeakMap();
    let nextElemId = 1;
    const keyOf = (el) => {
      const explicit = el.getAttribute('data-transcript-row') || el.getAttribute('data-work-card');
      if (explicit) return explicit;
      let id = elemIds.get(el);
      if (!id) {
        id = el.tagName + '@' + (nextElemId++);
        elemIds.set(el, id);
      }
      return id;
    };

    const snapshotGeometry = () => {
      const root = stageRoot();
      const map = new Map();
      if (!root) return map;
      const els = root.querySelectorAll('[data-transcript-row], [data-work-card], img, iframe, article, section, h1, h2');
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        map.set(keyOf(el), { top: r.top, height: r.height, width: r.width });
      }
      return map;
    };

    // A loading note that has not faded in yet is text nobody sees.
    const noteUnseen = (root) => {
      const notes = [...root.querySelectorAll('.late-note')];
      return notes.length > 0 && notes.every((note) => getComputedStyle(note).opacity === '0');
    };
    const hasLoadingText = () => {
      const root = stageRoot();
      if (!root) return true;
      const txt = (root.innerText || '');
      return /\\b(Loading|Opening|Connecting|Reading)\\b[^\\n]{0,40}…/.test(txt) && !noteUnseen(root);
    };

    const imagesReady = () => {
      if (expectImages <= 0) return true;
      const root = stageRoot();
      if (!root) return false;
      const imgs = [...root.querySelectorAll('img')].filter((img) => {
        const r = img.getBoundingClientRect();
        return r.bottom > 0 && r.top < window.innerHeight && r.width > 24;
      });
      if (imgs.length < expectImages) return false;
      return imgs.every((img) => img.complete && img.naturalWidth > 0);
    };

    const contentReady = () => {
      const root = stageRoot();
      if (!root) return false;
      const scope = expectedText.startsWith('SELECTOR:')
        ? (root.matches(expectedText.slice(9)) || root.querySelector(expectedText.slice(9)) !== null)
        : (root.innerText || '').includes(expectedText);
      return scope && !hasLoadingText();
    };

    const feedbackReady = () => {
      const root = stageRoot();
      if (!root) return false;
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      const banner = dialog ? dialog.querySelector('h1, h2, header') : (root.querySelector('header, [role="banner"], h1, h2') || document.querySelector('header, [role="banner"]'));
      const headerOk = !expectedHeader
        || (banner !== null && (banner.textContent || '').includes(expectedHeader))
        || (root.innerText || '').includes(expectedHeader);
      const selected = target.getAttribute('aria-current') === 'page'
        || target.getAttribute('aria-pressed') === 'true'
        || target.getAttribute('aria-selected') === 'true'
        || target.dataset?.selected === 'true'
        || target.className?.includes('bg-surface')
        || headerOk;
      return headerOk && selected;
    };

    let baseGeom = null;
    // React reads pointerenter from a bubbling pointerover, so this is the hover a door sees.
    if (${JSON.stringify(hoverMs)} > 0) {
      target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      await new Promise((r) => setTimeout(r, ${JSON.stringify(hoverMs)}));
    }
    let loadingMs = 0;
    let previousFrame = null;
    const t0 = performance.now();

    // Dispatch realistic press sequence: pointerdown -> pointerup -> click in one immediate gesture
    const rect = target.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const ptrOpts = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1, clientX: cx, clientY: cy };
    target.dispatchEvent(new PointerEvent('pointerdown', ptrOpts));
    target.dispatchEvent(new MouseEvent('mousedown', ptrOpts));
    target.dispatchEvent(new PointerEvent('pointerup', { ...ptrOpts, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...ptrOpts, buttons: 0 }));
    target.click();

    let mutObs = null;
    const observeMutations = () => {
      if (mutObs) return;
      mutObs = new MutationObserver((muts) => {
        if (firstPaintMs === null) return;
        const now = performance.now() - t0;
        let significant = false;
        for (const m of muts) {
          if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
            const added = [...m.addedNodes].filter((n) => {
              if (n.nodeType !== 1 || n.matches?.('[data-streaming-cursor]')) return false;
              const r = n.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
            });
            if (added.length > 0) {
              significant = true;
              if (lateParts.length < 8) lateParts.push({ atMs: Math.round(now), kind: 'dom-add', tag: added[0].tagName, cls: String(added[0].className || '').slice(0, 40) });
            }
          }
        }
        if (significant) lastChangeMs = now;
      });
      mutObs.observe(stageRoot(), { childList: true, subtree: true });
    };

    const done = await new Promise((resolve) => {
      const check = () => {
        const now = performance.now() - t0;
        if (previousFrame !== null && hasLoadingText()) loadingMs += now - previousFrame;
        previousFrame = now;
        if (feedbackMs === null && feedbackReady()) {
          feedbackMs = now;
        }
        if (firstPaintMs === null && contentReady()) {
          firstPaintMs = now;
          lastChangeMs = now;
          baseGeom = snapshotGeometry();
          observeMutations();
        } else if (firstPaintMs !== null) {
          const cur = snapshotGeometry();
          for (const [k, g] of cur.entries()) {
            const prev = baseGeom.get(k);
            if (prev) {
              const dy = Math.abs(g.top - prev.top);
              const dh = Math.abs(g.height - prev.height);
              const delta = Math.max(dy, dh);
              if (delta > 1.5) {
                if (delta > maxShiftPx) maxShiftPx = delta;
                if (lateParts.length < 8) lateParts.push({ atMs: Math.round(now), kind: 'shift', key: k.slice(0, 40), dy: Math.round(dy), dh: Math.round(dh) });
                lastChangeMs = now;
                baseGeom.set(k, g);
              }
            } else {
              baseGeom.set(k, g);
            }
          }
          const imgsOk = imagesReady();
          if (!imgsOk) lastChangeMs = now;
          if (imgsOk && now - lastChangeMs >= settleWindowMs) {
            resolve({ timedOut: false });
            return;
          }
        }
        if (now >= timeoutMs) {
          resolve({ timedOut: true });
          return;
        }
        requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    });

    if (mutObs) mutObs.disconnect();
    po.disconnect();

    let scrollDriftPx = null;
    if (isTranscript) {
      const scrollers = [...document.querySelectorAll('main [class*="overflow-y-auto"], main [data-transcript-scroller]')];
      const scroller = scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
      if (scroller) {
        scrollDriftPx = Math.max(0, Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight));
      }
    }

    return {
      timedOut: done.timedOut,
      feedbackMs: feedbackMs === null ? null : Number(feedbackMs.toFixed(1)),
      firstPaintMs: firstPaintMs === null ? null : Number(firstPaintMs.toFixed(1)),
      completeMs: lastChangeMs === null ? null : Number(lastChangeMs.toFixed(1)),
      loadingMs: Number(loadingMs.toFixed(1)),
      cls: Number(clsPostFirst.toFixed(4)),
      clsAll: Number(clsAll.toFixed(4)),
      maxShiftPx: Number(maxShiftPx.toFixed(1)),
      scrollDriftPx,
      lateParts,
    };
  `)

  if (capturePath) {
    await sleep(100)
    await pageCdp.send('Page.stopScreencast').catch(() => {})
    offScreencast?.()
    const baseAt = frames[0]?.at ?? Date.now()
    const meta = []
    for (const f of frames.slice(0, 30)) {
      const name = `frame-${String(f.idx).padStart(2, '0')}-${f.at - baseAt}ms.png`
      writeFileSync(join(capturePath, name), Buffer.from(f.data, 'base64'))
      meta.push({ name, ms: f.at - baseAt })
    }
    writeFileSync(join(capturePath, 'frames.json'), JSON.stringify({ result, frames: meta }, null, 2))
  }

  return result
}

async function openDestination(pageCdp, label) {
  await evalPage(pageCdp, `
    const nav = document.querySelector('nav[aria-label="Destinations"]');
    const btn = [...nav.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent || '').trim().toLowerCase().startsWith(${JSON.stringify(label.toLowerCase())}));
    if (!btn) throw new Error('Rail door not found: ' + ${JSON.stringify(label)});
    btn.click();
  `)
}

async function measureFastSwitch10(pageCdp, switchChats) {
  await openDestination(pageCdp, 'Sessions')
  await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Sessions navigation"]')`, 10_000, 'Sessions nav')
  const titles = switchChats.map((c) => c.title)
  const markers = switchChats.map((c) => c.marker)
  return evalPage(pageCdp, `
    const titles = ${JSON.stringify(titles)};
    const markers = ${JSON.stringify(markers)};
    const finalMarker = markers[markers.length - 1];
    const earlierMarkers = markers.slice(0, -1);

    const findBtn = (title) => {
      const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
      return [...nav.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').includes(title) || (b.textContent || '').includes(title));
    };

    const tStart = performance.now();
    for (let i = 0; i < titles.length; i += 1) {
      const btn = findBtn(titles[i]);
      if (!btn) throw new Error('Switch chat button not found: ' + titles[i]);
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
      btn.click();
      if (i < titles.length - 1) await new Promise((r) => setTimeout(r, 35));
    }
    const tLastClick = performance.now();
    let finalAt = null;
    let wrongAfterFinal = 0;
    let wrongAfterLastClick = 0;

    await new Promise((resolve) => {
      const tick = () => {
        const txt = document.body.innerText || '';
        const now = performance.now();
        const hasFinal = txt.includes(finalMarker);
        const hasEarlier = earlierMarkers.some((m) => txt.includes(m));
        if (hasFinal && finalAt === null) finalAt = now - tLastClick;
        if (finalAt !== null && hasEarlier) wrongAfterFinal += 1;
        if (finalAt === null && hasEarlier) wrongAfterLastClick += 1;
        if ((finalAt !== null && now - tLastClick - finalAt >= 500) || now - tLastClick > 12000) {
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const finalText = document.body.innerText || '';
    return {
      finalCorrect: finalText.includes(finalMarker),
      msFromLastClick: finalAt === null ? null : Number(finalAt.toFixed(1)),
      totalMs: Number((performance.now() - tStart).toFixed(1)),
      wrongAfterLastClick,
      wrongAfterFinal,
    };
  `)
}

/**
 * Watches one gesture in the page: every frame, long task, key press and the place of the
 * rows on screen. `stop` returns what it saw.
 */
const MOTION_PROBE = `(() => {
  const scroller = document.querySelector('.stage-canvas [data-transcript-row]').closest('.overflow-y-auto');
  const probe = { frames: [], tasks: [], delays: [], paints: [], reverse: 0, jumps: [], stuckMs: 0, live: true };
  const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) probe.tasks.push(entry.duration); });
  observer.observe({ type: 'longtask' });
  const onKey = (event) => {
    if (event.key.length !== 1) return;
    probe.delays.push(performance.now() - event.timeStamp);
    requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => probe.paints.push(performance.now() - event.timeStamp); channel.port2.postMessage(0); });
  };
  addEventListener('keydown', onKey, true);
  const rowsAt = scroller.querySelectorAll('[data-transcript-row]').length;
  let last = performance.now(), held = null, heldTop = 0, direction = 0, turnedAt = 0;
  window.__motionDirection = (next) => { direction = next; held = null; turnedAt = performance.now(); };
  const tick = (now) => {
    if (!probe.live) return;
    probe.frames.push(now - last);
    // Only while scrolling: reading a place forces a layout, which the other cases must not pay for.
    if (direction !== 0) {
      const box = held?.isConnected ? held.getBoundingClientRect() : null;
      // While the reader scrolls up every row moves down, or stands. The other way is a jump.
      if (box && (box.top - heldTop) * direction < 0) { probe.reverse = Math.max(probe.reverse, Math.abs(box.top - heldTop)); probe.jumps.push([direction, Math.round(box.top - heldTop), Math.round(now - turnedAt)]); }
      if (direction > 0 && scroller.scrollTop < 1) probe.stuckMs += now - last;
      if (box && box.bottom > 100 && box.top < innerHeight - 200) heldTop = box.top;
      else {
        held = document.elementFromPoint(700, 400)?.closest('[data-transcript-row]') ?? null;
        if (held) heldTop = held.getBoundingClientRect().top;
      }
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame((now) => { last = now; requestAnimationFrame(tick); });
  window.__motionStop = () => {
    probe.live = false;
    observer.takeRecords().forEach((entry) => probe.tasks.push(entry.duration));
    observer.disconnect();
    removeEventListener('keydown', onKey, true);
    return { ...probe, rows: scroller.querySelectorAll('[data-transcript-row]').length - rowsAt, nodes: scroller.querySelectorAll('*').length, scrollTop: scroller.scrollTop };
  };
})()`

const quantile = (values, q) => values.length === 0 ? null : [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]
const round1 = (value) => value === null ? null : Number(value.toFixed(1))

async function measureMotion(pageCdp, name, gesture) {
  await pageCdp.send('Runtime.evaluate', { expression: MOTION_PROBE })
  const trace = []
  const untrace = pageCdp.on('Tracing.dataCollected', ({ value }) => trace.push(...value))
  if (args.trace) await pageCdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute', 'disabled-by-default-v8.cpu_profiler'], excludedCategories: ['*'] } })
  const before = await pageCdp.send('Performance.getMetrics')
  await gesture()
  const after = await pageCdp.send('Performance.getMetrics')
  const seen = await evalPage(pageCdp, 'return window.__motionStop()')
  if (args.trace) {
    const complete = new Promise((done) => { const off = pageCdp.on('Tracing.tracingComplete', () => { off(); done() }) })
    await pageCdp.send('Tracing.end')
    await complete
    writeFileSync(`${args.trace}-${name}.json`, JSON.stringify({ traceEvents: trace }))
  }
  untrace()
  const cost = (key) => (after.metrics.find((m) => m.name === key).value - before.metrics.find((m) => m.name === key).value) * 1000
  const seconds = seen.frames.reduce((sum, ms) => sum + ms, 0) / 1000
  return {
    seconds: round1(seconds),
    fps: round1(seen.frames.length / seconds),
    late33: seen.frames.filter((ms) => ms > 33.4).length,
    late50: seen.frames.filter((ms) => ms > 50).length,
    worstFrameMs: round1(Math.max(...seen.frames)),
    longTasks: seen.tasks.length,
    longestTaskMs: round1(Math.max(0, ...seen.tasks)),
    scriptMsPerS: round1(cost('ScriptDuration') / seconds),
    styleMsPerS: round1(cost('RecalcStyleDuration') / seconds),
    layoutMsPerS: round1(cost('LayoutDuration') / seconds),
    keys: seen.delays.length,
    keyDelayP95: round1(quantile(seen.delays, 0.95)),
    keyPaintMedian: round1(quantile(seen.paints, 0.5)),
    keyPaintP95: round1(quantile(seen.paints, 0.95)),
    keyPaintMax: round1(quantile(seen.paints, 1)),
    reversePx: round1(seen.reverse),
    jumps: seen.jumps.slice(0, 12),
    stuckMs: round1(seen.stuckMs),
    rowsAdded: seen.rows,
    nodes: seen.nodes,
  }
}

/** Real wheel input over the thread, one event per 16 ms. `speed` in px per second, up is positive. */
async function wheel(pageCdp, speed, ms) {
  await evalPage(pageCdp, `window.__motionDirection?.(${Math.sign(speed)})`)
  const start = performance.now()
  for (let step = 1; performance.now() - start < ms; step += 1) {
    void pageCdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 400, deltaX: 0, deltaY: -speed * 0.016 }).catch(() => {})
    await sleep(Math.max(0, start + step * 16 - performance.now()))
  }
  // The pill above the composer leaves 200 ms after its card came into view.
  await sleep(400)
  await evalPage(pageCdp, 'window.__motionDirection?.(0)')
}

async function typeText(pageCdp, ms) {
  const text = 'typing a normal question while the agent writes its answer '
  const start = performance.now()
  for (let index = 0; performance.now() - start < ms; index += 1) {
    const key = text[index % text.length]
    void pageCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key }).catch(() => {})
    void pageCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key }).catch(() => {})
    await sleep(110)
  }
}

/** The three cases in one chat, which is on screen and at its newest message. */
async function motionCases(pageCdp, chat, prefix) {
  const out = {}
  const socket = new WebSocket(`${ORIGIN.replace('http', 'ws')}/ws`)
  await new Promise((done, reject) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let running = false
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.type === 'turn_state' && message.chatId === chat.id) running = message.state === 'running'
  })
  const toEnd = async () => {
    await evalPage(pageCdp, `const s = document.querySelector('.stage-canvas [data-transcript-row]').closest('.overflow-y-auto'); s.scrollTop = s.scrollHeight`)
    await sleep(800)
  }
  try {
    out[`${prefix}ScrollUp`] = await measureMotion(pageCdp, `${prefix}ScrollUp`, () => wheel(pageCdp, 7000, 6000))
    await toEnd()
    socket.send(JSON.stringify({ type: 'send_message', chatId: chat.id, text: 'mock heavy' }))
    await sleep(4000)
    out[`${prefix}StreamOnly`] = await measureMotion(pageCdp, `${prefix}StreamOnly`, () => sleep(4000))
    out[`${prefix}StreamType`] = await measureMotion(pageCdp, `${prefix}StreamType`, async () => {
      await evalPage(pageCdp, `document.querySelector('.stage-canvas [contenteditable="true"], .stage-canvas textarea').focus()`)
      await typeText(pageCdp, 7000)
    })
    out[`${prefix}StreamScroll`] = await measureMotion(pageCdp, `${prefix}StreamScroll`, async () => {
      for (const speed of [4000, -4000, 4000, -4000]) await wheel(pageCdp, speed, 1500)
    })
    out[`${prefix}StreamScroll`].streamedThroughout = running
  } finally {
    socket.close()
  }
  return out
}

function statsOf(values) {
  const nums = values.filter((v) => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b)
  if (nums.length === 0) return { median: null, p95: null, n: 0 }
  const med = nums[Math.floor(nums.length / 2)]
  const p95 = nums[Math.min(nums.length - 1, Math.ceil(nums.length * 0.95) - 1)]
  return { median: Number(med.toFixed(1)), p95: Number(p95.toFixed(1)), n: nums.length }
}

const isManorPage = (item) => item.type === 'page' && String(item.url).startsWith(`${ORIGIN}/`)

/** Reads the start probe once the page has been still for a while. `launchedAt` is wall clock. */
async function readStart(launchedAt) {
  const pageCdp = await connectInspector(CDP_PORT, isManorPage)
  try {
    await waitForPage(pageCdp, 'window.__manorStart?.done', 25_000, 'the start probe')
    const probe = await evalPage(pageCdp, `
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]
      const nav = performance.getEntriesByType('navigation')[0]
      return { ...window.__manorStart, windowMs: fcp ? fcp.startTime : null, htmlMs: nav.responseEnd }
    `)
    const lead = probe.origin - launchedAt
    const at = (ms) => (ms === null ? null : Number((lead + ms).toFixed(1)))
    return {
      navigateMs: at(0), windowMs: at(probe.windowMs), railMs: at(probe.railMs), chatMs: at(probe.chatMs), stillMs: at(probe.stillMs),
      loadingMs: Number(probe.loadingMs.toFixed(1)), cls: Number(probe.cls.toFixed(4)), late: probe.late,
    }
  } finally {
    pageCdp.close()
  }
}

/** Quits as the user does, so Chromium writes its code cache and storage. */
async function quitDesktop(desktop, mainRpc) {
  await evalNode(mainRpc, `(() => { const { app } = require('electron'); setTimeout(() => app.quit(), 50) })()`).catch(() => {})
  mainRpc.close()
  const start = Date.now()
  while (desktop.exitCode === null && desktop.signalCode === null && Date.now() - start < 8_000) await sleep(50)
  await stopGroup(desktop)
}

/**
 * The start of the app against a server that already runs, as on a Mac whose server is a
 * LaunchAgent. `first` has an empty profile. Chromium compiles the bundle on the first two
 * loads and reads its code cache from the third, so `second` is also what a start right
 * after an update costs and `later` is every other day.
 */
async function measureStarts(runDir) {
  const starts = { later: [], reopened: [] }
  for (const name of ['first', 'second', 'later', 'later', 'later']) {
    const launchedAt = Date.now()
    const desktop = startDesktop(runDir)
    const mainRpc = await connectInspector(MAIN_INSPECT)
    const start = await readStart(launchedAt)
    if (name === 'later') starts.later.push(start)
    else starts[name] = start
    if (starts.later.length === 3) {
      for (let i = 0; i < 3; i += 1) {
        await evalNode(mainRpc, `new Promise((done) => { const w = require('electron').BrowserWindow.getAllWindows()[0]; w.once('closed', done); w.close() })`)
        await sleep(600)
        const openedAt = Date.now()
        await evalNode(mainRpc, `(() => { require('electron').app.emit('activate') })()`)
        starts.reopened.push(await readStart(openedAt))
      }
    }
    await sleep(300)
    await quitDesktop(desktop, mainRpc)
    await sleep(500)
  }
  return starts
}

/** The mock mailbox holds a handful of mails; a real Inbox fills the 200 the list shows. */
const FULL_MAILBOX = `(() => {
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args);
      super.addEventListener('message', (event) => {
        if (typeof event.data !== 'string' || !event.data.includes('"cards"')) return;
        const message = JSON.parse(event.data);
        const cards = message.cards ?? message.mail?.cards;
        if (!Array.isArray(cards) || cards.length === 0 || cards[0].threadId === undefined) return;
        while (cards.length < 200) cards.push({ ...cards[cards.length % 5], threadId: 'bench-' + cards.length });
        Object.defineProperty(event, 'data', { value: JSON.stringify(message) });
      });
    }
  };
})()`

/**
 * Types `query` key by key into the focused field, 60 ms apart, and measures from the last
 * key to the frame in which `done` holds, and the longest main thread block on the way.
 */
async function measureSearch(pageCdp, query, done) {
  await evalPage(pageCdp, `
    const probe = window.__search = { keyAt: 0, block: 0, on: true };
    let last = performance.now();
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { const now = performance.now(); probe.block = Math.max(probe.block, now - last); last = now; if (probe.on) channel.port2.postMessage(0); };
    channel.port2.postMessage(0);
    document.addEventListener('keydown', () => { probe.keyAt = performance.now(); probe.doneAt = undefined; }, { capture: true });
    const look = () => {
      if (probe.keyAt > 0 && probe.doneAt === undefined && document.activeElement?.value === ${JSON.stringify(query)} && (${done})) {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { probe.doneAt ??= performance.now(); };
        channel.port2.postMessage(0);
      }
      if (probe.on) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  `)
  for (const key of query) {
    await pageCdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key })
    await pageCdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key })
    await sleep(60)
  }
  await waitForPage(pageCdp, 'window.__search.doneAt !== undefined', 10_000, `results for ${query}`)
  await sleep(100)
  return evalPage(pageCdp, `const probe = window.__search; probe.on = false; return { ms: probe.doneAt - probe.keyAt, blockMs: probe.block }`)
}

async function searchCases(pageCdp, fixture, findSessionBtn, captureDir) {
  const cases = {}
  const capture = async (name) => {
    if (captureDir === null) return
    mkdirSync(captureDir, { recursive: true })
    const { data } = await pageCdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(captureDir, `${name}.png`), Buffer.from(data, 'base64'))
  }
  const chord = (key) => pageCdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers: 4 })
  const escape = async () => {
    await pageCdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(300)
  }
  const clear = (selector) => evalPage(pageCdp, `document.querySelector(${JSON.stringify(selector)}).select()`)
  await openDestination(pageCdp, 'Sessions')
  await waitForPage(pageCdp, `(() => { ${findSessionBtn(fixture.atlasThread.name)} })()`, 10_000, 'Atlas in the list')
  await evalPage(pageCdp, `(() => { ${findSessionBtn(fixture.atlasThread.name)} })().click()`)
  await waitForPage(pageCdp, `document.querySelector('.stage-canvas')?.innerText.includes(${JSON.stringify(fixture.atlasThread.marker)})`, 10_000, 'Atlas')
  await sleep(2500)

  const list = `document.querySelector('[role="listbox"][aria-label="Search results"]')`
  for (const [name, query] of [['palette_first', 'session'], ['palette_letter', 's'], ['palette_word', 'session'], ['palette_phrase', 'session project']]) {
    await chord('k')
    await waitForPage(pageCdp, list, 5_000, 'the palette')
    cases[name] = await measureSearch(pageCdp, query, `${list}.getAttribute('aria-busy') === 'false' && ${list}.querySelector('mark')`)
    await capture(name)
    await escape()
  }
  await chord('f')
  await waitForPage(pageCdp, `document.querySelector('[aria-label="Find in thread"]')`, 5_000, 'the find bar')
  await sleep(200)
  cases.find_in_thread = await measureSearch(pageCdp, 'message', `/\\d+ of \\d+/.test(document.activeElement.closest('[role="search"]')?.textContent ?? '')`)
  await capture('find_in_thread')
  await escape()

  await openDestination(pageCdp, 'Knowledge')
  await waitForPage(pageCdp, `document.querySelector('[aria-label="Filter notes"]')`, 10_000, 'the note filter')
  await sleep(1000)
  for (const [name, query] of [['knowledge_letter', 'e'], ['knowledge_word', 'session']]) {
    await evalPage(pageCdp, `document.querySelector('[aria-label="Filter notes"]').focus()`)
    await clear('[aria-label="Filter notes"]')
    cases[name] = await measureSearch(pageCdp, query, 'true')
  }

  await openDestination(pageCdp, 'Mail')
  await waitForPage(pageCdp, `document.querySelectorAll('[aria-label="Mail threads"] li').length > 0`, 10_000, 'the mail list')
  await sleep(500)
  await evalPage(pageCdp, `document.querySelector('[aria-label="Search mail"]').focus()`)
  cases.mail_letter = await measureSearch(pageCdp, 'e', 'true')
  cases.mail_letter.rows = await evalPage(pageCdp, `return document.querySelectorAll('[aria-label="Mail threads"] li').length`)
  return cases
}

async function runSingleRound(roundIdx, fixture, runDir) {
  const roundLoad = loadavg().map((n) => Number(n.toFixed(2)))
  log(`round ${roundIdx + 1}/${RUNS} (load=${args.load}, os loadavg=${roundLoad.join(' ')})`)

  let server, desktop, serverRpc, mainRpc, pageCdp, loadHandle
  const results = { loadavgBefore: roundLoad, views: {}, screens: {}, restart: {}, fastSwitch10: null }

  try {
    const bootAt = Date.now()
    server = await startServer(runDir, fixture)
    results.serverBootMs = Date.now() - bootAt
    serverRpc = await connectInspector(SERVER_INSPECT)
    if (PARTS.has('start')) results.starts = await measureStarts(runDir)
    if (!PARTS.has('chats') && !PARTS.has('screens') && !PARTS.has('restart') && !PARTS.has('motion') && !PARTS.has('search')) return results
    desktop = startDesktop(runDir)
    mainRpc = await connectInspector(MAIN_INSPECT)
    pageCdp = await connectInspector(CDP_PORT, isManorPage)
    await configureWindow(pageCdp, mainRpc)
    if (PARTS.has('search')) {
      await pageCdp.send('Page.enable')
      await pageCdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FULL_MAILBOX })
      await pageCdp.send('Page.reload')
      await sleep(1000)
    }
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Destinations"]')`, 30_000, 'Destinations nav')
    await sleep(1200)

    loadHandle = await startLoadProfile(args.load, fixture)
    if (loadHandle.skipped) results.loadSkipped = loadHandle.skipped

    const captureBase = args['capture-dir'] && roundIdx === 0 ? args['capture-dir'] : null

    const findAgentBtn = (name) => `
      const nav = document.querySelector('nav[aria-label="Agents navigation"]');
      return [...(nav?.querySelectorAll('button') ?? [])].find(b => (b.getAttribute('aria-label') || b.textContent || '').includes(${JSON.stringify(name)}));
    `
    const findSessionBtn = (name) => `
      const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
      const match = (el) => [...(el?.querySelectorAll('button') ?? [])].find(b => (b.getAttribute('aria-label') || '').includes(${JSON.stringify(name)}) || (b.textContent || '').includes(${JSON.stringify(name)}));
      return match(nav) ?? match(document);
    `
    const findRailBtn = (name) => `
      const nav = document.querySelector('nav[aria-label="Destinations"]');
      return [...(nav?.querySelectorAll('button') ?? [])].find(b => (b.getAttribute('aria-label') || b.textContent || '').trim().toLowerCase().startsWith(${JSON.stringify(name.toLowerCase())}));
    `

    if (PARTS.has('search')) results.search = await searchCases(pageCdp, fixture, findSessionBtn, captureBase)

    if (PARTS.has('motion')) {
      const open = async (door, find, chat) => {
        await openDestination(pageCdp, door)
        await waitForPage(pageCdp, `(() => { ${find(chat.name)} })()`, 10_000, `${chat.name} in the list`)
        await evalPage(pageCdp, `(() => { ${find(chat.name)} })().click()`)
        await waitForPage(pageCdp, `document.querySelector('.stage-canvas')?.innerText.includes(${JSON.stringify(chat.marker)})`, 10_000, chat.name)
        // Long enough for the short first frame, short enough that older stretches still arrive.
        await sleep(400)
      }
      await open('Sessions', findSessionBtn, fixture.richSession)
      results.motion = await motionCases(pageCdp, fixture.richSession, 'session')
      await open('Sessions', findSessionBtn, { ...fixture.studioThread, marker: 'FINAL_MARKER_RICH_THREAD' })
      await sleep(1500)
      // A reader who went back some pages first, as the thread is then as heavy as it gets.
      await wheel(pageCdp, 7000, 2000)
      await wheel(pageCdp, -9000, 2500)
      results.motion.threadPill = await measureMotion(pageCdp, 'threadPill', async () => {
        for (let pass = 0; pass < 3; pass += 1) {
          await wheel(pageCdp, 3000, 700)
          await sleep(500)
          await wheel(pageCdp, -3000, 1100)
          await sleep(500)
        }
      })
      await open('Agents', findAgentBtn, fixture.richDm)
      Object.assign(results.motion, await motionCases(pageCdp, fixture.richDm, 'dm'))
    }

    if (PARTS.has('chats')) {
    // --- FIRST OPENS (CHATS) ---
    await openDestination(pageCdp, 'Agents')
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Agents navigation"]')`, 10_000, 'Agents nav')
    await sleep(250)

    results.views.smallDm_first = await measureOpen(pageCdp, {
      findTargetJs: findAgentBtn(fixture.smallDm.name),
      expectedHeader: fixture.smallDm.name,
      expectedText: fixture.smallDm.marker,
      capturePath: captureBase ? join(captureBase, `${args.load}-small-dm-first`) : null,
    })

    results.views.picDm_first = await measureOpen(pageCdp, {
      findTargetJs: findAgentBtn(fixture.picDm.name),
      expectedHeader: fixture.picDm.name,
      expectedText: fixture.picDm.marker,
      expectImages: 2,
      capturePath: captureBase ? join(captureBase, `${args.load}-pic-dm-first`) : null,
    })

    await openDestination(pageCdp, 'Sessions')
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Sessions navigation"]')`, 10_000, 'Sessions nav')
    await sleep(250)

    results.views.longThread_first = await measureOpen(pageCdp, {
      findTargetJs: findSessionBtn(fixture.atlasThread.name),
      expectedHeader: fixture.atlasThread.name,
      expectedText: fixture.atlasThread.marker,
      capturePath: captureBase ? join(captureBase, `${args.load}-long-thread-first`) : null,
    })

    results.views.resultSession_first = await measureOpen(pageCdp, {
      findTargetJs: findSessionBtn(fixture.resultSession.title),
      expectedHeader: fixture.resultSession.title,
      expectedText: fixture.resultSession.marker,
      expectImages: 2,
      capturePath: captureBase ? join(captureBase, `${args.load}-result-session-first`) : null,
    })

    // --- WARM OPENS (re-opening previously visited chats, plus evicted-from-RAM warm open) ---
    results.views.longThread_warm = await measureOpen(pageCdp, {
      findTargetJs: findSessionBtn(fixture.atlasThread.name),
      expectedHeader: fixture.atlasThread.name,
      expectedText: fixture.atlasThread.marker,
    })

    results.views.resultSession_warm = await measureOpen(pageCdp, {
      findTargetJs: findSessionBtn(fixture.resultSession.title),
      expectedHeader: fixture.resultSession.title,
      expectedText: fixture.resultSession.marker,
      expectImages: 2,
    })

    // Visit 3 other chats so Atlas is evicted from the 2-thread dormant RAM cache, then reopen Atlas
    for (const sc of fixture.switchChats.slice(0, 3)) {
      await evalPage(pageCdp, `
        const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
        const btn = [...(nav?.querySelectorAll('button') ?? [])].find(b => (b.getAttribute('aria-label') || b.textContent || '').includes(${JSON.stringify(sc.title)}));
        btn?.click();
      `)
      await waitForPage(pageCdp, `document.body.innerText.includes(${JSON.stringify(sc.marker)})`, 10_000, sc.title)
    }
    await sleep(150)
    results.views.longThread_warm_evicted = await measureOpen(pageCdp, {
      findTargetJs: findSessionBtn(fixture.atlasThread.name),
      expectedHeader: fixture.atlasThread.name,
      expectedText: fixture.atlasThread.marker,
    })

    await openDestination(pageCdp, 'Agents')
    await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Agents navigation"]')`, 10_000, 'Agents nav')
    await sleep(150)

    results.views.smallDm_warm = await measureOpen(pageCdp, {
      findTargetJs: findAgentBtn(fixture.smallDm.name),
      expectedHeader: fixture.smallDm.name,
      expectedText: fixture.smallDm.marker,
    })

    results.views.picDm_warm = await measureOpen(pageCdp, {
      findTargetJs: findAgentBtn(fixture.picDm.name),
      expectedHeader: fixture.picDm.name,
      expectedText: fixture.picDm.marker,
      expectImages: 2,
    })

    // --- FAST SWITCHING THROUGH 10 CHATS ---
    results.fastSwitch10 = await measureFastSwitch10(pageCdp, fixture.switchChats)
    }

    // --- OTHER SCREENS (first + warm) ---
    if (PARTS.has('screens')) {
      // The DM the Agents door lands on, then the thread the Sessions door lands on.
      await openDestination(pageCdp, 'Agents')
      await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Agents navigation"]')`, 10_000, 'Agents nav')
      await sleep(200)
      await evalPage(pageCdp, `(() => { ${findAgentBtn(fixture.smallDm.name)} })()?.click()`)
      await waitForPage(pageCdp, `document.querySelector('.stage-canvas')?.innerText.includes(${JSON.stringify(fixture.smallDm.marker)})`, 10_000, 'small DM before screens')
      await openDestination(pageCdp, 'Sessions')
      await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Sessions navigation"]')`, 10_000, 'Sessions nav')
      await sleep(200)
      // Open Files panel inside Atlas (which has the linked git repo)
      await evalPage(pageCdp, `
        const nav = document.querySelector('nav[aria-label="Sessions navigation"]');
        const btn = [...nav.querySelectorAll('button')].find(b => (b.textContent || '').includes(${JSON.stringify(fixture.atlasThread.name)}));
        btn?.click();
      `)
      await waitForPage(pageCdp, `document.body.innerText.includes(${JSON.stringify(fixture.atlasThread.marker)})`, 10_000, 'Atlas before files')
      await sleep(200)

      const measureScreen = async (key, findTargetJs, expectedText, expectedHeader = '') => {
        try {
          results.screens[key] = await measureOpen(pageCdp, {
            findTargetJs,
            expectedHeader,
            expectedText,
            isTranscript: false,
            hoverMs: HOVER_MS,
            settleWindowMs: 450,
            timeoutMs: 12_000,
          })
        } catch (err) {
          results.screens[key] = { error: err instanceof Error ? err.message : String(err) }
        }
      }

      const findFilesDoor = `
        const panels = document.querySelector('nav[aria-label="Panels"]');
        return [...(panels?.querySelectorAll('button') ?? [])].find(b => /files/i.test(b.getAttribute('aria-label') || b.textContent || ''));
      `
      await measureScreen('files_first', findFilesDoor, 'SELECTOR:[aria-label="Search files"]', '')
      // Close and reopen Files for warm
      await evalPage(pageCdp, `const b = (() => { ${findFilesDoor} })(); b?.click();`)
      await sleep(200)
      await measureScreen('files_warm', findFilesDoor, 'SELECTOR:[aria-label="Search files"]', '')

      await measureScreen('mail_first', findRailBtn('Mail'), 'SELECTOR:[data-mail-card], [role="tablist"]', 'Mail')
      await measureScreen('knowledge_first', findRailBtn('Knowledge'), 'Projects', 'Knowledge')
      await measureScreen('design_first', findRailBtn('Design'), 'Recent', 'Design')
      await measureScreen('scheduled_first', findRailBtn('Scheduled'), 'Daily Digest 1', 'Scheduled')

      // Usage opens from the Account popover -> Usage
      const openUsageFromPopover = async (key) => {
        await evalPage(pageCdp, `
          const acct = document.querySelector('button[aria-label$=", account"]');
          if (!acct) throw new Error('Account button not found');
          acct.click();
        `)
        await waitForPage(pageCdp, `document.querySelector('[aria-label="Account"]')`, 5_000, 'Account popover')
        await sleep(80)
        const findUsageMenu = `
          const pop = document.querySelector('[aria-label="Account"]');
          return [...(pop?.querySelectorAll('button') ?? [])].find(b => /^usage/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
        `
        await measureScreen(key, findUsageMenu, 'Limits', '')
      }
      await openUsageFromPopover('usage_first')

      // Warm pass of destinations
      await measureScreen('mail_warm', findRailBtn('Mail'), 'SELECTOR:[data-mail-card], [role="tablist"]', 'Mail')
      await measureScreen('knowledge_warm', findRailBtn('Knowledge'), 'Projects', 'Knowledge')
      await measureScreen('design_warm', findRailBtn('Design'), 'Recent', 'Design')
      await measureScreen('scheduled_warm', findRailBtn('Scheduled'), 'Daily Digest 1', 'Scheduled')
      await openUsageFromPopover('usage_warm')

      // The Agents and Sessions doors, which land on the chat last read there
      await measureScreen('sessions_first', findRailBtn('Sessions'), fixture.atlasThread.marker, '')
      await measureScreen('agents_first', findRailBtn('Agents'), fixture.smallDm.marker, '')

      // Panels beside the DM, each closed again before the next opens
      const findPanelDoor = (label) => `
        const doors = [...document.querySelectorAll('nav[aria-label="Panels"] button')];
        return doors.find((b) => new RegExp('^(hide )?' + ${JSON.stringify(label)} + '$', 'i').test(b.getAttribute('aria-label') || ''));
      `
      const measurePanel = async (key, label, expected) => {
        await measureScreen(key, findPanelDoor(label), expected, '')
        await evalPage(pageCdp, `const b = (() => { ${findPanelDoor(label)} })(); if (b?.getAttribute('aria-expanded') === 'true') b.click();`)
        await sleep(300)
      }
      for (const pass of ['first', 'warm']) {
        await measurePanel(`panelAgent_${pass}`, 'Agent settings', 'SELECTOR:aside[aria-label="Agent settings"] :is(input, textarea, button[role="switch"])')
        await measurePanel(`panelDesign_${pass}`, 'Design', 'SELECTOR:aside[aria-label="Design"] h2')
        await measurePanel(`panelBrowser_${pass}`, 'Browser', 'SELECTOR:[aria-label="Address"]')
      }
      await measureScreen('sessions_warm', findRailBtn('Sessions'), fixture.atlasThread.marker, '')

      // The pages that read a whole history: the Library in Agent settings, and Usage's Cost
      const press = async (js, label) => {
        await waitForPage(pageCdp, `(() => { ${js} })()`, 5_000, label)
        await evalPage(pageCdp, `(() => { ${js} })().click()`)
        await sleep(300)
      }
      await measureScreen('agents_again', findRailBtn('Agents'), fixture.smallDm.marker, '')
      await press(findAgentBtn(fixture.heavyDm.name), 'the long DM')
      await waitForPage(pageCdp, `document.querySelector('.stage-canvas')?.innerText.includes(${JSON.stringify(fixture.heavyDm.marker)})`, 10_000, 'the long DM')
      await press(findPanelDoor('Agent settings'), 'its Agent settings door')
      const inSettings = (label) => `return [...document.querySelectorAll('aside[aria-label="Agent settings"] button')].find((b) => (b.getAttribute('aria-label') || b.textContent || '').trim().startsWith(${JSON.stringify(label)}))`
      for (const pass of ['first', 'warm']) {
        await measureScreen(`library_${pass}`, inSettings('Library'), 'SELECTOR:[aria-label="Files shown"]', '')
        await press(inSettings('Back'), 'the way back from Library')
      }
      await press(findPanelDoor('Agent settings'), 'closing Agent settings')
      await openUsageFromPopover('usage_again')
      const costTab = `return [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Cost')`
      const limitsTab = `return [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Limits')`
      await measureScreen('usageCost_first', costTab, 'SELECTOR:[role="tabpanel"] > [aria-busy="false"]', '')
      await press(limitsTab, 'the Limits tab')
      await measureScreen('usageCost_warm', costTab, 'SELECTOR:[role="tabpanel"] > [aria-busy="false"]', '')
      await press(limitsTab, 'the Limits tab')

      // Agents sidebar + Settings modal (opened via Account popover -> Settings)
      await measureScreen('agents_warm', findRailBtn('Agents'), fixture.heavyDm.marker, '')
      const openSettings = async (key) => {
        await evalPage(pageCdp, `
          const acct = document.querySelector('button[aria-label$=", account"]');
          if (!acct) throw new Error('Account button not found');
          acct.click();
        `)
        await waitForPage(pageCdp, `document.querySelector('[aria-label="Account"]')`, 5_000, 'Account popover for settings')
        await sleep(80)
        const findSettingsMenu = `
          const pop = document.querySelector('[aria-label="Account"]');
          return [...(pop?.querySelectorAll('button') ?? [])].find(b => /^settings\\b/i.test((b.getAttribute('aria-label') || b.textContent || '').trim()));
        `
        await measureScreen(key, findSettingsMenu, 'SELECTOR:[aria-label="Settings"]', '')
        await evalPage(pageCdp, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
        await sleep(200)
      }
      await openSettings('settings_first')
      await openSettings('settings_warm')
    }

    // --- AFTER RESTART (relaunch Electron keeping userData/IndexedDB) ---
    if (PARTS.has('restart')) {
      pageCdp.close(); mainRpc.close()
      await stopGroup(desktop)
      await sleep(400)

      desktop = startDesktop(runDir)
      mainRpc = await connectInspector(MAIN_INSPECT)
      pageCdp = await connectInspector(CDP_PORT, isManorPage)
      await configureWindow(pageCdp, mainRpc)
      await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Destinations"]')`, 30_000, 'Destinations nav after restart')
      await sleep(800)

      await openDestination(pageCdp, 'Agents')
      await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Agents navigation"]')`, 10_000, 'Agents nav after restart')
      await sleep(200)
      results.restart.smallDm = await measureOpen(pageCdp, {
        findTargetJs: findAgentBtn(fixture.smallDm.name),
        expectedHeader: fixture.smallDm.name,
        expectedText: fixture.smallDm.marker,
      })

      await openDestination(pageCdp, 'Sessions')
      await waitForPage(pageCdp, `document.querySelector('nav[aria-label="Sessions navigation"]')`, 10_000, 'Sessions nav after restart')
      await sleep(200)
      results.restart.longThread_visited = await measureOpen(pageCdp, {
        findTargetJs: findSessionBtn(fixture.atlasThread.name),
        expectedHeader: fixture.atlasThread.name,
        expectedText: fixture.atlasThread.marker,
      })
      results.restart.longThread_neverVisited = await measureOpen(pageCdp, {
        findTargetJs: findSessionBtn(fixture.studioThread.name),
        expectedHeader: fixture.studioThread.name,
        expectedText: fixture.studioThread.marker,
      })
    }

    results.loadavgAfter = loadavg().map((n) => Number(n.toFixed(2)))
    return results
  } finally {
    if (loadHandle) await loadHandle.stop()
    pageCdp?.close()
    mainRpc?.close()
    serverRpc?.close()
    await stopGroups()
  }
}

async function main() {
  mkdirSync(BENCH, { recursive: true })
  if (!underTmp(realpathSync(BENCH))) {
    console.error('--dir must resolve under /tmp')
    process.exit(1)
  }
  if (!args['skip-build'] || !existsSync(join(WEB_DIST, 'index.html')) || !existsSync(join(SERVER_BUNDLE, 'dist/main.mjs'))) {
    await buildArtifacts()
  }

  const rounds = []
  for (let r = 0; r < RUNS; r += 1) {
    const runDir = join(BENCH, `run-${r}`)
    rmSync(runDir, { recursive: true, force: true })
    mkdirSync(runDir, { recursive: true })
    const fixture = seedFixture(runDir)
    rounds.push(await runSingleRound(r, fixture, runDir))
  }

  // Aggregate summary tables
  const aggregateSection = (section) => {
    const keys = new Set()
    for (const r of rounds) for (const k of Object.keys(r[section] ?? {})) keys.add(k)
    const out = {}
    for (const k of keys) {
      const items = rounds.map((r) => r[section]?.[k]).filter((v) => v && !v.error)
      out[k] = {
        feedbackMs: statsOf(items.map((i) => i.feedbackMs)),
        firstPaintMs: statsOf(items.map((i) => i.firstPaintMs)),
        completeMs: statsOf(items.map((i) => i.completeMs)),
        loadingMs: statsOf(items.map((i) => i.loadingMs)),
        failed: rounds.map((r) => r[section]?.[k]?.error).filter(Boolean),
        maxShiftPx: statsOf(items.map((i) => i.maxShiftPx)),
        cls: statsOf(items.map((i) => i.cls)),
        scrollDriftPx: statsOf(items.map((i) => i.scrollDriftPx)),
        timedOutCount: items.filter((i) => i.timedOut).length,
        latePartsSample: items[0]?.lateParts ?? [],
      }
    }
    return out
  }

  const starts = {}
  for (const name of ['first', 'second', 'later', 'reopened']) {
    const items = rounds.flatMap((r) => r.starts?.[name] ?? [])
    if (items.length === 0) continue
    starts[name] = Object.fromEntries(['navigateMs', 'windowMs', 'railMs', 'chatMs', 'stillMs', 'loadingMs', 'cls']
      .map((key) => [key, statsOf(items.map((item) => item[key]))]))
    starts[name].lateSample = items[0].late
  }

  const summary = {
    starts,
    serverBootMs: statsOf(rounds.map((r) => r.serverBootMs)),
    at: new Date().toISOString(),
    load: args.load,
    runs: RUNS,
    loadavgPerRound: rounds.map((r) => ({ before: r.loadavgBefore, after: r.loadavgAfter })),
    views: aggregateSection('views'),
    screens: aggregateSection('screens'),
    restart: aggregateSection('restart'),
    fastSwitch10: {
      allCorrect: rounds.every((r) => r.fastSwitch10?.finalCorrect === true),
      msFromLastClick: statsOf(rounds.map((r) => r.fastSwitch10?.msFromLastClick)),
      wrongAfterFinalMax: Math.max(0, ...rounds.map((r) => r.fastSwitch10?.wrongAfterFinal ?? 0)),
    },
  }

  if (PARTS.has('motion')) {
    summary.motion = Object.fromEntries(Object.keys(rounds[0].motion).map((name) => [name, Object.fromEntries(
      Object.keys(rounds[0].motion[name]).map((key) => [key, statsOf(rounds.map((r) => r.motion[name][key])).median]))]))
    console.log(`\n=== MOTION, medians of ${RUNS} (load=${args.load}) ===`)
    console.table(summary.motion)
  }

  if (PARTS.has('search')) {
    summary.search = Object.fromEntries(Object.keys(rounds[0].search).map((name) => [name, Object.fromEntries(
      Object.keys(rounds[0].search[name]).map((key) => [key, statsOf(rounds.map((r) => r.search[name][key])).median]))]))
    console.log(`\n=== SEARCH, last key to results, medians of ${RUNS} (load=${args.load}) ===`)
    console.table(summary.search)
  }

  const tableRows = []
  for (const [group, data] of [['view', summary.views], ['screen', summary.screens], ['restart', summary.restart]]) {
    for (const [name, s] of Object.entries(data)) {
      tableRows.push({
        group,
        name,
        fbMed: s.feedbackMs.median,
        paintMed: s.firstPaintMs.median,
        completeMed: s.completeMs.median,
        completeP95: s.completeMs.p95,
        loading: s.loadingMs.median,
        shiftPx: s.maxShiftPx.p95,
        cls: s.cls.p95,
        driftPx: s.scrollDriftPx.p95,
        timeouts: s.timedOutCount + s.failed.length,
      })
    }
  }
  console.log(`\n=== OPEN BENCHMARK SUMMARY (load=${args.load}, runs=${RUNS}) ===`)
  console.table(tableRows)
  if (PARTS.has('chats')) console.log('Fast switch 10:', summary.fastSwitch10)
  if (Object.keys(starts).length > 0) {
    console.log(`Server start to first answer: ${summary.serverBootMs.median} ms. App start, ms from launch:`)
    console.table(Object.fromEntries(Object.entries(starts).map(([name, s]) => [name, Object.fromEntries(
      Object.entries(s).filter(([key]) => key !== 'lateSample').map(([key, stat]) => [key.replace(/Ms$/, ''), stat.median]))])))
  }

  if (args.out) {
    writeFileSync(args.out, `${JSON.stringify({ summary, rounds }, null, 2)}\n`)
    log(`wrote ${args.out}`)
  }
}

main().catch(async (error) => {
  console.error(error)
  await stopGroups()
  process.exit(1)
})

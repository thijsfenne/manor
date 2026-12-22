#!/usr/bin/env node
/**
 * Reopen benchmark for the phone app: how long a release build takes to paint the chat
 * list and a thread on a cold launch, and to show a reply that landed while it was away
 * on a warm return, including a return over a socket the network silently dropped. The
 * `screens` scenario opens every other screen twice and times each one from the press. The
 * `scroll` scenario swipes through a long mixed project thread, slowly and fast, up and down,
 * and counts the frames lost and the rows that came late; `--raw <file>` keeps its frames.
 *
 * Runs on its own simulator (`Manor Bench`, made once by hand), never one the user
 * booted, against the verify fixture's large house on 43184 behind a delay proxy on
 * 43183, the origin the app is paired with (`--pair` once per install). The app must be
 * a Release build bundled with EXPO_PUBLIC_MANOR_BENCH=1, which posts paint marks to the
 * fixture; `--hold` only serves the fixture and the proxy, for driving the app by hand.
 *
 *   node apps/mobile/scripts/bench-reopen.mjs --app <Manor.app> [--install] [--pair]
 *     [--runs 7] [--scenarios cold,thread,screens,scroll,warm,halfopen,quick] [--delay 20] [--out file.json]
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FIXTURE = join(ROOT, '.cursor/skills/verify-manor-mobile/fixture-server.mjs')
const BUNDLE_ID = 'com.thijsfenne.manor'
/** The app talks to the proxy; the script reads marks from the fixture behind it. */
const PROXY_PORT = 43183
const FIXTURE_PORT = 43184
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`
const DIRECT = `http://127.0.0.1:${FIXTURE_PORT}`
const DEVICE = process.env.MANOR_BENCH_SIMULATOR ?? 'Manor Bench'
/** The long DM of the large house: hundreds of turns, as a busy chat on the Mac. */
const THREAD = 'chat-dm-smith'
/** The mixed project thread the scroll scenario runs through. */
const SCROLL_THREAD = 'chat-thread-scroll'
/** A drawn frame this late has missed at least one refresh at 60 a second. */
const LATE_FRAME_MS = 25

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : args[at + 1]
}
const RUNS = Number(option('runs', '7'))
const DELAY_MS = Number(option('delay', '20'))
const SCENARIOS = option('scenarios', 'cold,thread,screens,scroll,warm,halfopen,quick').split(',')
const APP = option('app', null)

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const simctl = (...rest) => execFileSync('xcrun', ['simctl', ...rest], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function benchDevice() {
  const listed = JSON.parse(simctl('list', 'devices', '-j')).devices
  for (const devices of Object.values(listed)) {
    const found = devices.find((device) => device.name === DEVICE && device.isAvailable !== false)
    if (found !== undefined) return found
  }
  throw new Error(`No simulator named ${DEVICE}. Create one: xcrun simctl create "${DEVICE}" <device type> <runtime>`)
}

// --- Delay proxy: each chunk waits DELAY_MS each way; `blackhole()` silences
// every connection open at that moment without closing it, as a network that drops a
// half-open socket's packets. Connections made afterwards pass.
const live = new Set()
function startProxy() {
  const server = net.createServer((client) => {
    const upstream = net.connect(FIXTURE_PORT, '127.0.0.1')
    const link = { client, upstream, dead: false }
    live.add(link)
    // Latency, not bandwidth: each chunk leaves DELAY_MS after it arrived, in order.
    const pipe = (from, to) => {
      from.on('data', (chunk) => {
        setTimeout(() => { if (!link.dead && !to.destroyed) to.write(chunk) }, DELAY_MS)
      })
    }
    pipe(client, upstream)
    pipe(upstream, client)
    const end = () => {
      live.delete(link)
      client.destroy()
      upstream.destroy()
    }
    // A silenced link does not pass the close either: the far side hears nothing at all.
    client.on('close', () => { if (!link.dead) end(); else upstream.destroy() })
    upstream.on('close', () => { if (!link.dead) end() })
    client.on('error', () => {})
    upstream.on('error', () => {})
  })
  server.listen(PROXY_PORT, '127.0.0.1')
  return server
}
const blackhole = () => { for (const link of live) link.dead = true }
const releaseBlackholed = () => {
  for (const link of live) {
    if (!link.dead) continue
    link.client.destroy()
    link.upstream.destroy()
    live.delete(link)
  }
}

function findTsx() {
  for (const dir of ['packages/contracts', 'apps/server', 'apps/mobile']) {
    const bin = join(ROOT, dir, 'node_modules/.bin/tsx')
    if (existsSync(bin)) return bin
  }
  throw new Error('No tsx; run node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs deps')
}

async function startFixture() {
  // A fixture left by an earlier run would answer in its place, already paired.
  try {
    await fetch(`${DIRECT}/bench/marks`)
    throw new Error(`Port ${FIXTURE_PORT} is taken; stop the earlier bench fixture first`)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Port')) throw error
  }
  const child = spawn(findTsx(), [FIXTURE], {
    detached: true,
    cwd: dirname(FIXTURE),
    env: { ...process.env, MANOR_MOBILE_VERIFY_PORT: String(FIXTURE_PORT), MANOR_MOBILE_VERIFY_DATA: 'large', MANOR_MOBILE_BENCH: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  for (let tries = 0; tries < 100; tries += 1) {
    try {
      await fetch(`${DIRECT}/bench/marks`)
      return child
    } catch { await sleep(100) }
  }
  stopFixture(child)
  throw new Error('Fixture did not start')
}

/** tsx runs the fixture in a child of its own, so the whole group goes. */
const stopFixture = (child) => { try { process.kill(-child.pid, 'SIGTERM') } catch { /* Gone. */ } }

const marks = async () => (await fetch(`${DIRECT}/bench/marks`)).json()
const clearMarks = () => fetch(`${DIRECT}/bench/marks`, { method: 'DELETE' })

const since = (mark, start) => mark === null || start === null ? null : mark.painted - start
/** When the app's JavaScript runtime started, as the `js` mark reports it. */
const appStart = async () => (await waitMark((mark) => mark.name === 'js', 5_000))?.start ?? null

/** Waits for the first mark that matches, or null at the timeout. */
async function waitMark(test, timeoutMs) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const found = (await marks()).find(test)
    if (found !== undefined) return found
    await sleep(25)
  }
  return null
}

/** How many messages the app drew from its own cache at this start; absent in a build without one. */
async function restoredCount() {
  return (await marks()).find((mark) => mark.name === 'boot')?.restored ?? null
}

/** With `--trace`, when each step of the start ran, from the app's runtime start. */
async function trace(app) {
  if (!flag('trace') || app === null) return {}
  const steps = {}
  for (const mark of await marks()) {
    const key = mark.name === 'status' ? `status:${mark.status}` : mark.name
    if (!(`${key}@` in steps)) Object.assign(steps, { [`${key}@`]: mark.at - app, [`${key}#`]: mark.painted - app })
  }
  return steps
}

function terminate(udid) {
  try { simctl('terminate', udid, BUNDLE_ID) } catch { /* Not running. */ }
}

/** As a person closes the app: it goes to the background first, then the system ends it. */
async function close(udid) {
  simctl('launch', udid, 'com.apple.Preferences')
  await sleep(1_000)
  terminate(udid)
}

async function pair(udid) {
  terminate(udid)
  simctl('launch', udid, BUNDLE_ID)
  await sleep(3_000)
  simctl('openurl', udid, `manor://pair#server=${encodeURIComponent(ORIGIN)}&code=${'F'.repeat(43)}`)
  await sleep(1_500)
  // The system asks before it hands the app a link, and the paired app asks for notifications.
  await maestro(udid, 'manor-bench-pair.yaml', `appId: ${BUNDLE_ID}\n---\n- tapOn:\n    text: "Open"\n    optional: true\n- tapOn: "Connect"\n- tapOn:\n    text: "Allow"\n    optional: true\n- extendedWaitUntil:\n    visible: "Agents"\n    timeout: 20000\n`)
}

async function maestro(udid, name, flow) {
  const file = join(tmpdir(), name)
  writeFileSync(file, flow)
  const installed = join(process.env.HOME, '.maestro/bin/maestro')
  // Not the blocking kind: the app talks through the proxy, which lives in this process.
  const run = spawn(existsSync(installed) ? installed : 'maestro', ['--device', udid, 'test', file], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, JAVA_HOME: process.env.JAVA_HOME ?? '/opt/homebrew/opt/openjdk@21' },
  })
  const code = await new Promise((done) => run.on('exit', done))
  if (code !== 0) throw new Error(`Maestro failed on ${name}`)
}

const median = (values) => {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

/** Cold: the app is not running; launch and time the first painted list and the live socket. */
async function coldList(udid) {
  await close(udid)
  await sleep(1_500)
  await clearMarks()
  const start = Date.now()
  simctl('launch', udid, BUNDLE_ID)
  const list = await waitMark((mark) => mark.name === 'list', 30_000)
  const liveMark = await waitMark((mark) => mark.name === 'status' && mark.status === 'live', 30_000)
  const app = await appStart()
  await sleep(500)
  return {
    restored: await restoredCount(),
    list: since(list, start), live: since(liveMark, start), ...(await trace(app)),
    // From the app's own runtime start: what the app controls, without the simulator's launch.
    listFromApp: since(list, app), liveFromApp: since(liveMark, app),
  }
}

/** Cold into a chat, as a tapped notification opens it (`-benchOpen`): time the first painted thread. */
async function coldThread(udid) {
  await close(udid)
  await sleep(1_500)
  await clearMarks()
  const start = Date.now()
  simctl('launch', udid, BUNDLE_ID, '-benchOpen', THREAD)
  const thread = await waitMark((mark) => mark.name === 'thread' && mark.chatId === THREAD, 30_000)
  const liveMark = await waitMark((mark) => mark.name === 'status' && mark.status === 'live', 30_000)
  const app = await appStart()
  await sleep(500)
  return { restored: await restoredCount(), thread: since(thread, start), live: since(liveMark, start), threadFromApp: since(thread, app), liveFromApp: since(liveMark, app), ...(await trace(app)) }
}

/**
 * Every screen outside the chats, opened twice by the app itself (`benchTour`). Per press:
 * `frame`, its first render committed; `ready`, its content drawn; `loading`, how long a
 * loading state stood there first. A tab stays mounted, so its second press has only `frame`.
 */
async function screens(udid) {
  await close(udid)
  await sleep(1_500)
  await clearMarks()
  simctl('launch', udid, BUNDLE_ID, '-benchTour', '1')
  if (await waitMark((mark) => mark.name === 'toured', 120_000) === null) throw new Error('The screen tour never ended')
  const all = await marks()
  const presses = all.filter((mark) => mark.name === 'press').sort((a, b) => a.at - b.at)
  return Object.fromEntries(presses.flatMap((press, index) => {
    const until = presses[index + 1]?.at ?? Infinity
    const own = (name) => all.find((mark) => mark.name === name && mark.screen === press.screen && mark.at >= press.at && mark.at < until) ?? null
    const ready = own('screen')
    const shown = own('shown')
    return Object.entries({
      frame: press.painted - press.at,
      ready: since(ready, press.at),
      loading: ready === null || shown === null ? null : ready.painted - shown.painted,
    }).map(([key, value]) => [`${press.screen}.${press.pass}.${key}`, value])
  }))
}

/** What a reader does in a long thread: a few slow drags up from its end, flings up into history, and flings back down. */
const swipes = (times, from, to, duration) => `- repeat:\n    times: ${times}\n    commands:\n      - swipe:\n          start: 50%, ${from}%\n          end: 50%, ${to}%\n          duration: ${duration}\n`
const SCROLL_FLOW = `appId: ${BUNDLE_ID}\n---\n${swipes(3, 28, 62, 600)}${swipes(8, 25, 65, 90)}${swipes(9, 65, 25, 90)}`

/**
 * Real swipes through the mixed thread, read from the frames the app posts while the thread
 * moved. `moving`, how long that was; `lateFrames`, how often the screen missed a refresh,
 * `lostMs`, how long it stood still by that, and `worstMs` at once; `jsBlocked`, how long
 * JavaScript was held past two frames, and `jsWorst` at once; `bareMs`, for how long part of
 * the screen lay past the rows the list held. A row it holds can still be on its way to the
 * screen, so a recording has to say whether the reader saw a gap.
 */
async function scroll(udid) {
  await close(udid)
  await sleep(1_500)
  await clearMarks()
  simctl('launch', udid, BUNDLE_ID, '-benchOpen', SCROLL_THREAD, '-benchScroll', '1')
  if (await waitMark((mark) => mark.name === 'thread' && mark.chatId === SCROLL_THREAD, 30_000) === null) throw new Error('The thread never painted')
  await sleep(4_000)
  const start = Date.now()
  await maestro(udid, 'manor-bench-scroll.yaml', SCROLL_FLOW)
  await sleep(2_500)
  const watched = (await marks()).filter((mark) => mark.name === 'scroll').sort((a, b) => a.frames[0] - b.frames[0])
  const raw = option('raw', null)
  if (raw !== null) writeFileSync(raw, JSON.stringify(watched))
  const triples = (flat, size) => Array.from({ length: flat.length / size }, (_, index) => flat.slice(index * size, (index + 1) * size)).filter(([time]) => time >= start)
  const frames = triples(watched.flatMap((mark) => mark.frames), 2)
  const js = watched.flatMap((mark) => mark.js).filter((time) => time >= start)
  const shown = triples(watched.flatMap((mark) => mark.shown), 3)
  const viewport = watched.at(-1).viewport
  const moved = frames.slice(1).flatMap(([time, offset], index) => offset === frames[index][1] ? [] : [{ from: frames[index][0], gap: time - frames[index][0], offset: frames[index][1] }])
  const late = moved.filter(({ gap }) => gap > LATE_FRAME_MS)
  const jsHeld = js.slice(1).map((time, index) => time - js[index])
  let at = 0
  const bare = moved.filter(({ from, offset }) => {
    while (at + 1 < shown.length && shown[at + 1][0] <= from) at += 1
    return shown[at][1] - offset >= 1 || offset + viewport - shown[at][2] >= 1
  })
  const sum = (values) => values.reduce((total, value) => total + value, 0)
  return {
    moving: sum(moved.map(({ gap }) => gap)),
    lateFrames: late.length, lostMs: Math.round(sum(late.map(({ gap }) => gap - 1_000 / 60))), worstMs: Math.max(...moved.map(({ gap }) => gap)),
    jsBlocked: sum(jsHeld.map((gap) => Math.max(0, gap - 34))), jsWorst: Math.max(...jsHeld), bareMs: sum(bare.map(({ gap }) => gap)),
  }
}

async function openThread(udid) {
  await close(udid)
  await sleep(1_500)
  await clearMarks()
  simctl('launch', udid, BUNDLE_ID, '-benchOpen', THREAD)
  const thread = await waitMark((mark) => mark.name === 'thread' && mark.chatId === THREAD, 30_000)
  if (thread === null) throw new Error('The thread never painted')
  await sleep(1_500)
}

/**
 * Warm: the app sits on the thread, goes to the background for `awayMs`, a reply lands
 * meanwhile, and the app comes back. Times the return to the reply painted. With
 * `silenced`, every connection open when the app left stops passing packets.
 */
async function warm(udid, awayMs, silenced) {
  await clearMarks()
  simctl('launch', udid, 'com.apple.Preferences')
  if (silenced) blackhole()
  await sleep(awayMs / 2)
  const { id } = await (await fetch(`${DIRECT}/bench/inject?chatId=${THREAD}`, { method: 'POST' })).json()
  await sleep(awayMs / 2)
  const start = Date.now()
  simctl('launch', udid, BUNDLE_ID)
  // A reply painted while the app was away does not count as its return.
  const shown = await waitMark((mark) => mark.name === 'thread' && mark.last === id && mark.painted >= start, 70_000)
  await sleep(800)
  releaseBlackholed()
  return { reply: since(shown, start), ...(await trace(start)) }
}

async function main() {
  const device = benchDevice()
  const udid = device.udid
  if (device.state !== 'Booted') {
    simctl('boot', udid)
    execFileSync('xcrun', ['simctl', 'bootstatus', udid], { stdio: 'ignore' })
  }
  if (flag('install')) {
    if (APP === null) throw new Error('--install needs --app')
    terminate(udid)
    simctl('install', udid, APP)
  }
  const fixture = await startFixture()
  const proxy = startProxy()
  const results = {}
  if (flag('hold')) {
    console.log(`Fixture on ${DIRECT}, proxy on ${ORIGIN}; Ctrl-C ends.`)
    process.on('SIGINT', () => { stopFixture(fixture); process.exit(0) })
    process.on('SIGTERM', () => { stopFixture(fixture); process.exit(0) })
    await new Promise(() => {})
  }
  try {
    if (flag('pair')) await pair(udid)
    // One launch to warm the disk caches; it does not count.
    await coldList(udid)
    if (SCENARIOS.includes('cold')) {
      results.cold = []
      for (let run = 0; run < RUNS; run += 1) results.cold.push(await coldList(udid))
    }
    if (SCENARIOS.includes('thread')) {
      results.thread = []
      for (let run = 0; run < RUNS; run += 1) results.thread.push(await coldThread(udid))
    }
    if (SCENARIOS.includes('screens')) {
      results.screens = []
      for (let run = 0; run < RUNS; run += 1) results.screens.push(await screens(udid))
    }
    if (SCENARIOS.includes('scroll')) {
      results.scroll = []
      for (let run = 0; run < RUNS; run += 1) results.scroll.push(await scroll(udid))
    }
    const warmScenarios = [
      ['warm', 15_000, false],
      ['halfopen', 15_000, true],
      ['quick', 4_000, true],
    ].filter(([name]) => SCENARIOS.includes(name))
    if (warmScenarios.length > 0) {
      await openThread(udid)
      for (const [name, away, silenced] of warmScenarios) {
        results[name] = []
        for (let run = 0; run < RUNS; run += 1) results[name].push(await warm(udid, away, silenced))
      }
    }
  } finally {
    proxy.close()
    for (const link of live) { link.client.destroy(); link.upstream.destroy() }
    stopFixture(fixture)
  }
  const summary = Object.fromEntries(Object.entries(results).map(([name, runs]) => [
    name,
    Object.fromEntries(Object.keys(runs[0] ?? {}).map((key) => [key, { median: median(runs.map((run) => run[key])), runs: runs.map((run) => run[key]) }])),
  ]))
  const out = option('out', null)
  const report = { at: new Date().toISOString(), device: { name: DEVICE, udid }, delayMs: DELAY_MS, runs: RUNS, summary }
  if (out !== null) writeFileSync(out, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

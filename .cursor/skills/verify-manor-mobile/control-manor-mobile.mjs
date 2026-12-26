#!/usr/bin/env node
/**
 * Drive the isolated Manor iOS app on the Simulator.
 * Never live Manor (43179), never the desktop spike UI, never the maintainer's phone.
 *
 *   node .cursor/skills/verify-manor-mobile/control-manor-mobile.mjs <command>
 */
import { execFile, spawn, spawnSync, execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  unlinkSync,
  utimesSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { cpus, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { chatRunning, cwdOf, describeAge, envOf, groupMembers, parseElapsed, resolveOwner, staleReason, staleVerdict, stopGroup } from '../verify-manor/stale-run.mjs'
import { DEFAULT_IDLE_MS, DEFAULT_LEASE_PATH, DEFAULT_OWNER_DONE_GRACE_MS, DEFAULT_SHUTDOWN_IDLE_MS, DEFAULT_STALL_MS, addPids, alive, describeHolder, holderIdleMs, idleWatchVerdict, leaveQueue, markUse, processStart, readLease, release, tryAcquire, waitForLease, yieldIfIdle } from './lease.mjs'
import { DEFAULT_CACHE_DIR, appBinaryMtimeMs, computeNativeFingerprint, findCachedApp, fingerprintMatches, readInstalledRecord, saveCachedApp, writeInstalledRecord } from './native-fingerprint.mjs'
import { callDriver, compactScreen, driverSocket, screenshotsOf, serveDriver, settleBeforeShots } from './maestro-driver.mjs'

const SKILL_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SKILL_DIR, '../../..')
const RUN_DIR = join(SKILL_DIR, '.run')
const STATE_PATH = join(RUN_DIR, 'state.json')
const BUNDLE_ID = 'com.thijsfenne.manor'
const FIXTURE_PORT = Number(process.env.MANOR_MOBILE_VERIFY_PORT ?? 43182)
const FIXTURE_WS = process.env.MANOR_MOBILE_VERIFY_WS ?? `ws://127.0.0.1:${FIXTURE_PORT}/ws`
const FIXTURE_ORIGIN = FIXTURE_WS.replace(/^ws/, 'http').replace(/\/ws$/, '')
/** The one link the fixture pairs with; `fixture-server.mjs` holds the same code. */
const FIXTURE_PAIRING_LINK = `${FIXTURE_ORIGIN}/pair#code=${'F'.repeat(43)}`
const METRO_PORT = 8088
// The run's own device, created when missing. A device the user booted is never adopted.
const DEDICATED_NAME = 'Manor Verify'
const SIMULATOR_NAME = process.env.MANOR_MOBILE_VERIFY_SIMULATOR || DEDICATED_NAME
const SIMULATOR_DEVICES = join(homedir(), 'Library/Developer/CoreSimulator/Devices')
// A cold Metro cache bundles in about 35s on this Mac; the budget leaves room for a slow disk.
const BUNDLE_TIMEOUT_MS = Number(process.env.MANOR_MOBILE_VERIFY_BUNDLE_TIMEOUT_MS ?? 240_000)
const RENDER_TIMEOUT_MS = Number(process.env.MANOR_MOBILE_VERIFY_RENDER_TIMEOUT_MS ?? 180_000)
const PAIR_ON = process.env.MANOR_MOBILE_VERIFY_PAIR === 'on'
// Visible once the first screen has rendered: the house chrome, the Connect screen in pair
// mode, or the one DM's Library button on a phone limited to one agent.
const READY_LABEL = PAIR_ON ? 'Connect to your Mac' : process.env.MANOR_MOBILE_VERIFY_DATA === 'limited' ? 'Library' : 'Open menu'
// One run at a time owns the simulator and the fixed ports; another lease file is for testing the lease itself.
const LEASE_PATH = resolve(process.env.MANOR_MOBILE_VERIFY_LEASE ?? DEFAULT_LEASE_PATH)
/** A duration override from the environment; unset, blank, negative or not a number gives `fallback`. */
const envMs = (name, fallback) => {
  const ms = process.env[name]?.trim() ? Number(process.env[name]) : NaN
  return Number.isFinite(ms) && ms >= 0 ? ms : fallback
}
// launch waits as long as the queue moves and gives up only after this long behind the same run.
const STALL_MS = envMs('MANOR_MOBILE_VERIFY_STALL_MS', DEFAULT_STALL_MS)
// A holder left undriven this long gives the simulator to a waiting launch, even while its chat works.
const IDLE_MS = envMs('MANOR_MOBILE_VERIFY_IDLE_MS', DEFAULT_IDLE_MS)
// A run undriven this long with nobody queued has its simulator, Metro and fixture shut down by its idle watch.
const SHUTDOWN_IDLE_MS = envMs('MANOR_MOBILE_VERIFY_SHUTDOWN_MS', DEFAULT_SHUTDOWN_IDLE_MS)
// Once a Session turn ends, its run shuts down after this short grace instead of idling for 10 minutes.
const OWNER_DONE_GRACE_MS = envMs('MANOR_MOBILE_VERIFY_OWNER_DONE_MS', DEFAULT_OWNER_DONE_GRACE_MS)
// The longest the idle watch sleeps, so it ends soon after its run is cleaned up or its checkout removed.
const WATCH_MAX_SLEEP_MS = 60_000
// When a run belongs to a chat, poll more often so a finished turn frees the simulator promptly.
const WATCH_OWNER_POLL_MS = 10_000
const CACHE_DIR = resolve(process.env.MANOR_MOBILE_VERIFY_CACHE ?? DEFAULT_CACHE_DIR)
// Left in an `apps/mobile/ios` this script generated: the source hash it was prebuilt from.
const PREBUILD_MARK = '.manor-verify-prebuild'
const TASKPOLICY_BIN = '/usr/sbin/taskpolicy'
const LOW_PRIORITY = process.platform === 'darwin' && process.env.MANOR_MOBILE_VERIFY_QOS !== 'default' && existsSync(TASKPOLICY_BIN)
const METRO_WORKERS = (() => {
  const n = Number(process.env.MANOR_MOBILE_VERIFY_METRO_WORKERS)
  return Number.isInteger(n) && n > 0 ? n : 2
})()
/** Starts Metro on an empty cache, for the day its cache is suspected. */
const CLEAR_METRO = process.argv.includes('--clear')
/** Longer than any flow a verify round needs, so only a hung Maestro reaches it. */
const MAESTRO_TIMEOUT_MS = 10 * 60_000
const METRO_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000
const XCODE_JOBS = (() => {
  const n = Number(process.env.MANOR_MOBILE_VERIFY_XCODE_JOBS)
  return Number.isInteger(n) && n > 0 ? n : Math.max(2, Math.min(4, Math.floor(cpus().length / 2)))
})()
const FORCE_REBUILD = process.env.MANOR_MOBILE_VERIFY_REBUILD === '1' || process.env.MANOR_MOBILE_VERIFY_REBUILD === 'true' || process.argv.includes('--rebuild')
const MAC_BLOCKER =
  'blocked: this worker cannot run an iOS Simulator. Need a Mac cloud worker / private Mac worker (Xcode + Simulator). Linux, Expo web, and browser screenshots are not mobile proof.'

const FORBIDDEN_WS = [
  'ws://127.0.0.1:43179/ws',
  'ws://localhost:43179/ws',
  'wss://127.0.0.1:43179/ws',
]

// Where a launch or refresh spent its time, in ms, printed with its result as `stagesMs`.
const stagesMs = {}
let stageFrom = Date.now()
function stage(name) {
  const now = Date.now()
  stagesMs[name] = (stagesMs[name] ?? 0) + now - stageFrom
  stageFrom = now
}

function fail(message, code = 1) {
  console.error(message)
  process.exit(code)
}

function assertSafeWs(url = FIXTURE_WS) {
  const normalized = url.replace(/\/$/, '')
  if (FORBIDDEN_WS.includes(normalized) || /:(43179)(\/|$)/.test(normalized)) {
    fail(`Refusing ${url}. Never drive live Manor on 43179.`)
  }
  if (/tailnet\.ts\.net/i.test(normalized) || /^wss:\/\//i.test(normalized)) {
    fail(`Refusing ${url}. Never point verification at the maintainer's live Tailscale house.`)
  }
}

function loadState() {
  if (!existsSync(STATE_PATH)) return {}
  return JSON.parse(readFileSync(STATE_PATH, 'utf8'))
}

function saveState(next) {
  mkdirSync(RUN_DIR, { recursive: true })
  writeFileSync(STATE_PATH, JSON.stringify(next, null, 2) + '\n')
}

function pidAlive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function isDarwin() {
  return process.platform === 'darwin'
}

/**
 * Runs a command under the macOS utility clamp (`taskpolicy -c utility`), which its children
 * inherit: the build, Metro, Maestro and the fixture give way to whatever the user is doing,
 * and still use every core when the Mac is free. Not `-b`: that confines work to the
 * efficiency cores, where the same build measured 13 times slower. The simulator keeps its
 * own priority, because a slow device is what makes a flow time out.
 */
function lowPriority(command, args) {
  return LOW_PRIORITY ? [TASKPOLICY_BIN, ['-c', 'utility', command, ...args]] : [command, args]
}

function hasXcode() {
  try {
    execFileSync('xcrun', ['--find', 'simctl'], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

async function wsProbe(url) {
  assertSafeWs(url)
  try {
    const wsMod = await import(join(SKILL_DIR, 'node_modules/ws/index.js'))
    const WebSocket = wsMod.default
    return await new Promise((resolvePromise) => {
      const socket = new WebSocket(url)
      const timer = setTimeout(() => {
        socket.terminate()
        resolvePromise({ ok: false, reason: 'timeout' })
      }, 2000)
      socket.on('open', () => {
        clearTimeout(timer)
        socket.close()
        resolvePromise({ ok: true, reason: 'open' })
      })
      socket.on('error', (err) => {
        clearTimeout(timer)
        resolvePromise({ ok: false, reason: err.message })
      })
    })
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

async function live43179() {
  try {
    const res = await fetch('http://127.0.0.1:43179/', { redirect: 'manual' })
    return res.status
  } catch {
    return 0
  }
}

function simctl(...args) {
  // stderr is piped so a probe like `get_app_container` on a missing app stays quiet; the thrown error carries it.
  return execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/**
 * The simulator the drive commands act on: the one `launch` saved, when it is booted and still
 * carries this run's device name. Empty otherwise, so a udid an older version saved for another
 * device is never driven or shut down.
 */
function bootedUdid({ only = loadState().simulatorUdid } = {}) {
  if (!only) return ''
  try {
    const devices = JSON.parse(simctl('list', 'devices', 'booted', '-j')).devices
    return Object.values(devices).flat().some((device) => device.udid === only && device.name === SIMULATOR_NAME && device.state === 'Booted') ? only : ''
  } catch {
    return ''
  }
}

function appInstalled(udid) {
  try {
    simctl('get_app_container', udid, BUNDLE_ID, 'data')
    return true
  } catch {
    return false
  }
}

/** Pids listening on a TCP port. Empty when nothing listens or `lsof` is missing. */
function portOwners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number)
  } catch {
    return []
  }
}

/** The run this launch belongs to, written into state.json with the first process it starts. */
function runIdentity() {
  const state = loadState()
  // A run from before markers that still has a live process stays unmarked: a marker on
  // only part of it would make cleanup skip the rest.
  if (state.runId || pidAlive(state.fixturePid) || pidAlive(state.metroPid)) return state
  const owner = resolveOwner()
  const identity = {
    runId: `mobile-${randomUUID().slice(0, 8)}`,
    chatId: owner.chatId,
    dataDir: dirname(owner.registryDir),
    repoRoot: REPO_ROOT,
    startedAt: Date.now(),
  }
  saveState({ ...state, ...identity })
  return { ...state, ...identity }
}

const MARKER_VAR = 'MANOR_VERIFY_MOBILE'
const OWNER_VAR = 'MANOR_VERIFY_MOBILE_CHAT'

/**
 * What every process of a run carries in its environment: the run, and the chat that owns
 * it. They outlive the checkout, so a run whose worktree was removed can still be judged.
 */
const runMarks = ({ runId, chatId }) => ({ ...(runId ? { [MARKER_VAR]: runId } : {}), ...(runId && chatId ? { [OWNER_VAR]: chatId } : {}) })

function psField(field, pid) {
  try {
    return execFileSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/**
 * Whether the run a state file describes is stale right now, and how old it is. Always read
 * fresh from disk and the process list, since its owner may have resumed meanwhile.
 * Undefined when the file is gone or belongs to a different run than `runId`.
 */
function runVerdict(statePath, runId) {
  try {
    const latest = JSON.parse(readFileSync(statePath, 'utf8'))
    if (latest.runId !== runId) return undefined
    const now = Date.now()
    const ageMs = Math.max(0, now - (latest.startedAt ?? now), ...[latest.fixturePid, latest.metroPid].filter(Boolean).map((pid) => parseElapsed(psField('etime', pid))))
    const ownerRunning = latest.chatId ? chatRunning(latest.chatId, latest.dataDir ?? dirname(resolveOwner().registryDir)) : null
    return { verdict: staleVerdict({ ageMs, idleMs: now - statSync(statePath).mtimeMs, ownerRunning }), ageMs, ownerRunning }
  } catch {
    return undefined
  }
}

/** The verify-manor-mobile folder of the checkout a listener runs from, found through its working directory. */
function ownerSkillDirOf(pid) {
  for (let dir = cwdOf(pid); dir && dir !== '/'; dir = dirname(dir)) {
    for (const candidate of [dir, join(dir, '.cursor/skills/verify-manor-mobile')]) {
      if (existsSync(join(candidate, 'control-manor-mobile.mjs'))) return candidate
    }
  }
  return undefined
}

/** Runs stopped for being stale during this launch, for its report. */
const stoppedStale = []

/** A process of this skill, of any checkout: the run marker, or the variables a run from before markers set. */
const ofThisSkill = (env) => env.includes(`${MARKER_VAR}=`) || env.includes('MANOR_MOBILE_VERIFY_PORT=') || env.includes('EXPO_PUBLIC_MANOR_WS=ws://') || env.includes('EXPO_PUBLIC_MANOR_DEV_SERVER=http://127.0.0.1')

/**
 * Stops the run behind a listener whose checkout was removed under it. Its state file and
 * its `cleanup` went with the checkout, so the processes themselves are all there is to go
 * on. The listener's group is stopped only when every member carries this skill's own
 * variables (a group that also holds anything else is left alone), never the caller's own
 * group, and never while the chat the run names has a turn running. All of it is asked
 * again before every signal. Answers the line for the report, or undefined when the
 * listener is not such a run or may not be stopped.
 */
async function stopOrphan(port, what, pid) {
  const cwd = cwdOf(pid)
  const group = Number(psField('pgid', pid))
  if (cwd === undefined || group === Number(psField('pgid', process.pid))) return undefined
  const chatId = new RegExp(`${OWNER_VAR}=([0-9a-f-]{36})`).exec(envOf(pid))?.[1]
  const judge = () => {
    const members = groupMembers(group)
    // Once the listener has exited the rest of its group still has to be this skill's alone.
    const here = cwdOf(pid)
    if (here !== undefined && (here !== cwd || !members.includes(pid))) return undefined
    if (!members.every((member) => ofThisSkill(envOf(member)))) return undefined
    // The run names its chat, not the data folder that chat lives in.
    const ownerRunning = chatId ? chatRunning(chatId, undefined) : null
    return staleVerdict({ ageMs: 0, idleMs: 0, ownerRunning, checkoutGone: !existsSync(cwd) })
  }
  const verdict = judge()
  if (verdict === undefined) return undefined
  const who = `${chatId ? `chat ${chatId.slice(0, 8)}, ` : ''}checkout ${cwd}, ${describeAge(parseElapsed(psField('etime', pid)))} old`
  await stopGroup(group, ofThisSkill, () => judge() !== undefined)
  for (let waited = 0; waited < 8_000 && portOwners(port).length > 0; waited += 250) await sleep(250)
  if (portOwners(port).length > 0) return undefined
  return `Stopped the stale verify run on ${what.toLowerCase()} port ${port} (${who}): ${staleReason(verdict)}. Its process group was stopped.`
}

/**
 * Runs another checkout's own `cleanup`, told which run it may stop: a replacement run in the
 * same checkout is left alone. Returns the last line it printed, for a refusal.
 */
function cleanupIn(ownerDir, runId, extra = []) {
  const cleanup = spawnSync(process.execPath, [join(ownerDir, 'control-manor-mobile.mjs'), 'cleanup', '--expect', runId, ...extra], { cwd: ownerDir, encoding: 'utf8', timeout: 60_000 })
  return (cleanup.stderr || cleanup.stdout || 'no output').trim().split('\n').at(-1)
}

/**
 * Why a port is held, and by whom, as `{ message, wait }`. A leftover run holds the fixed
 * ports until somebody cleans it up: when it is stale (over a day old, or its owning chat
 * has no running turn and nobody used it for 15 minutes) its own checkout's `cleanup` stops
 * it, which signals only the processes that run recorded, claimed or marked. A run whose checkout is gone is stale as well and has no
 * cleanup left, so its own group is stopped. A verify run that is not stale comes back with
 * `wait: true`, its listener `pid` and `who` it is, so launch waits for it; anything else is a
 * refusal with its owner named.
 * Returns undefined once the port is free.
 */
async function holderOrFree(port, what) {
  const listeners = portOwners(port)
  if (listeners.length === 0) return undefined
  const ownerDir = ownerSkillDirOf(listeners[0])
  const unknown = { message: `${what} port ${port} is already in use (pid ${listeners.join(', ')}) by a process that is not a verify-manor-mobile run Manor can identify. Manor does not touch it. Free the port by hand and retry.` }
  if (ownerDir === undefined) {
    const line = await stopOrphan(port, what, listeners[0])
    if (line === undefined) return unknown
    stoppedStale.push(line)
    console.error(line)
    return undefined
  }
  if (ownerDir === SKILL_DIR) return unknown
  let theirs
  try {
    theirs = JSON.parse(readFileSync(join(ownerDir, '.run/state.json'), 'utf8'))
  } catch {
    return unknown
  }
  // The listener must sit in a process group that run started and claimed.
  const group = Number(psField('pgid', listeners[0]))
  const leaders = [theirs.fixturePid, theirs.metroPid].filter((pid, at) => pid && (at === 0 ? theirs.claimedFixture : theirs.claimedMetro))
  if (!leaders.includes(group)) return unknown
  const statePath = join(ownerDir, '.run/state.json')
  const judged = runVerdict(statePath, theirs.runId)
  if (judged === undefined) return unknown
  const { verdict, ageMs, ownerRunning } = judged
  const who = `${theirs.chatId ? `chat ${theirs.chatId.slice(0, 8)}` : 'started by hand'}, checkout ${theirs.repoRoot ?? dirname(dirname(dirname(ownerDir)))}, ${describeAge(ageMs)} old`
  if (verdict === undefined) {
    const why = ownerRunning === true ? 'its owner has a turn running' : ownerRunning === false ? 'its owner used it in the last 15 minutes' : 'it is under a day old and names no chat to check'
    return { message: `${what} port ${port} is held by a verify run that is not stale (${who}): ${why}.`, wait: true, pid: listeners[0], who }
  }
  let failure
  if (theirs.runId) {
    failure = cleanupIn(ownerDir, theirs.runId)
  } else {
    // A run from before markers: only the group the listener sits in, and only while a member
    // still carries this skill's own variables. Its saved pids are not trusted beyond that.
    await stopGroup(group, ofThisSkill, () => runVerdict(statePath, theirs.runId)?.verdict !== undefined)
    try {
      const latest = JSON.parse(readFileSync(statePath, 'utf8'))
      for (const [pid, claimed, extra] of [['fixturePid', 'claimedFixture', []], ['metroPid', 'claimedMetro', ['metroPort']]]) {
        if (latest[pid] === group) for (const key of [pid, claimed, ...extra]) delete latest[key]
      }
      writeFileSync(statePath, JSON.stringify(latest, null, 2) + '\n')
    } catch { /* state already gone */ }
  }
  for (let waited = 0; waited < 8_000 && portOwners(port).length > 0; waited += 250) await sleep(250)
  if (portOwners(port).length > 0) {
    return { message: `${what} port ${port} is held by a stale verify run (${who}), but stopping it in ${ownerDir} did not free the port${failure ? `: ${failure}` : ''}.` }
  }
  const line = `Stopped the stale verify run on ${what.toLowerCase()} port ${port} (${who}): ${staleReason(verdict, ageMs, theirs.chatId)}. ${theirs.runId ? 'Its own cleanup ran' : 'Its process group was stopped'} in ${ownerDir}.`
  stoppedStale.push(line)
  console.error(line)
  return undefined
}

/** A fixed port must be free for this run: a stale leftover is cleared, anything else refuses with its owner named. */
async function assertPortFree(port, what) {
  const holder = await holderOrFree(port, what)
  if (holder !== undefined) fail(holder.message)
}

/** The exit-3 message once launch has waited STALL_MS without progress: `what` stood still, and what to do instead of stopping that run. */
const gaveUp = (what, who) =>
  `${what} (${who}), which should not happen. Do not stop that run and do not ask the user what to do: finish and report the work without screenshots, and say in the report that the phone verify run was stuck behind ${who}.`

/**
 * Before launch starts anything: waits until a fixed port is free, polling every 5 s. Only a
 * verify run that is not stale is waited for (a run started by an older copy of this script
 * holds no lease), as long as the port changes hands: the standstill clock restarts when its
 * listener pid changes, and the wait exits 3 after STALL_MS behind the same listener. Its line
 * is printed on the first try, on every new listener and otherwise at most once a minute. A
 * true refusal fails at once. Every poll marks `runId` in use, since waiting for the port at the
 * head of the queue is holding the lease; a refusal means the lease moved on, and the launch
 * fails before it starts anything and leaves the lease alone.
 */
async function waitForPort(port, what, runId) {
  const started = Date.now()
  let behind
  let stalledSince
  let reportedAt
  const stillHolds = () => {
    if (markUse(LEASE_PATH, runId)) return
    fail(`This launch lost the phone verify lease while it waited for ${what.toLowerCase()} port ${port}. Run \`launch\` again; it waits its turn.`)
  }
  for (;;) {
    // Checked before the probe, which may stop a stale run, and again before the launch goes on.
    stillHolds()
    const holder = await holderOrFree(port, what)
    stillHolds()
    if (holder === undefined) return
    if (!holder.wait) fail(holder.message)
    const changed = holder.pid !== behind
    if (changed) {
      behind = holder.pid
      stalledSince = Date.now()
    }
    const stalledMs = Date.now() - stalledSince
    if (stalledMs >= STALL_MS) fail(gaveUp(`The same run held ${what.toLowerCase()} port ${port} for ${describeAge(stalledMs)}`, holder.who), 3)
    if (changed || Date.now() - reportedAt >= 60_000) {
      reportedAt = Date.now()
      console.error(`${holder.message} Waited ${describeAge(Date.now() - started)}; launch keeps waiting while the port changes hands and gives up only when the same run holds it for ${describeAge(STALL_MS)}. That run is not stopped.`)
    }
    await sleep(Math.min(5000, STALL_MS - (Date.now() - stalledSince)))
  }
}

/**
 * The `blocked` hook of the lease wait, for a holder that is still alive. First the standing
 * stale rule on its own state file; then a holder nobody has driven for IDLE_MS, whether or
 * not its chat has a turn running. Either way its checkout's `cleanup` stops it (which also
 * frees the lease); a holder that is in use, or has a command running, is never touched.
 */
async function stopStaleHolder(holder) {
  const ownerDir = join(holder.checkout, '.cursor/skills/verify-manor-mobile')
  const judged = runVerdict(join(ownerDir, '.run/state.json'), holder.runId)
  if (judged?.verdict !== undefined) {
    cleanupIn(ownerDir, holder.runId)
    // Its cleanup may have found the owner back at work and left it alone.
    if (readLease(LEASE_PATH).holder?.runId !== holder.runId) {
      const line = `Stopped the stale verify run holding the phone verify lease (${describeHolder(holder)}): ${staleReason(judged.verdict, judged.ageMs, holder.chatId)}. Its own cleanup ran in ${ownerDir}.`
      stoppedStale.push(line)
      console.error(line)
      return
    }
  }
  const idle = holderIdleMs(holder)
  if (idle <= IDLE_MS) return
  cleanupIn(ownerDir, holder.runId, ['--idle'])
  // Its cleanup leaves a run alone that was driven again meanwhile.
  if (readLease(LEASE_PATH).holder?.runId === holder.runId) return
  const line = `Stopped the idle verify run holding the phone verify lease (${describeHolder(holder)}): not used for ${describeAge(idle)}. Its own cleanup ran in ${ownerDir}.`
  stoppedStale.push(line)
  console.error(line)
}

/**
 * Called first by every command that drives the simulator: only the run that holds the phone
 * verify lease may touch its screen, so anything else exits 3. Marks the run in use on the
 * lease now and again when this command exits, so a waiting launch measures its idle time
 * from the end of the last command. Also refreshes state.json's mtime, the idle clock of the
 * stale rule.
 */
function requireLease() {
  const { runId } = loadState()
  if (!runId || !markUse(LEASE_PATH, runId)) {
    const { holder } = readLease(LEASE_PATH)
    const held = holder ? `it is held by ${describeHolder(holder)}` : 'nobody holds it'
    fail(`This run does not hold the phone verify lease (${held}). The simulator screen belongs to another run. Run \`launch\`, which waits its turn.`, 3)
  }
  process.on('exit', () => {
    try { markUse(LEASE_PATH, runId) } catch { /* the command's own outcome is what counts */ }
  })
  const now = new Date()
  utimesSync(STATE_PATH, now, now)
}

function tailOf(path, lines = 15) {
  try {
    return readFileSync(path, 'utf8').split('\n').slice(-lines).join('\n')
  } catch {
    return '(no log)'
  }
}

// ---------------------------------------------------------------------------
// Dependencies. Per-chat worktrees have `node_modules` stripped when idle, so every
// piece the launcher needs is installed here from the lockfile, never changing it.
// ---------------------------------------------------------------------------

/** Where `tsx` lives for the fixture. Any workspace package that lists it works. */
function findTsx() {
  for (const dir of ['apps/server', 'packages/contracts']) {
    const bin = join(REPO_ROOT, dir, 'node_modules/.bin/tsx')
    if (existsSync(bin)) return bin
  }
  return ''
}

function mobileDepsInstalled() {
  return existsSync(join(REPO_ROOT, 'apps/mobile/node_modules/expo/package.json')) && Boolean(findTsx())
}

function skillDepsInstalled() {
  return existsSync(join(SKILL_DIR, 'node_modules/ws/index.js'))
}

function runInstall(command, args, cwd, label) {
  mkdirSync(RUN_DIR, { recursive: true })
  const log = join(RUN_DIR, 'install.log')
  console.error(`Installing ${label} (log: ${log})`)
  const res = spawnSync(command, args, { cwd, stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')] })
  if (res.status !== 0) {
    fail(`Installing ${label} failed (exit ${res.status ?? res.signal}). Last log lines:\n${tailOf(log, 20)}`)
  }
}

/**
 * Installs what the launcher needs when it is missing: the mobile app, its workspace
 * dependencies and `tsx` (pnpm, frozen lockfile), and the skill-local `ws` (npm ci).
 * A no-op in a checkout that already has them.
 */
function ensureDependencies() {
  if (!mobileDepsInstalled()) {
    runInstall(
      'pnpm',
      ['install', '--frozen-lockfile', '--filter', '@manor/mobile...'],
      REPO_ROOT,
      'mobile dependencies (pnpm install --frozen-lockfile --filter @manor/mobile...)',
    )
    if (!mobileDepsInstalled()) fail('Mobile dependencies are still missing after pnpm install. See .run/install.log')
  }
  if (!skillDepsInstalled()) {
    runInstall('npm', ['ci', '--no-audit', '--no-fund'], SKILL_DIR, 'skill dependencies (npm ci)')
    if (!skillDepsInstalled()) fail('Skill dependency `ws` is still missing after npm ci. See .run/install.log')
  }
}

async function startFixture() {
  const state = loadState()
  if (state.fixturePid && pidAlive(state.fixturePid)) return state.fixturePid
  await assertPortFree(FIXTURE_PORT, 'Fixture')
  mkdirSync(RUN_DIR, { recursive: true })
  const run = runIdentity()
  const logFd = openSync(join(RUN_DIR, 'fixture.log'), 'a')
  const [fixtureCmd, fixtureArgs] = lowPriority(findTsx(), [join(SKILL_DIR, 'fixture-server.mjs')])
  const child = spawn(fixtureCmd, fixtureArgs, {
    cwd: SKILL_DIR,
    env: {
      ...process.env,
      MANOR_MOBILE_VERIFY_PORT: String(FIXTURE_PORT),
      MANOR_MOBILE_VERIFY_HOST: '127.0.0.1',
      ...runMarks(run),
    },
    detached: true,
    stdio: ['ignore', logFd, logFd],
  })
  child.unref()
  saveState({ ...loadState(), fixturePid: child.pid, claimedFixture: true })
  return child.pid
}

async function waitForFixture() {
  for (let i = 0; i < 40; i += 1) {
    const probe = await wsProbe(FIXTURE_WS)
    if (probe.ok) return
    await sleep(250)
  }
  fail(`Fixture never opened ${FIXTURE_WS}. See .run/fixture.log`)
}

const METRO_LOG = join(RUN_DIR, 'metro.log')

/** Env that points the app at the fixture and keeps live Manor out, for Metro and for the native build alike. */
function fixtureAppEnv() {
  return {
    ...process.env,
    // The development override skips pairing. MANOR_MOBILE_VERIFY_PAIR=on leaves it
    // empty, so the app opens on the Connect screen and pairs with the fixture's link.
    EXPO_PUBLIC_MANOR_DEV_SERVER: PAIR_ON ? '' : FIXTURE_ORIGIN,
    EXPO_NO_DOTENV: '1',
    CI: '1',
  }
}

/**
 * Metro's own temp folder for verify runs, kept between them so a launch bundles from the
 * transform cache. Nothing outside these runs writes there: ordinary dev runs share the
 * default one, whose file map lists `.env.local`. Everything that changes how a file is
 * compiled is in the name, so such a change starts on an empty cache.
 */
function metroCacheDir() {
  const hash = createHash('sha256').update(JSON.stringify([FIXTURE_ORIGIN, PAIR_ON, process.version]))
  for (const file of ['pnpm-lock.yaml', 'apps/mobile/package.json', 'apps/mobile/app.json', 'apps/mobile/babel.config.js', 'apps/mobile/metro.config.js', 'apps/mobile/tsconfig.json', 'tsconfig.base.json']) {
    hash.update(`\0${file}\0`)
    if (existsSync(join(REPO_ROOT, file))) hash.update(readFileSync(join(REPO_ROOT, file)))
  }
  const parent = `${CACHE_DIR}-metro`
  const dir = join(parent, hash.digest('hex').slice(0, 16))
  // A folder no launch used for a week goes. The lease keeps this to one run at a time.
  for (const name of safeReaddir(parent)) {
    const other = join(parent, name)
    if (other !== dir && Date.now() - statSync(other).mtimeMs > METRO_CACHE_MAX_AGE_MS) rmSync(other, { recursive: true, force: true })
  }
  mkdirSync(dir, { recursive: true })
  utimesSync(dir, new Date(), new Date())
  return dir
}

async function startMetro() {
  const state = loadState()
  if (state.metroPid && pidAlive(state.metroPid)) return state.metroPid
  await assertPortFree(METRO_PORT, 'Metro')
  mkdirSync(RUN_DIR, { recursive: true })
  const run = runIdentity()
  const logFd = openSync(METRO_LOG, 'a')
  const [metroCmd, metroArgs] = lowPriority(
    'pnpm',
    // `--max-workers` keeps Metro from saturating all CPU cores in parallel.
    ['--filter', '@manor/mobile', 'exec', 'expo', 'start', '--dev-client', '--host', 'lan', '--port', String(METRO_PORT), '--max-workers', String(METRO_WORKERS), ...(CLEAR_METRO ? ['--clear'] : [])],
  )
  const child = spawn(
    metroCmd,
    metroArgs,
    {
      cwd: REPO_ROOT,
      env: { ...fixtureAppEnv(), ...runMarks(run), TMPDIR: metroCacheDir() },
      detached: true,
      stdio: ['ignore', logFd, logFd],
    },
  )
  child.unref()
  saveState({ ...loadState(), metroPid: child.pid, claimedMetro: true, metroPort: METRO_PORT })
  return child.pid
}

async function waitForMetro() {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${METRO_PORT}/status`)
      if ((await res.text()).includes('packager-status:running')) return
    } catch {
      /* not listening yet */
    }
    const pid = loadState().metroPid
    if (pid && !pidAlive(pid)) {
      fail(`Metro exited before it was ready. Last log lines:\n${tailOf(METRO_LOG)}`)
    }
    await sleep(500)
  }
  fail(`Metro did not become ready on ${METRO_PORT} within 120s. Last log lines:\n${tailOf(METRO_LOG)}`)
}

/**
 * Has Metro build the bundle the app is about to ask for, while the Simulator still boots.
 * The app's own request then finds it ready. Only a head start: when it fails, the app's
 * request reports the real error.
 */
async function prebuildBundle() {
  try {
    const manifest = await (await fetch(`http://127.0.0.1:${METRO_PORT}/`, { headers: { 'expo-platform': 'ios', accept: 'application/expo+json,application/json' } })).json()
    const url = new URL(manifest.launchAsset.url)
    url.hostname = '127.0.0.1'
    await (await fetch(url, { signal: AbortSignal.timeout(BUNDLE_TIMEOUT_MS) })).arrayBuffer()
  } catch (err) {
    console.error(`The bundle was not built ahead of the app (${err instanceof Error ? err.message : err}).`)
  }
}

// ---------------------------------------------------------------------------
// Simulator
// ---------------------------------------------------------------------------

/** Every Manor dev client already on disk, any simulator, newest first. Works while the device is shut down. */
function installedDevClients() {
  const found = []
  for (const udid of safeReaddir(SIMULATOR_DEVICES)) {
    const apps = join(SIMULATOR_DEVICES, udid, 'data/Containers/Bundle/Application')
    for (const id of safeReaddir(apps)) {
      const dir = join(apps, id)
      let meta = ''
      try {
        meta = readFileSync(join(dir, '.com.apple.mobile_container_manager.metadata.plist')).toString('latin1')
      } catch {
        continue
      }
      if (!meta.includes(BUNDLE_ID)) continue
      const app = safeReaddir(dir).find((name) => name.endsWith('.app'))
      if (app) found.push({ udid, path: join(dir, app), mtime: statSync(join(dir, app)).mtimeMs })
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime)
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * This run's own device, `Manor Verify` unless `MANOR_MOBILE_VERIFY_SIMULATOR` names another.
 * Created on the newest iOS runtime as its newest iPhone Pro when this Mac does not have it yet.
 */
function dedicatedSimulator() {
  const raw = JSON.parse(simctl('list', 'devices', 'available', '-j')).devices
  const named = Object.entries(raw).flatMap(([runtime, devices]) =>
    devices.filter((device) => device.name === SIMULATOR_NAME && device.isAvailable !== false).map((device) => ({ ...device, runtime })),
  )
  const existing = named.find((device) => device.state === 'Booted') ?? named.sort((a, b) => b.runtime.localeCompare(a.runtime, undefined, { numeric: true }))[0]
  if (existing) return existing.udid
  const [choice] = JSON.parse(simctl('list', 'runtimes', 'available', '-j')).runtimes
    .filter((runtime) => runtime.platform === 'iOS' && runtime.isAvailable !== false)
    .flatMap((runtime) => (runtime.supportedDeviceTypes ?? []).map((type) => ({ runtime, type, generation: Number(/^iPhone (\d+) Pro$/.exec(type.name)?.[1]) })))
    .filter(({ generation }) => generation)
    .sort((a, b) => b.runtime.version.localeCompare(a.runtime.version, undefined, { numeric: true }) || b.generation - a.generation)
  if (!choice) fail(`No installed iOS Simulator runtime offers an iPhone Pro to create "${SIMULATOR_NAME}" with. Add one in Xcode > Settings > Components.`)
  const udid = simctl('create', SIMULATOR_NAME, choice.type.identifier, choice.runtime.identifier).trim()
  console.error(`Created simulator ${SIMULATOR_NAME} (${choice.type.name}, iOS ${choice.runtime.version}, ${udid}).`)
  return udid
}

/**
 * Makes this run the one that shuts `Manor Verify` down, booted or not yet. Only verify runs boot
 * that device, so one found booted was left behind by a run that is gone. Called once the lease
 * and the ports are ours, before anything slow, so a launch that fails or is killed on the way
 * leaves no booted device without an owner. A device named by MANOR_MOBILE_VERIFY_SIMULATOR may
 * be the user's own, so that one is claimed only by the run that boots it.
 */
function claimDedicatedSimulator(udid) {
  if (SIMULATOR_NAME === DEDICATED_NAME) saveState({ ...loadState(), simulatorUdid: udid, claimedSimulator: true })
}

/** Boots this run's own device headlessly beside whatever else is booted, which it leaves alone. */
async function bootSimulator(udid = dedicatedSimulator()) {
  const state = loadState()
  if (bootedUdid({ only: udid })) {
    // Ours to shut down when `launch` claimed it (see claimDedicatedSimulator) or this run booted it.
    const ours = Boolean(state.claimedSimulator) && state.simulatorUdid === udid
    saveState({ ...state, simulatorUdid: udid, claimedSimulator: ours })
    return udid
  }
  try {
    simctl('boot', udid)
  } catch {
    // already booting; bootstatus below waits either way
  }
  try {
    await promisify(execFile)('xcrun', ['simctl', 'bootstatus', udid], { timeout: 180_000 })
  } catch {
    // fall through to the state poll, which names the failure
  }
  if (bootedUdid({ only: udid })) {
    saveState({ ...loadState(), simulatorUdid: udid, claimedSimulator: true })
    return udid
  }
  fail(`Simulator ${SIMULATOR_NAME} (${udid}) did not boot.`)
}

// ---------------------------------------------------------------------------
// Dev client. An Xcode 27 build without a scene manifest stops at launch with SIGTRAP
// ("UIScene life cycle is required for apps built with this SDK"). apps/mobile now adopts
// the scene lifecycle, so only a dev client built before that needs the workaround: a
// copy whose recorded SDK is lowered and re-signed.
// ---------------------------------------------------------------------------

function recordedSdk(binary) {
  try {
    const out = execFileSync('xcrun', ['vtool', '-show-build', binary], { encoding: 'utf8' })
    return Number(/sdk (\d+)/.exec(out)?.[1] ?? 0)
  } catch {
    return 0
  }
}

function adoptsSceneLifecycle(appPath) {
  try {
    execFileSync('plutil', ['-extract', 'UIApplicationSceneManifest', 'xml1', '-o', '-', join(appPath, 'Info.plist')], {
      stdio: 'ignore',
    })
    return true
  } catch {
    return false
  }
}

/** True when the build records an SDK that demands a UIScene delegate and has none. */
function needsSdkPatch(appPath) {
  return recordedSdk(join(appPath, 'Manor')) >= 27 && !adoptsSceneLifecycle(appPath)
}

/** Copies the app into `.run` with the lowered SDK, re-signed. Returns the copy's path. */
function patchedCopy(appPath) {
  const dest = join(RUN_DIR, 'devclient/Manor.app')
  rmSync(dirname(dest), { recursive: true, force: true })
  mkdirSync(dirname(dest), { recursive: true })
  execFileSync('ditto', [appPath, dest])
  const dylibs = []
  for (const name of ['Manor', 'Manor.debug.dylib']) {
    const file = join(dest, name)
    if (!existsSync(file)) continue
    execFileSync('xcrun', ['vtool', '-set-build-version', 'iossim', '16.4', '26.4', '-replace', '-output', `${file}.patched`, file], {
      stdio: 'ignore',
    })
    renameSync(`${file}.patched`, file)
    if (name.endsWith('.dylib')) dylibs.push(file)
  }
  for (const file of [...dylibs, dest]) execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'ignore' })
  return dest
}

function installedAppPath(udid) {
  try {
    return simctl('get_app_container', udid, BUNDLE_ID, 'app').trim()
  } catch {
    return ''
  }
}

function runBuildStep(command, args, { cwd, env, log, label, timeout = 30 * 60_000 }) {
  mkdirSync(RUN_DIR, { recursive: true })
  const [wrappedCmd, wrappedArgs] = lowPriority(command, args)
  const fd = openSync(log, 'a')
  const res = spawnSync(wrappedCmd, wrappedArgs, {
    cwd,
    env,
    stdio: ['ignore', fd, fd],
    timeout,
  })
  if (res.status !== 0) {
    fail(`${label} failed (exit ${res.status ?? res.signal}). Last log lines:\n${tailOf(log, 25)}`)
  }
}

/**
 * Builds the iOS Simulator dev client headlessly at low priority
 * without booting the simulator or opening Simulator.app. Uses `expo prebuild`, `pod install`
 * and `xcodebuild -jobs <XCODE_JOBS>`, then stores the resulting `Manor.app` in `CACHE_DIR`
 * indexed by the native fingerprint.
 */
function buildDevClient(udid, run, { sourceHash, reason = 'native inputs changed' }) {
  const log = join(RUN_DIR, 'build.log')
  const mobileDir = join(REPO_ROOT, 'apps/mobile')
  const iosDir = join(mobileDir, 'ios')
  const derivedData = join(iosDir, 'build')
  const buildEnv = {
    ...fixtureAppEnv(),
    ...runMarks(run),
    // CocoaPods stops in `pod install` without a UTF-8 locale, and a Session shell sets none.
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
  }
  console.error(`Building the Manor dev client headlessly at low priority (${reason}, jobs=${XCODE_JOBS}, log: ${log}).`)

  // Never `--clean`: that wipes signing settings somebody made by hand in Xcode. An `ios/`
  // this script generated is prebuilt again, on top of itself, once the inputs it was
  // generated from changed; one made by hand has no mark and is built as it stands.
  const markPath = join(iosDir, PREBUILD_MARK)
  const generatedFrom = existsSync(markPath) ? readFileSync(markPath, 'utf8').trim() : undefined
  const missing = !existsSync(join(iosDir, 'Podfile')) || !existsSync(join(iosDir, 'Manor.xcodeproj'))
  const needsPrebuild = missing || (generatedFrom !== undefined && generatedFrom !== sourceHash)
  if (needsPrebuild) {
    runBuildStep('pnpm', ['--filter', '@manor/mobile', 'exec', 'expo', 'prebuild', '--platform', 'ios', '--no-install'], {
      cwd: REPO_ROOT,
      env: buildEnv,
      log,
      label: 'Expo iOS prebuild',
      timeout: 10 * 60_000,
    })
    writeFileSync(markPath, `${sourceHash}\n`)
  }

  // Always: an edited Podfile leaves both lock files equal, and half a minute is nothing beside the build.
  runBuildStep('pod', ['install'], {
    cwd: iosDir,
    env: buildEnv,
    log,
    label: 'CocoaPods install',
    timeout: 15 * 60_000,
  })

  runBuildStep(
    'xcodebuild',
    [
      '-workspace', join(iosDir, 'Manor.xcworkspace'),
      '-scheme', 'Manor',
      '-configuration', 'Debug',
      '-sdk', 'iphonesimulator',
      '-destination', `id=${udid}`,
      '-derivedDataPath', derivedData,
      '-jobs', String(XCODE_JOBS),
      'build',
    ],
    {
      cwd: iosDir,
      env: buildEnv,
      log,
      label: 'Xcode simulator build',
      timeout: 30 * 60_000,
    },
  )

  const builtApp = join(derivedData, 'Build/Products/Debug-iphonesimulator/Manor.app')
  if (!existsSync(builtApp)) {
    fail(`Xcode build succeeded but ${builtApp} was not found. Last log lines:\n${tailOf(log, 25)}`)
  }
  const postFingerprint = computeNativeFingerprint(REPO_ROOT)
  const saved = saveCachedApp(CACHE_DIR, builtApp, postFingerprint)
  return { status: 'built', appPath: saved.appPath, fingerprint: saved.meta }
}

/**
 * Decides before booting the simulator whether the dev client can be reused from the device
 * or the shared native cache, or must be built. Keeping the build before `bootSimulator()`
 * avoids holding a booted simulator in RAM/CPU while Xcode compiles.
 */
function prepareDevClient(udid, run, { forceRebuild = FORCE_REBUILD } = {}) {
  const current = computeNativeFingerprint(REPO_ROOT)
  if (!forceRebuild) {
    const installed = installedDevClients().find((client) => client.udid === udid)
    if (installed && !needsSdkPatch(installed.path)) {
      const recorded = readInstalledRecord(CACHE_DIR, udid)
      const mtime = appBinaryMtimeMs(installed.path)
      if (recorded && fingerprintMatches(recorded, current) && recorded.appMtimeMs === mtime) {
        return { status: 'reused-installed', appPath: installed.path, fingerprint: recorded }
      }
    }
    const cached = findCachedApp(CACHE_DIR, current)
    if (cached && !needsSdkPatch(cached.appPath)) {
      console.error(`Reusing cached Manor dev client (${current.sourceHash.slice(0, 8)}).`)
      return { status: 'from-cache', appPath: cached.appPath, fingerprint: cached.meta }
    }
  }
  const reason = forceRebuild ? 'forced via --rebuild' : 'no cached build matches current native inputs'
  return buildDevClient(udid, run, { sourceHash: current.sourceHash, reason })
}

/** Installs the prepared dev client onto the now-booted simulator when it is not already in place. */
function installPreparedDevClient(udid, prepared) {
  if (prepared.status === 'reused-installed') {
    const live = installedAppPath(udid)
    if (live && !needsSdkPatch(live)) return
  }
  let toInstall = prepared.appPath
  if (needsSdkPatch(toInstall)) {
    console.error('Applying the Xcode 27 UIScene workaround (lowered SDK, re-signed copy).')
    toInstall = patchedCopy(toInstall)
  }
  simctl('install', udid, toInstall)
  const live = installedAppPath(udid)
  if (!live) fail(`Installing the Manor dev client on ${udid} did not leave an app container.`)
  writeInstalledRecord(CACHE_DIR, udid, {
    sourceHash: prepared.fingerprint.sourceHash,
    iosHash: prepared.fingerprint.iosHash ?? null,
    appMtimeMs: appBinaryMtimeMs(live),
    installedAt: Date.now(),
  })
}

function launchApp(udid) {
  try {
    // The dev client opens the fixture bundle directly instead of its server picker. A
    // running app would keep the bundle it loaded earlier, so it restarts on this one.
    // The last two settings keep the dev client's own floating button and onboarding sheet
    // off the screen, where they cover the header and catch its taps.
    simctl('launch', '--terminate-running-process', udid, BUNDLE_ID, '--initialUrl', `http://127.0.0.1:${METRO_PORT}`,
      '-EXDevMenuShowFloatingActionButton', 'NO', '-EXDevMenuIsOnboardingFinished', 'YES')
  } catch (err) {
    fail(`Could not launch ${BUNDLE_ID} on ${udid}. ${err instanceof Error ? err.message : err}`)
  }
}

/**
 * Launches the app and returns only once it has rendered: Metro reports the iOS bundle,
 * then (with Maestro) the first screen is visible. A cold bundle takes about 35s; a
 * screenshot before that shows the splash.
 */
async function launchAndWait(udid, { settled }) {
  const offset = existsSync(METRO_LOG) ? statSync(METRO_LOG).size : 0
  launchApp(udid)
  const deadline = Date.now() + BUNDLE_TIMEOUT_MS
  for (;;) {
    // Metro colours its lines when FORCE_COLOR is inherited, which splits "iOS Bundled 35ms" with escape codes.
    const fresh = (existsSync(METRO_LOG) ? readFileSync(METRO_LOG).subarray(offset).toString('utf8') : '').replace(/\x1b\[[0-9;]*m/g, '')
    if (/iOS Bundled \d+ms/.test(fresh)) break
    if (/Metro error|SyntaxError|Unable to resolve/.test(fresh)) {
      fail(`Metro could not build the iOS bundle. Last log lines:\n${tailOf(METRO_LOG, 25)}`)
    }
    if (Date.now() > deadline) {
      fail(
        `The app did not request the iOS bundle within ${BUNDLE_TIMEOUT_MS / 1000}s (raise MANOR_MOBILE_VERIFY_BUNDLE_TIMEOUT_MS). Last Metro log lines:\n${tailOf(METRO_LOG)}`,
      )
    }
    await sleep(500)
  }
  stage('bundle')
  await waitForFirstScreen({ settled })
  stage('firstScreen')
}

/**
 * A fresh simulator puts the notification permission alert and the dev client's onboarding
 * sheet (then its dev menu) over the first screen, which would end up in every screenshot.
 * Each Maestro pass dismisses whichever is up, waits for the ready label, then dismisses and
 * asserts once more, because the alert can arrive a moment after the first render.
 *
 * Maestro looks about 7s for each overlay that is not there, 40s in all. A `settled` device,
 * whose dev client an earlier run already launched, answered them for good, so there one
 * short flow asserts the ready label and that no overlay stands over it. When it does not
 * hold, the full pass follows.
 */
async function waitForFirstScreen({ settled }) {
  const dismiss = (label, when = label) => [
    '- runFlow:',
    '    when:',
    `      visible: "${when}"`,
    '    commands:',
    `      - tapOn: "${label}"`,
  ]
  const overlays = [
    ...dismiss('Allow'),
    ...dismiss('Continue'),
    // Continuing the onboarding opens the dev menu; "Go home" only exists in that sheet.
    ...dismiss('Close', 'Go home'),
  ]
  const ready = (timeout) => [
    '- extendedWaitUntil:',
    `    visible: "${escapeYaml(READY_LABEL)}"`,
    `    timeout: ${timeout}`,
  ]
  const deadline = Date.now() + RENDER_TIMEOUT_MS
  let lastOutput = ''
  let quick = settled
  while (Date.now() < deadline) {
    const steps = quick ? [...ready(30_000), '- assertNotVisible: "Allow|Continue|Go home"'] : [...overlays, ...ready(4000), ...overlays, ...ready(4000)]
    quick = false
    const outcome = await maestro('run', { yaml: flowOf(steps.join('\n')) })
    if (!outcome.isError) return
    lastOutput = outcome.text
  }
  if (lastOutput) console.error(`Last Maestro output:\n${lastOutput}`)
  fail(
    `The app loaded its bundle but "${READY_LABEL}" was not visible within ${RENDER_TIMEOUT_MS / 1000}s (MANOR_MOBILE_VERIFY_RENDER_TIMEOUT_MS). Take a screenshot to see what it shows; check .run/metro.log for a red screen.`,
  )
}

async function cmdLaunch() {
  assertSafeWs()
  if (!isDarwin() || !hasXcode()) fail(MAC_BLOCKER, 2)
  // Two chats can share one checkout and so one state file: a live run of another chat is not
  // joined, and a dead one's state is removed so this launch gets an identity of its own.
  const saved = loadState()
  const mine = resolveOwner().chatId
  if (saved.chatId && mine && saved.chatId !== mine) {
    if (pidAlive(saved.fixturePid) || pidAlive(saved.metroPid)) {
      fail(`This checkout's phone verify run belongs to chat ${saved.chatId.slice(0, 8)} and is still running; launch does not join or stop it. Do not ask the user what to do: finish and report the work without screenshots, and say in the report that the phone verify run was busy.`, 3)
    }
    unlinkSync(STATE_PATH)
  }
  const { runId, chatId } = runIdentity()
  if (!runId) fail('This checkout still has a live verify run from before run markers. Run `control-manor-mobile.mjs cleanup` first, then launch again.')
  // Queues behind the run that holds the simulator and the fixed ports; that run is never stopped while it is in use.
  const lease = await waitForLease(LEASE_PATH, { runId, checkout: REPO_ROOT, chatId }, {
    stallMs: STALL_MS,
    onWait: ({ holder, position, waitedMs }) =>
      console.error(`launch waits for the phone verify lease, place ${position} in the queue, held by ${describeHolder(holder)}. Waited ${describeAge(waitedMs)}; launch keeps waiting while the queue moves or the run in front is being used, and gives up only after ${describeAge(STALL_MS)} without any of that. That run is not stopped.`),
    blocked: stopStaleHolder,
  })
  stage('queue')
  if (lease.timedOut) fail(gaveUp(`The run in front neither used the phone verify simulator nor gave it up for ${describeAge(lease.stalledMs)}`, describeHolder(lease.holder)), 3)
  // In use from here: a waiting launch never stops a run while this launcher runs. Refused when
  // this launch joined its own run while a cleanup hands that run over; it fails before the exit
  // hook below exists, so it neither releases nor marks the lease under that cleanup. Not exit
  // 3: the handover takes seconds, and the next launch simply queues.
  if (!markUse(LEASE_PATH, runId)) {
    fail('This checkout\'s phone verify run is being handed to a waiting run after it sat idle. Run `launch` again in a few seconds; it waits its turn.')
  }
  armIdleWatch(runId)
  let reclaimedLease
  if (lease.reclaimed) {
    const why = lease.reclaimed.reason === 'checkout-gone' ? 'its checkout no longer exists' : 'its processes are gone'
    reclaimedLease = `Took over the phone verify lease from a run that left it (${describeHolder(lease.reclaimed.holder)}): ${why}.`
    console.error(reclaimedLease)
  }
  // A run starting afresh is as old as this moment, not as the launch that once queued for it.
  const ours = loadState()
  const freshRun = !pidAlive(ours.fixturePid) && !pidAlive(ours.metroPid)
  let launchComplete = false
  // A launch that ends with nothing running (or fails mid-start on a fresh run) must not hold
  // up the queue or leave a booted simulator/Metro/Maestro idling for 10 minutes.
  process.on('exit', () => {
    try {
      // A lease that moved on is the next run's, and one in a handover is that cleanup's to release.
      if (!markUse(LEASE_PATH, runId)) return
      const state = loadState()
      if ((freshRun && !launchComplete) || (!pidAlive(state.fixturePid) && !pidAlive(state.metroPid))) {
        teardownRunResources(state, { shutdownSimulator: true })
        if (existsSync(STATE_PATH)) unlinkSync(STATE_PATH)
        release(LEASE_PATH, runId)
      }
    } catch { /* once this launcher is gone, the next in line takes over a lease nothing keeps alive */ }
  })
  if (freshRun) saveState({ ...ours, startedAt: Date.now() })
  // Before anything slow: a stale run from another checkout may hold the fixed ports.
  if (!pidAlive(ours.fixturePid)) await waitForPort(FIXTURE_PORT, 'Fixture', runId)
  if (!pidAlive(ours.metroPid)) await waitForPort(METRO_PORT, 'Metro', runId)
  stage('ports')
  const udid = dedicatedSimulator()
  claimDedicatedSimulator(udid)
  requireMaestro()
  ensureDependencies()
  stage('install')
  const run = runIdentity()
  // Build headlessly while the simulator is still shut down so Xcode and CoreSimulator do not fight for RAM and CPU.
  const prepared = prepareDevClient(udid, run, { forceRebuild: FORCE_REBUILD })
  stage('devClient')
  // If this run already had Metro running (re-launch after a JS edit), restart Metro cleanly so CI=1 serves the new JS.
  if (!freshRun && pidAlive(ours.metroPid)) {
    await restartMetroOnly(runId)
  }
  holdWith(runId, await startFixture())
  await waitForFixture()
  stage('fixture')
  // Metro and the bundle take as long as the boot, so they run beside it.
  holdWith(runId, await startMetro())
  const bundle = waitForMetro().then(prebuildBundle)
  await bootSimulator(udid)
  stage('boot')
  installPreparedDevClient(udid, prepared)
  stage('appInstall')
  // Its first call installs the XCTest driver, which the first screen check would wait for.
  void maestro('inspect_screen')
  await bundle
  stage('metro')
  await launchAndWait(udid, { settled: prepared.status === 'reused-installed' })
  launchComplete = true
  console.log(JSON.stringify({
    ok: true,
    fixture: FIXTURE_WS,
    udid,
    bundleId: BUNDLE_ID,
    devClient: prepared.status,
    nativeFingerprint: prepared.fingerprint.sourceHash,
    lowPriority: LOW_PRIORITY,
    stagesMs,
    ...(PAIR_ON ? { pairingLink: FIXTURE_PAIRING_LINK } : {}),
    ...(stoppedStale.length === 0 ? {} : { stoppedStale }),
    ...(reclaimedLease ? { reclaimedLease } : {}),
  }, null, 2))
}

/** Stops only this run's Metro process so a JS-only refresh gets a fresh bundle without rebooting the simulator. */
async function restartMetroOnly(runId) {
  const state = loadState()
  if (state.metroPid && state.claimedMetro) {
    killClaimed(state.metroPid, state.claimedMetro, state.runId)
    for (let waited = 0; waited < 5_000 && portOwners(METRO_PORT).length > 0; waited += 150) await sleep(150)
    const { metroPid, claimedMetro, metroPort, ...rest } = loadState()
    saveState(rest)
  }
  await waitForPort(METRO_PORT, 'Metro', runId)
}

/**
 * Refreshes JavaScript only on an already-running verify session: checks that native inputs
 * have not changed, restarts Metro cleanly, and relaunches the app without rebooting the
 * Simulator. Falls back to a full rebuild/install if native inputs changed.
 */
async function cmdRefresh() {
  requireLease()
  assertSafeWs()
  if (!isDarwin() || !hasXcode()) fail(MAC_BLOCKER, 2)
  const state = loadState()
  const udid = bootedUdid()
  if (!udid) fail('No booted simulator. Run `launch` first.')
  const prepared = prepareDevClient(udid, state, { forceRebuild: FORCE_REBUILD })
  if (prepared.status !== 'reused-installed') installPreparedDevClient(udid, prepared)
  stage('devClient')
  await restartMetroOnly(state.runId)
  holdWith(state.runId, await startMetro())
  await waitForMetro()
  stage('metro')
  await launchAndWait(udid, { settled: prepared.status === 'reused-installed' })
  console.log(JSON.stringify({
    ok: true,
    refreshed: true,
    udid,
    devClient: prepared.status,
    nativeFingerprint: prepared.fingerprint.sourceHash,
    stagesMs,
  }, null, 2))
}

/**
 * Starts the detached idle watch of this run unless one already runs: it is what shuts the
 * simulator down when no Session is left to call `cleanup`. It outlives the launcher like the
 * fixture and Metro do, takes no part in the lease, and ends by itself once the run is gone.
 */
function armIdleWatch(runId) {
  const state = loadState()
  if (state.idleWatch && alive(state.idleWatch)) return
  const child = spawn(process.execPath, [join(SKILL_DIR, 'control-manor-mobile.mjs'), 'idle-watch', '--run', runId], {
    cwd: SKILL_DIR,
    // The watcher starts in another folder, so it gets the lease path as launch resolved it.
    env: { ...process.env, MANOR_MOBILE_VERIFY_LEASE: LEASE_PATH },
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  const idleWatch = { pid: child.pid, start: processStart(child.pid) }
  saveState({ ...loadState(), idleWatch })
}

/**
 * The idle watch: sleeps until the run could be idle for SHUTDOWN_IDLE_MS, then asks the run's own
 * `cleanup --idle-after` to stop it. Everything is decided by the lease (see idleWatchVerdict) and
 * again, atomically, inside that cleanup, so a run driven meanwhile or a launch queued meanwhile
 * keeps its simulator. Ends once this checkout's run is no longer the one it watches, which it
 * notices within WATCH_MAX_SLEEP_MS, also when the checkout was removed.
 */
async function cmdIdleWatch() {
  const runId = flag('--run')
  // A state file caught mid-write reads as still ours; the next look settles it.
  const watching = () => { try { return loadState().runId === runId } catch { return true } }
  while (runId && watching()) {
    let state = {}
    try { state = loadState() } catch { /* mid-write */ }
    const ownerRunning = state.chatId ? chatRunning(state.chatId, state.dataDir) : null
    const verdict = idleWatchVerdict(readLease(LEASE_PATH), runId, SHUTDOWN_IDLE_MS, {
      ownerRunning,
      ownerDoneGraceMs: OWNER_DONE_GRACE_MS,
    })
    if (verdict.action === 'stop') return
    if (verdict.action === 'shutdown') {
      const extra = verdict.reason === 'owner-done'
        ? ['--idle', '--owner-done', '--idle-after', String(OWNER_DONE_GRACE_MS)]
        : ['--idle', '--idle-after', String(SHUTDOWN_IDLE_MS)]
      cleanupIn(SKILL_DIR, runId, extra)
      if (!watching() || idleWatchVerdict(readLease(LEASE_PATH), runId, SHUTDOWN_IDLE_MS).action === 'stop') return
      // A cleanup that left the run alone (driven again, or a queue appeared) is asked again after a pause.
      await sleep(5000)
      continue
    }
    const maxSleep = state.chatId ? WATCH_OWNER_POLL_MS : WATCH_MAX_SLEEP_MS
    await sleep(Math.min(verdict.ms, maxSleep))
  }
}

/** Records a process launch just started on the lease, so the run keeps it after the launcher exits. */
function holdWith(runId, pid) {
  if (!addPids(LEASE_PATH, runId, [pid])) {
    fail(`This launch no longer holds the phone verify lease (${describeHolder(readLease(LEASE_PATH).holder)}). Run \`control-manor-mobile.mjs cleanup\`, then launch again.`)
  }
}

async function cmdDoctor() {
  const state = loadState()
  const lease = readLease(LEASE_PATH)
  const report = {
    platform: process.platform,
    xcode: hasXcode(),
    fixtureWs: FIXTURE_WS,
    fixturePid: state.fixturePid ?? null,
    fixtureAlive: pidAlive(state.fixturePid),
    fixtureOpen: false,
    live43179Http: await live43179(),
    simulatorUdid: isDarwin() && hasXcode() ? bootedUdid() : '',
    appInstalled: false,
    metroPid: state.metroPid ?? null,
    metroAlive: pidAlive(state.metroPid),
    mobileDepsInstalled: mobileDepsInstalled(),
    skillDepsInstalled: skillDepsInstalled(),
    maestro: maestroBin() || null,
    javaHome: javaHome() || null,
    lowPriority: LOW_PRIORITY,
    nativeFingerprint: computeNativeFingerprint(REPO_ROOT).sourceHash,
    devClientCached: Boolean(findCachedApp(CACHE_DIR, computeNativeFingerprint(REPO_ROOT))),
    lease: {
      path: LEASE_PATH,
      holder: lease.holder ? describeHolder(lease.holder) : null,
      ours: Boolean(state.runId) && lease.holder?.runId === state.runId,
      waiting: lease.waiters.length,
      idleMinutes: lease.holder ? Math.floor(holderIdleMs(lease.holder) / 60_000) : null,
    },
    blocker: null,
  }
  if (!isDarwin() || !hasXcode()) {
    report.blocker = MAC_BLOCKER
    console.log(JSON.stringify(report, null, 2))
    fail(MAC_BLOCKER, 2)
  }
  assertSafeWs()
  const probe = await wsProbe(FIXTURE_WS)
  report.fixtureOpen = probe.ok
  report.appInstalled = Boolean(report.simulatorUdid) && appInstalled(report.simulatorUdid)
  console.log(JSON.stringify(report, null, 2))
  if (report.live43179Http === 200) {
    console.error('Note: live43179Http 200 is normal. Do not drive that port or its websocket.')
  }
  if (!report.fixtureOpen) fail('Doctor failed: fixture websocket is not open')
  if (!report.simulatorUdid) fail('Doctor failed: no booted iOS Simulator')
  if (!report.appInstalled) fail('Doctor failed: Manor custom dev client is not installed on the booted simulator')
}

/** Maestro is rarely on PATH inside a Session shell; its installer puts it in ~/.maestro/bin. */
function maestroBin() {
  try {
    const found = execFileSync('which', ['maestro'], { encoding: 'utf8' }).trim()
    if (found) return found
  } catch {
    /* not on PATH */
  }
  const known = [join(homedir(), '.maestro/bin/maestro'), '/opt/homebrew/bin/maestro', '/usr/local/bin/maestro']
  return known.find((bin) => existsSync(bin)) ?? ''
}

/** Maestro needs a JDK, and Homebrew's openjdk is keg-only so it is never on PATH. */
function javaHome() {
  const candidates = [
    process.env.JAVA_HOME,
    '/opt/homebrew/opt/openjdk@21',
    '/opt/homebrew/opt/openjdk',
    '/usr/local/opt/openjdk@21',
    '/usr/local/opt/openjdk',
  ]
  const found = candidates.find((home) => home && existsSync(join(home, 'bin/java')))
  if (found) return found
  try {
    return execFileSync('/usr/libexec/java_home', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

function maestroEnv() {
  const home = javaHome()
  const path = [home && join(home, 'bin'), join(homedir(), '.maestro/bin'), process.env.PATH].filter(Boolean).join(':')
  const state = loadState()
  return { ...process.env, MAESTRO_CLI_NO_ANALYTICS: '1', ...(home ? { JAVA_HOME: home } : {}), PATH: path, ...runMarks(state) }
}

/** Exits with an install hint when Maestro or its JDK is missing. Returns the Maestro binary. */
function requireMaestro() {
  const bin = maestroBin()
  if (!bin) {
    fail(
      'Maestro was not found on PATH or in ~/.maestro/bin. Install it on the Mac (https://maestro.mobile.dev) then retry. Do not substitute Expo web.',
    )
  }
  if (!javaHome()) {
    fail('Maestro needs a JDK and none was found. Run: brew install openjdk@21 (it lands in /opt/homebrew/opt/openjdk@21).')
  }
  return bin
}

/** A flow file: the steps as given, under this app's header unless they bring their own. */
const flowOf = (steps) => /^---\s*$/m.test(steps) ? steps : `appId: ${BUNDLE_ID}\n---\n${steps}\n`

/** The resident Maestro of this run, started when it is not up yet. Hidden command: `launch` and the drive commands spawn it. */
async function cmdMaestroDriver() {
  const runId = flag('--run')
  const [command, args] = lowPriority(requireMaestro(), ['mcp', '--no-viewer'])
  serveDriver({
    socket: driverSocket(runId),
    command,
    args,
    env: maestroEnv(),
    cwd: REPO_ROOT,
    stillOurs: () => readLease(LEASE_PATH).holder?.runId === runId,
  })
}

async function ensureDriver() {
  const { runId } = loadState()
  const socket = driverSocket(runId)
  const answers = () => new Promise((settle) => {
    const probe = createConnection(socket, () => { probe.destroy(); settle(true) })
    probe.on('error', () => settle(false))
  })
  if (await answers()) return socket
  // A driver that was killed leaves its socket file behind.
  rmSync(socket, { force: true })
  requireMaestro()
  const logFd = openSync(join(RUN_DIR, 'maestro.log'), 'a')
  const child = spawn(process.execPath, [join(SKILL_DIR, 'control-manor-mobile.mjs'), 'maestro-driver', '--run', runId], {
    cwd: SKILL_DIR,
    env: { ...maestroEnv(), MANOR_MOBILE_VERIFY_LEASE: LEASE_PATH },
    detached: true,
    stdio: ['ignore', logFd, logFd],
  })
  child.unref()
  for (let waited = 0; waited < 60_000; waited += 100) {
    if (await answers()) return socket
    if (child.exitCode !== null) break
    await sleep(100)
  }
  fail(`Maestro did not start. Last log lines:\n${tailOf(join(RUN_DIR, 'maestro.log'))}`)
}

/** One Maestro tool call on this run's own simulator; without its udid Maestro may pick a connected iPhone. */
async function maestro(name, args = {}) {
  const udid = bootedUdid()
  if (!udid) fail('No booted simulator')
  try {
    return await callDriver(await ensureDriver(), { name, arguments: { device_id: udid, ...args } }, MAESTRO_TIMEOUT_MS)
  } catch (err) {
    return { isError: true, text: `${err instanceof Error ? err.message : err}. See .run/maestro.log` }
  }
}

async function screenNow() {
  const { text, isError } = await maestro('inspect_screen')
  if (isError) fail(`The screen could not be read. ${text}`)
  return JSON.parse(text)
}

/** Runs a flow, then prints the screen it ended on, so the next step needs no `snapshot` first. */
async function drive(steps) {
  const outcome = await maestro('run', { yaml: flowOf(steps) })
  if (outcome.isError) console.error(outcome.text)
  console.log(compactScreen(await screenNow()))
  // Set, not exit: a long screen on a pipe is still being written.
  if (outcome.isError) process.exitCode = 1
}

/** Several steps in one command: Maestro flow steps from stdin or `--flow <file>`. */
async function cmdRun() {
  requireLease()
  const file = flag('--flow')
  const steps = readFileSync(file ? resolve(file) : 0, 'utf8')
  if (!steps.trim()) fail('run takes Maestro steps on stdin or from --flow <file>, for example `- tapOn: "Open menu"`.')
  const shots = screenshotsOf(steps).map((path) => resolve(REPO_ROOT, path.replace(/(\.png)?$/, '.png')))
  for (const path of shots) {
    mkdirSync(dirname(path), { recursive: true })
    // A flow that fails halfway must not leave last round's picture as this round's proof.
    rmSync(path, { force: true })
  }
  await drive(settleBeforeShots(steps))
  for (const path of shots.filter((shot) => existsSync(shot))) console.log(JSON.stringify({ path, ...writePreview(path) }))
}

async function cmdTap() {
  requireLease()
  const name = flag('--name')
  if (!name) fail('tap requires --name (accessibility label)')
  await drive(`- tapOn: "${escapeYaml(name)}"`)
}

/** Long-press by accessibility label or visible text, the way a message bubble opens its action sheet. */
async function cmdLongPress() {
  requireLease()
  const name = flag('--name')
  if (!name) fail('long-press requires --name (accessibility label or visible text)')
  await drive(`- longPressOn: "${escapeYaml(name)}"`)
}

async function cmdFill() {
  requireLease()
  const name = flag('--name')
  const value = flag('--value')
  if (!name || value === undefined) fail('fill requires --name and --value')
  await drive(`- tapOn: "${escapeYaml(name)}"\n- eraseText\n- inputText: "${escapeYaml(value)}"`)
}

async function cmdHome() {
  requireLease()
  if (!isDarwin() || !hasXcode()) fail(MAC_BLOCKER, 2)
  const udid = bootedUdid()
  if (!udid) fail('No booted simulator')
  await launchAndWait(udid, { settled: true })
}

function cmdScreenshot() {
  requireLease()
  const path = flag('--path')
  if (!path) fail('screenshot requires --path')
  if (!isDarwin() || !hasXcode()) fail(MAC_BLOCKER, 2)
  const dest = resolve(path)
  mkdirSync(dirname(dest), { recursive: true })
  const udid = bootedUdid()
  if (!udid) fail('No booted simulator')
  execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', dest], { stdio: 'pipe' })
  console.log(JSON.stringify({ path: dest, ...writePreview(dest) }))
}

// The agent reads `<name>.preview.png` (about one pixel per point); the full-size file at --path is the evidence.
const PREVIEW_WIDTH = 400

function pngSize(path) {
  const png = readFileSync(path)
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`
}

function writePreview(dest) {
  const size = pngSize(dest)
  if (Number(size.split('x')[0]) <= PREVIEW_WIDTH) return { size, preview: dest, previewSize: size }
  const preview = dest.replace(/(\.png)?$/i, '.preview.png')
  execFileSync('sips', ['--resampleWidth', String(PREVIEW_WIDTH), dest, '--out', preview], { stdio: 'pipe' })
  return { size, preview, previewSize: pngSize(preview) }
}

async function cmdSnapshot() {
  requireLease()
  const path = flag('--path')
  const screen = await screenNow()
  // Without --path the screen comes back as compact text, ready to grep; the full dump is evidence.
  if (!path) {
    console.log(compactScreen(screen))
    return
  }
  const dest = resolve(path)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, JSON.stringify(screen, null, 1))
  console.log(dest)
}

function cmdWait() {
  const ms = Number(flag('--ms') ?? 800)
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function killClaimed(pid, claimed, runId) {
  if (!claimed || !pid) return
  // A run with a marker is signalled while any member of its group carries it, even after
  // the leader has gone; a pid the system has handed to something else since is left alone.
  if (runId) {
    if (groupMembers(pid).some((member) => envOf(member).includes(`${MARKER_VAR}=${runId}`))) signalGroup(pid, false)
    return
  }
  if (pidAlive(pid)) signalGroup(pid, true)
}

function signalGroup(pid, fallbackToPid) {
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    if (!fallbackToPid) return
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      /* already gone */
    }
  }
}

/**
 * Stops any lingering child processes tagged with this run's `MANOR_VERIFY_MOBILE=<runId>`
 * marker (such as Maestro JVM, XCTest runner, xcodebuild or Metro workers) without touching
 * processes outside this run or the current cleanup process itself.
 */
function killMarkedProcesses(runId) {
  if (!runId) return
  try {
    const out = execFileSync('ps', ['eww', '-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const needle = `${MARKER_VAR}=${runId}`
    for (const line of out.split('\n')) {
      if (!line.includes(needle)) continue
      const match = /^\s*(\d+)\s+/.exec(line)
      if (!match) continue
      const pid = Number(match[1])
      if (pid === process.pid || pid === process.ppid) continue
      try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
    }
  } catch {
    /* best-effort sweep */
  }
}

/** Tears down all resources owned by `state` (Metro, fixture, Maestro, idle-watch, and claimed Simulator). */
function teardownRunResources(state, { shutdownSimulator = false } = {}) {
  if (state.idleWatch && state.idleWatch.pid !== process.pid && state.idleWatch.pid !== process.ppid && alive(state.idleWatch)) {
    try { process.kill(state.idleWatch.pid, 'SIGTERM') } catch { /* already gone */ }
  }
  killClaimed(state.metroPid, state.claimedMetro, state.runId)
  killClaimed(state.fixturePid, state.claimedFixture, state.runId)
  killMarkedProcesses(state.runId)
  if (shutdownSimulator && state.claimedSimulator && isDarwin() && hasXcode() && bootedUdid({ only: state.simulatorUdid })) {
    try { simctl('terminate', state.simulatorUdid, BUNDLE_ID) } catch { /* not running */ }
    try { simctl('terminate', state.simulatorUdid, 'dev.mobile.maestro-driver-iosUITests.xctrunner') } catch { /* not running */ }
    try {
      simctl('shutdown', state.simulatorUdid)
    } catch {
      /* leave an already-booted shared sim alone if shutdown fails */
    }
  }
  rmSync(join(RUN_DIR, 'devclient'), { recursive: true, force: true })
}

function cmdCleanup() {
  const state = loadState()
  // `--expect <runId>` is how another checkout's launch asks this one to stop the run it inspected.
  const expected = flag('--expect')
  if (expected && state.runId !== expected) {
    console.log(`left alone: this checkout's run is not ${expected}.`)
    return
  }
  // With `--idle` the run must still hold the lease and be undriven for IDLE_MS, decided once
  // and under the lease lock: from then on its drive commands are refused, so there is nothing
  // to ask again, and a second cleanup for the same run is left out.
  // `--idle-after <ms>` is the idle watch asking, with its own limit, and then a queue also keeps the run,
  // unless `--owner-done` is set (the owning Session turn has already finished, so free the simulator at once).
  const idleOnly = expected !== undefined && process.argv.includes('--idle')
  const ownerDone = idleOnly && process.argv.includes('--owner-done')
  const idleAfter = flag('--idle-after') === undefined ? IDLE_MS : Number(flag('--idle-after'))
  if (ownerDone) {
    if (!state.chatId || chatRunning(state.chatId, state.dataDir) !== false) {
      console.log('left alone: that run is no longer stale.')
      return
    }
  }
  if (idleOnly && !yieldIfIdle(LEASE_PATH, expected, idleAfter, { ifUnqueued: !ownerDone && flag('--idle-after') !== undefined })) {
    console.log('left alone: that run is no longer stale.')
    return
  }
  // Asked again before each signal: the owner may have resumed since the launch that called this looked.
  const due = () => !expected || idleOnly || runVerdict(STATE_PATH, expected)?.verdict !== undefined
  if (!due()) {
    console.log('left alone: that run is no longer stale.')
    return
  }
  // One refusal ends the whole cleanup: a run its owner resumed keeps its Simulator and its state file too.
  const halted = () => {
    console.log('left alone: that run is no longer stale.')
  }
  // Cleanup holds the lease itself until the release below, so no launch takes it, as free or
  // as dead, and adopts the simulator between the kills and the shutdown. It joins this run's
  // lease, or takes one that is free or dead with nobody queued; otherwise another run holds or
  // is queued for the simulator, so this cleanup leaves the queue at once and the simulator to
  // that run. A run from before run markers has no lease: the simulator is ours only when nobody holds one.
  const acquired = state.runId ? tryAcquire(LEASE_PATH, { runId: state.runId, checkout: REPO_ROOT, chatId: state.chatId }).acquired : undefined
  if (acquired === false) leaveQueue(LEASE_PATH, process.pid)
  const simulatorOurs = acquired ?? readLease(LEASE_PATH).holder === null
  killClaimed(state.metroPid, state.claimedMetro, state.runId)
  if (!due()) return halted()
  killClaimed(state.fixturePid, state.claimedFixture, state.runId)
  if (!due()) return halted()
  teardownRunResources(state, { shutdownSimulator: simulatorOurs })
  if (existsSync(STATE_PATH)) unlinkSync(STATE_PATH)
  // Others queue for the simulator behind this run.
  if (state.runId) release(LEASE_PATH, state.runId)
  console.log(simulatorOurs
    ? 'cleaned claimed fixture, metro, maestro, and simulator. Evidence was not deleted.'
    : 'cleaned claimed fixture, metro, and maestro; left the simulator running because another run holds or is queued for the phone verify lease. Evidence was not deleted.')
}

function flag(name) {
  const i = process.argv.indexOf(name)
  if (i === -1) return undefined
  return process.argv[i + 1]
}

function escapeYaml(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

const command = process.argv[2]
const commands = {
  launch: cmdLaunch,
  refresh: cmdRefresh,
  deps: async () => {
    ensureDependencies()
    console.log('mobile and skill dependencies are installed')
  },
  doctor: cmdDoctor,
  home: cmdHome,
  run: cmdRun,
  tap: cmdTap,
  'long-press': cmdLongPress,
  fill: cmdFill,
  screenshot: async () => cmdScreenshot(),
  snapshot: cmdSnapshot,
  'wait-settle': async () => cmdWait(),
  cleanup: async () => cmdCleanup(),
  'idle-watch': cmdIdleWatch,
  'maestro-driver': cmdMaestroDriver,
}

if (!command || !commands[command]) {
  fail(`Usage: control-manor-mobile.mjs <${Object.keys(commands).join('|')}>`)
}

await commands[command]()

/**
 * One Maestro for the whole phone verify run.
 *
 * `maestro test` and `maestro hierarchy` each start a JVM and install their XCTest driver on
 * the Simulator again, about 30 seconds before the first tap. Here one `maestro mcp` process
 * stays up beside Metro and the fixture and takes every flow over a Unix socket, so a tap
 * costs what the tap costs. The process carries the run's marker, so `cleanup` stops it like
 * the rest of the run, and it ends by itself once its run no longer holds the lease.
 */
import { spawn } from 'node:child_process'
import { existsSync, unlinkSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

/** In the user's own temp folder: a worktree path is longer than a socket path may be. */
export const driverSocket = (runId) => join(tmpdir(), `manor-maestro-${runId}.sock`)

/** Hands over the first line `connection` sends. Readline repeats the connection's error, which its own listener already took. */
const firstLine = (connection, take) => createInterface({ input: connection }).once('line', take).on('error', () => {})

/**
 * Serves one Maestro on `socket` until it exits, `stillOurs` answers false, or a signal comes.
 * A call it leaves unanswered for `answerMs` ends it too, so the next command starts a fresh one.
 * A request is one JSON line `{ name, arguments }`, the answer one JSON line `{ text, isError }`.
 */
export function serveDriver({ socket, command, args, env, cwd, stillOurs, everyMs = 30_000, answerMs = 600_000 }) {
  // Its own group: Maestro starts `xcodebuild`, whose environment cannot be read, so a sweep for the run's marker misses it.
  const maestro = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'inherit'], detached: true })
  const pending = new Map()
  let lastId = 0
  const stop = () => {
    if (existsSync(socket)) unlinkSync(socket)
    try { process.kill(-maestro.pid, 'SIGTERM') } catch { /* already gone */ }
    process.exit(0)
  }
  maestro.on('exit', stop)
  maestro.on('error', stop)
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, stop)
  setInterval(() => { if (!stillOurs()) stop() }, everyMs)

  createInterface({ input: maestro.stdout }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  const send = (message) => maestro.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const request = (method, params) => new Promise((resolve) => {
    const id = ++lastId
    const hung = setTimeout(stop, answerMs)
    pending.set(id, (answer) => {
      clearTimeout(hung)
      resolve(answer)
    })
    send({ id, method, params })
  })
  const ready = request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'verify-manor-mobile', version: '1' } })
    .then(() => send({ method: 'notifications/initialized' }))

  // One flow at a time: two would tap through each other on the one screen.
  let queue = ready
  createServer((connection) => {
    connection.on('error', () => { /* the command that asked is gone */ })
    firstLine(connection, (line) => {
      queue = queue.then(async () => {
        const answer = await request('tools/call', JSON.parse(line))
        const content = answer.result?.content ?? []
        connection.end(`${JSON.stringify({
          // Maestro's own answer comes last; a notice for its user may stand before it.
          text: content.filter((part) => part.type === 'text').at(-1)?.text ?? answer.error?.message ?? 'Maestro gave no answer.',
          isError: Boolean(answer.error ?? answer.result?.isError),
        })}\n`)
      })
    })
  }).listen(socket)
}

/** Sends one call to the driver on `socket`. Rejects when no driver answers there. */
export function callDriver(socket, call, timeoutMs) {
  return new Promise((resolve, reject) => {
    const connection = createConnection(socket)
    connection.setTimeout(timeoutMs, () => connection.destroy(new Error(`Maestro did not answer within ${Math.round(timeoutMs / 1000)}s`)))
    connection.on('connect', () => connection.write(`${JSON.stringify(call)}\n`))
    connection.on('error', reject)
    connection.on('close', () => reject(new Error('Maestro stopped before it answered')))
    firstLine(connection, (line) => resolve(JSON.parse(line)))
  })
}

/** Bars of the system and of scroll views, on every screen and never what a check looks for. */
const NOISE = /^("(Vertical|Horizontal) scroll bar|"(Toolbar|Wi-Fi|Cellular)"|text="[^"]*Wi-Fi bars"|"\d+% battery power")/

/**
 * A screen as text, one line per labelled or texted element, in screen order:
 * `"label" text="…" value="…" hint="…" [selected] [disabled] [x1,y1][x2,y2]` (points).
 */
export function compactScreen(screen) {
  const lines = []
  const visit = (node) => {
    const label = node.a11y || ''
    const parts = []
    if (label) parts.push(JSON.stringify(label))
    for (const [key, name] of [['txt', 'text'], ['val', 'value'], ['hint', 'hint']]) {
      if (node[key] && node[key] !== label && (key === 'txt' || node[key] !== node.txt)) parts.push(`${name}=${JSON.stringify(node[key])}`)
    }
    if (parts.length > 0 && node.b !== '[0,0][0,0]') {
      for (const state of ['selected', 'checked', 'focused']) if (node[state] === true) parts.push(`[${state}]`)
      if (node.enabled === false) parts.push('[disabled]')
      const line = `${parts.join(' ')} ${node.b ?? ''}`.trim()
      // React Native repeats a label on the wrapper and its text; one line is enough.
      if (lines.at(-1) !== line && !NOISE.test(line)) lines.push(line)
    }
    for (const child of node.c ?? []) visit(child)
  }
  for (const element of screen.elements) visit(element)
  return lines.join('\n')
}

/** The paths a flow writes with `takeScreenshot`, as written there. */
export function screenshotsOf(flow) {
  return [...flow.matchAll(/^\s*-\s*takeScreenshot:\s*(?:\n\s*path:\s*)?["']?([^"'\n]+?)["']?\s*$/gm)].map(([, path]) => path)
}

/** Lets the screen come to rest before each picture; a tap returns while its navigation still runs. */
export function settleBeforeShots(flow) {
  return flow.replace(/^(\s*)-(\s*)takeScreenshot:/gm, '$1-$2waitForAnimationToEnd: { timeout: 3000 }\n$1-$2takeScreenshot:')
}

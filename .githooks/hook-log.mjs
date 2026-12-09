#!/usr/bin/env node
/**
 * Appends one compact JSONL record per Git hook run to `~/.manor/logs/git-hooks.jsonl`
 * (or `$MANOR_HOOK_LOG`), with size-capped rotation to `.1`. Never throws or fails a commit.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_MAX_BYTES = 512 * 1024
const MAX_FAILED_TESTS = 10
const MAX_TEST_NAME_LEN = 200
const MAX_CAPTURE_BYTES = 256 * 1024
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g

/** Replaces local user home paths with `~` so hook logs never store private paths or usernames. */
export function redactPrivatePaths(value) {
  if (typeof value !== 'string' || value.length === 0) return value
  let out = value
  const home = os.homedir()
  if (home && home.length > 1) {
    out = out.split(home).join('~')
  }
  out = out
    .replace(/\/(?:Users|home)\/[^/\s'":,)]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\'"\r\n]+/g, '~')
  return out
}

export function defaultLogPath() {
  return process.env.MANOR_HOOK_LOG || path.join(os.homedir(), '.manor', 'logs', 'git-hooks.jsonl')
}

/**
 * Extracts a short Session identifier from a `manor/<id>` branch or a Manor worktree path,
 * without ever recording private home paths or usernames.
 */
export function sessionFromContext(branch, cwd) {
  if (typeof branch === 'string') {
    const branchMatch = /^manor\/([0-9a-f]{6,})$/i.exec(branch.trim())
    if (branchMatch) return branchMatch[1]
  }
  if (typeof cwd === 'string') {
    const normalized = cwd.split(path.sep).join('/')
    const wtMatch = /\/\.manor\/worktrees\/[^/]+\/([0-9a-f-]{8,})\//i.exec(normalized)
    if (wtMatch) return wtMatch[1].slice(0, 8)
  }
  return undefined
}

function cleanLine(raw) {
  return raw
    .replace(ANSI_RE, '')
    .replace(/^[^\s]+\s+test:\s+/, '')
    .trim()
}

/** Extracts deduplicated failing test names/files from Vitest, node --test, or assert output. */
export function extractFailedTests(output, limit = MAX_FAILED_TESTS) {
  if (typeof output !== 'string' || output.length === 0) return []
  const found = []
  const seen = new Set()
  const add = (value) => {
    const trimmed = redactPrivatePaths(value).trim().slice(0, MAX_TEST_NAME_LEN)
    if (!trimmed || seen.has(trimmed) || found.length >= limit) return
    seen.add(trimmed)
    found.push(trimmed)
  }
  const fallbackAssertions = []
  for (const raw of output.split(/\r?\n/)) {
    const line = cleanLine(raw)
    if (!line) continue
    // Vitest summary line: "FAIL  test/foo.test.ts > Suite > test name"
    const vitestFail = /^FAIL\s+(.+?)(?:\s+\[\s*\d+\s*ms\s*\])?$/.exec(line)
    if (vitestFail) {
      add(vitestFail[1])
      continue
    }
    // Vitest tree failure line: "× test name 12ms" or "✕ test name"
    const vitestCross = /^[×✕]\s+(.+?)(?:\s+\d+\s*ms)?$/.exec(line)
    if (vitestCross) {
      add(vitestCross[1])
      continue
    }
    // TAP / node --test failure: "not ok 1 - test name"
    const tapFail = /^not ok\s+\d+\s+-\s+(.+)$/.exec(line)
    if (tapFail) {
      add(tapFail[1])
      continue
    }
    if (/^AssertionError(?:\s+\[[^\]]+\])?:/.test(line)) {
      fallbackAssertions.push(line)
    }
  }
  if (found.length === 0) {
    for (const assertion of fallbackAssertions) add(assertion)
  }
  return found
}

function pruneRecord(record) {
  const out = {}
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0 && key !== 'suites') continue
    if (key === 'lockWaitMs' && value === 0) continue
    out[key] = value
  }
  return out
}

/**
 * Appends one JSONL record with size-capped rotation (`file` -> `file.1`).
 * Never throws so hook logging can never block a commit or push.
 */
export function appendHookLog(record, options = {}) {
  try {
    const logPath = options.logPath || defaultLogPath()
    const envMax = Number(process.env.MANOR_HOOK_LOG_MAX_BYTES)
    const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : Number.isFinite(envMax) && envMax > 0
        ? envMax
        : DEFAULT_MAX_BYTES
    mkdirSync(path.dirname(logPath), { recursive: true })
    try {
      if (statSync(logPath).size >= maxBytes) {
        renameSync(logPath, `${logPath}.1`)
      }
    } catch {
      // Log does not exist yet or could not be rotated; proceed to append.
    }
    const sanitized = {
      ...record,
      ...(typeof record.branch === 'string' ? { branch: redactPrivatePaths(record.branch) } : {}),
      ...(typeof record.reason === 'string' ? { reason: redactPrivatePaths(record.reason) } : {}),
      ...(Array.isArray(record.failedTests) ? { failedTests: record.failedTests.map((entry) => redactPrivatePaths(String(entry))) } : {}),
    }
    const line = `${JSON.stringify(pruneRecord({ at: new Date().toISOString(), ...sanitized }))}\n`
    appendFileSync(logPath, line, 'utf8')
    return true
  } catch {
    return false
  }
}

function toInt(value) {
  if (value === undefined || value === '') return undefined
  const num = Number.parseInt(value, 10)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

function parseCli(argv) {
  const opts = { suites: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => (i + 1 < argv.length ? argv[++i] : undefined)
    if (arg === '--append') opts.append = true
    else if (arg === '--hook') opts.hook = next()
    else if (arg === '--branch') opts.branch = next()
    else if (arg === '--cwd') opts.cwd = next()
    else if (arg === '--status') opts.status = next()
    else if (arg === '--duration-ms') opts.durationMs = toInt(next())
    else if (arg === '--lock-wait-ms') opts.lockWaitMs = toInt(next())
    else if (arg === '--install-ms') opts.installMs = toInt(next())
    else if (arg === '--reason') opts.reason = next()
    else if (arg === '--summary') opts.summaryPath = next()
    else if (arg === '--output-file') opts.outputPath = next()
    else if (arg === '--log-file') opts.logPath = next()
    else if (arg === '--suite') {
      const spec = next()
      if (spec) {
        const [dir, mode, status, dur] = spec.split(':')
        if (dir) opts.suites.push({ dir, mode: mode || 'full', status: status || 'pass', durationMs: toInt(dur) ?? 0 })
      }
    }
  }
  return opts
}

function runCapture(capturePath, commandArgs) {
  const [cmd, ...args] = commandArgs
  if (!cmd) process.exit(1)
  const child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'] })
  let tail = ''
  const keep = (chunk, stream) => {
    stream.write(chunk)
    tail += chunk.toString('utf8')
    if (tail.length > MAX_CAPTURE_BYTES) tail = tail.slice(-MAX_CAPTURE_BYTES)
  }
  child.stdout.on('data', (chunk) => keep(chunk, process.stdout))
  child.stderr.on('data', (chunk) => keep(chunk, process.stderr))
  const forward = (sig) => { try { child.kill(sig) } catch {} }
  const onTerm = () => forward('SIGTERM')
  const onInt = () => forward('SIGINT')
  process.on('SIGTERM', onTerm)
  process.on('SIGINT', onInt)
  child.on('error', (err) => {
    process.off('SIGTERM', onTerm)
    process.off('SIGINT', onInt)
    try { writeFileSync(capturePath, String(err), 'utf8') } catch {}
    process.exitCode = 1
  })
  child.on('close', (code, signal) => {
    process.off('SIGTERM', onTerm)
    process.off('SIGINT', onInt)
    try { writeFileSync(capturePath, tail, 'utf8') } catch {}
    process.exitCode = code ?? (signal ? 1 : 0)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const rawArgs = process.argv.slice(2)
  if (rawArgs[0] === '--capture' && rawArgs[1]) {
    const sep = rawArgs.indexOf('--')
    runCapture(rawArgs[1], sep === -1 ? rawArgs.slice(2) : rawArgs.slice(sep + 1))
  } else {
    const opts = parseCli(rawArgs)
    if (!opts.append) {
      process.exit(0)
    }
    let summary = null
    if (opts.summaryPath) {
      try {
        summary = JSON.parse(readFileSync(opts.summaryPath, 'utf8'))
      } catch {
        summary = null
      }
    }
    let failedTests = Array.isArray(summary?.failedTests) ? summary.failedTests : []
    if (failedTests.length === 0 && opts.outputPath) {
      try {
        failedTests = extractFailedTests(readFileSync(opts.outputPath, 'utf8'))
      } catch {
        failedTests = []
      }
    }
    const suites = Array.isArray(summary?.suites) ? summary.suites : opts.suites
    const reason = opts.reason || summary?.reason || undefined
    const session = sessionFromContext(opts.branch, opts.cwd)
    appendHookLog({
      hook: opts.hook || 'unknown',
      branch: opts.branch || 'unknown',
      session,
      status: opts.status || 'fail',
      durationMs: opts.durationMs ?? 0,
      lockWaitMs: opts.lockWaitMs,
      installMs: opts.installMs,
      suites,
      failedTests,
      reason,
    }, { logPath: opts.logPath })
  }
}

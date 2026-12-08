#!/usr/bin/env node
/**
 * Lightweight physical-footprint recorder for Manor.
 *
 * Samples Manor processes (main window, desktop main, graphics, browser pages,
 * desktop utility, server, connector helpers) via macOS `/usr/bin/footprint` and
 * appends privacy-safe JSONL records containing only timestamps, fixed process
 * kinds, counts, and MB numbers (never URLs, titles, paths, or chat content).
 *
 * Usage:
 *   node scripts/record-memory.mjs --install              # start 5-min LaunchAgent (0 MB idle)
 *   node scripts/record-memory.mjs --uninstall            # stop and remove LaunchAgent
 *   node scripts/record-memory.mjs --report               # analyze growth (leak vs plateau)
 *   node scripts/record-memory.mjs --once [--print]       # record a single sample and exit
 *   node scripts/record-memory.mjs --interval 5 --samples 6 --port 43176 --desktop-pid 1234 --out /tmp/mem.jsonl
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  analyzeSamples,
  buildSample,
  classifyProcesses,
  findDesktopRootPid,
  formatReport,
  parseProcessTable,
} from './lib/memoryRecorder.mjs'

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const SCRIPT_PATH = fileURLToPath(import.meta.url)
const LABEL = 'com.thijsfenne.manor-memory'
const DEFAULT_OUT = path.join(os.homedir(), '.manor', 'logs', 'memory-footprint.jsonl')
const DEFAULT_PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
const DEFAULT_DESKTOP_MATCH = '/Applications/Manor.app/Contents/MacOS/Manor'

const { values: args } = parseArgs({
  options: {
    once: { type: 'boolean', default: false },
    print: { type: 'boolean', default: false },
    report: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    install: { type: 'boolean', default: false },
    uninstall: { type: 'boolean', default: false },
    purge: { type: 'boolean', default: false },
    'no-load': { type: 'boolean', default: false },
    'no-desktop': { type: 'boolean', default: false },
    port: { type: 'string', default: '43179' },
    'desktop-pid': { type: 'string' },
    'desktop-match': { type: 'string', default: DEFAULT_DESKTOP_MATCH },
    interval: { type: 'string', default: '300' },
    samples: { type: 'string' },
    duration: { type: 'string' },
    out: { type: 'string', default: DEFAULT_OUT },
    file: { type: 'string' },
    plist: { type: 'string', default: DEFAULT_PLIST },
  },
})

function fail(message) {
  console.error(`record-memory: ${message}`)
  process.exit(1)
}

function parseIntOpt(name, raw, min = 1) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min) fail(`--${name} must be an integer >= ${min}`)
  return value
}

function parseDurationMs(raw) {
  const match = /^(\d+(?:\.\d+)?)(s|m|h|d)?$/i.exec(raw.trim())
  if (match === null) fail(`--duration must look like 30s, 15m, 24h, or 1d (got "${raw}")`)
  const amount = Number(match[1])
  const unit = (match[2] ?? 's').toLowerCase()
  const scale = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1_000
  return Math.round(amount * scale)
}

function readProcessTable() {
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  return parseProcessTable(out)
}

function findServerPid(port) {
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const first = out.trim().split('\n')[0]
    const pid = Number(first)
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

function measureFootprints(pids) {
  if (pids.length === 0) return new Map()

  const run = (targetPids) => {
    const tmp = path.join(os.tmpdir(), `manor-memrec-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
    try {
      const fpArgs = ['-f', 'bytes', '-j', tmp, ...targetPids.flatMap((pid) => ['-p', String(pid)])]
      try {
        execFileSync('/usr/bin/footprint', fpArgs, { stdio: 'ignore', timeout: 30_000 })
      } catch {
        // footprint returns non-zero if a short-lived PID exited mid-run, yet often still writes JSON for survivors.
      }
      if (!existsSync(tmp)) return null
      const parsed = JSON.parse(readFileSync(tmp, 'utf8'))
      return parsed.processes ?? []
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  let procs = run(pids)
  if (procs === null) {
    // Retry once against still-alive PIDs if a process exited right before footprint opened it.
    const alive = pids.filter((pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
    if (alive.length === 0) return new Map()
    procs = run(alive)
  }

  if (procs === null) return null

  const bytesByPid = new Map()
  for (const proc of procs) {
    const rawBytes = proc.footprint ?? proc.auxiliary?.phys_footprint
    if (typeof proc.pid === 'number' && typeof rawBytes === 'number' && Number.isFinite(rawBytes)) {
      bytesByPid.set(proc.pid, rawBytes)
    }
  }
  if (bytesByPid.size === 0) {
    // Distinguish genuinely exited PIDs from a failed footprint run that returned empty/incomplete JSON.
    const anyAlive = pids.some((pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
    if (anyAlive) return null
  }
  return bytesByPid
}

function collectSample({ port, desktopPidOpt, desktopMatch, noDesktop }) {
  const table = readProcessTable()
  const serverPid = findServerPid(port)
  const desktopPid = noDesktop
    ? null
    : desktopPidOpt !== undefined
      ? desktopPidOpt
      : findDesktopRootPid(table, desktopMatch)

  const kindsByPid = classifyProcesses(table, {
    serverPid,
    desktopPid,
    excludePids: new Set([process.pid]),
  })
  const bytesByPid = measureFootprints([...kindsByPid.keys()])
  if (bytesByPid === null) return null
  return buildSample(kindsByPid, bytesByPid, Date.now())
}

function appendSample(outPath, sample) {
  mkdirSync(path.dirname(outPath), { recursive: true })
  appendFileSync(outPath, `${JSON.stringify(sample)}\n`, 'utf8')
}

function readSamples(filePath) {
  if (!existsSync(filePath)) return []
  const raw = readFileSync(filePath, 'utf8')
  const samples = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed.t === 'number' && typeof parsed.totalMb === 'number') {
        samples.push(parsed)
      }
    } catch {
      // Skip any truncated trailing line.
    }
  }
  return samples
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function resolveManorNodeBin() {
  const ensureScript = path.join(REPO, 'scripts', 'ensure-node.sh')
  return execFileSync('/bin/bash', [ensureScript, '--print-bin'], { encoding: 'utf8' }).trim()
}

function installAgent({ intervalSec, outPath, port, plistPath, noLoad }) {
  const manorNodeBin = resolveManorNodeBin()
  const manorNode = path.join(manorNodeBin, 'node')
  const launchPath = `${manorNodeBin}:/usr/bin:/bin:/usr/sbin:/sbin`
  const errLog = path.join(path.dirname(outPath), 'memory-footprint.err.log')
  mkdirSync(path.dirname(plistPath), { recursive: true })
  mkdirSync(path.dirname(outPath), { recursive: true })
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>WorkingDirectory</key>
  <string>${escapeXml(REPO)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(launchPath)}</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(manorNode)}</string>
    <string>${escapeXml(SCRIPT_PATH)}</string>
    <string>--once</string>
    <string>--port</string>
    <string>${port}</string>
    <string>--out</string>
    <string>${escapeXml(outPath)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>${intervalSec}</integer>
  <key>StandardErrorPath</key>
  <string>${escapeXml(errLog)}</string>
</dict>
</plist>
`
  writeFileSync(plistPath, xml, 'utf8')
  if (!noLoad) {
    const domain = `gui/${os.userInfo().uid}`
    try {
      execFileSync('/bin/launchctl', ['bootout', domain, plistPath], { stdio: 'ignore' })
    } catch {
      // Not previously loaded.
    }
    execFileSync('/bin/launchctl', ['bootstrap', domain, plistPath], { stdio: 'inherit' })
  }
  console.log(`Started Manor memory recorder (${intervalSec}s interval, 0 MB between samples).`)
  console.log(`Log file: ${outPath}`)
  console.log(`Read report: pnpm memory:report`)
  console.log(`Stop and remove: pnpm memory:watch:stop`)
}

function serviceState(serviceTarget) {
  try {
    execFileSync('/bin/launchctl', ['print', serviceTarget], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' })
    return 'loaded'
  } catch (error) {
    const stderr = String(error?.stderr ?? '')
    return stderr.includes('Could not find service') ? 'absent' : 'error'
  }
}

function uninstallAgent({ outPath, plistPath, noLoad, purge }) {
  if (!noLoad) {
    const serviceTarget = `gui/${os.userInfo().uid}/${LABEL}`
    try {
      execFileSync('/bin/launchctl', ['bootout', serviceTarget], { stdio: 'ignore' })
    } catch {
      // Check actual launchd state below to distinguish an already-absent job from a failed unload.
    }
    const state = serviceState(serviceTarget)
    if (state !== 'absent') {
      fail(`could not confirm ${serviceTarget} is unloaded (${state}); run: launchctl bootout ${serviceTarget}`)
    }
  }
  rmSync(plistPath, { force: true })
  if (purge) rmSync(outPath, { force: true })
  console.log(`Stopped and removed Manor memory recorder (${plistPath}).`)
  if (!purge && existsSync(outPath)) {
    console.log(`Recorded samples kept at ${outPath} (pass --purge to delete).`)
  }
}

async function main() {
  const outPath = path.resolve(args.file ?? args.out)
  const port = parseIntOpt('port', args.port, 1)
  const intervalSec = parseIntOpt('interval', args.interval, 1)
  const desktopPidOpt = args['desktop-pid'] !== undefined ? parseIntOpt('desktop-pid', args['desktop-pid'], 1) : undefined
  const samplesLimit = args.samples !== undefined ? parseIntOpt('samples', args.samples, 1) : undefined
  const durationMs = args.duration !== undefined ? parseDurationMs(args.duration) : undefined

  if (args.report) {
    const samples = readSamples(outPath)
    const analysis = analyzeSamples(samples)
    if (args.json) {
      console.log(JSON.stringify(analysis, null, 2))
    } else {
      console.log(formatReport(analysis, outPath))
    }
    return
  }

  if (args.install) {
    installAgent({ intervalSec, outPath, port, plistPath: path.resolve(args.plist), noLoad: args['no-load'] })
    return
  }

  if (args.uninstall) {
    uninstallAgent({ outPath, plistPath: path.resolve(args.plist), noLoad: args['no-load'], purge: args.purge })
    return
  }

  const target = { port, desktopPidOpt, desktopMatch: args['desktop-match'], noDesktop: args['no-desktop'] }

  if (args.once) {
    const sample = collectSample(target)
    if (sample === null) {
      fail('footprint produced no output for running Manor processes; sample skipped')
    }
    appendSample(outPath, sample)
    if (args.print) {
      console.log(JSON.stringify(sample))
    }
    return
  }

  // Foreground sampling loop.
  let stopping = false
  let timer = null
  const stop = () => {
    stopping = true
    if (timer !== null) clearTimeout(timer)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  const deadline = durationMs !== undefined ? Date.now() + durationMs : null
  let taken = 0

  while (!stopping) {
    const sample = collectSample(target)
    if (sample === null) {
      console.error('record-memory: footprint produced no output; skipping sample')
    } else {
      appendSample(outPath, sample)
      taken += 1
      if (args.print) {
        console.log(JSON.stringify(sample))
      }
    }
    if (samplesLimit !== undefined && taken >= samplesLimit) break
    if (deadline !== null && Date.now() >= deadline) break
    const waitMs = deadline !== null ? Math.min(intervalSec * 1000, Math.max(0, deadline - Date.now())) : intervalSec * 1000
    if (waitMs <= 0) break
    await new Promise((resolve) => {
      timer = setTimeout(() => {
        timer = null
        resolve()
      }, waitMs)
    })
  }
}

await main()

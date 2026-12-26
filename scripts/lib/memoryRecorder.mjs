/**
 * Pure process classification, privacy-safe sample formatting, and time-series
 * growth analysis for Manor's live physical-footprint recorder.
 *
 * Only fixed process kinds, timestamps, process counts, and megabyte numbers
 * ever appear in recorded samples: no URLs, titles, file paths, or chat text.
 */

export const PROCESS_KINDS = Object.freeze([
  'main_window',
  'desktop_main',
  'graphics',
  'browser_pages',
  'desktop_utility',
  'server',
  'connector_helpers',
])

const MB = 1024 * 1024
export const toMb = (bytes) => Number((bytes / MB).toFixed(1))

const CLIENT_ID_RE = /--renderer-client-id=(\d+)/
const BUILTIN_MCP_RE = /(?:^|\/)(?:mail|calendar|reminders|codexComputer|effectProxy)Mcp\.(?:m?js|ts)$/
const CUA_DRIVER_RE = /(?:^|\/)(?:CuaDriver|cua-driver)$/
const ESBUILD_BIN_RE = /(?:^|\/)esbuild$/
const MCP_PACKAGE_RE = /(?:^|\/)(?:mcp-remote|@modelcontextprotocol\/)/

function splitTokens(command) {
  return command.trim().split(/\s+/).filter(Boolean)
}

function rendererClientId(command) {
  const match = CLIENT_ID_RE.exec(command)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

function isConnectorHelperCommand(command) {
  const tokens = splitTokens(command)
  if (tokens.length === 0) return false
  const bin = tokens[0]
  if (CUA_DRIVER_RE.test(bin)) return true
  // Never match arbitrary shell or script one-liners (e.g. `python3 -c ...` or `sh -c ...`).
  if (tokens[1] === '-c' || tokens[1] === '-e') return false
  // Check the first few positional/script tokens for compiled Manor MCP servers or MCP CLIs.
  for (let i = 0; i < Math.min(tokens.length, 6); i += 1) {
    const tok = tokens[i]
    if (tok.startsWith('-')) continue
    if (BUILTIN_MCP_RE.test(tok) || CUA_DRIVER_RE.test(tok) || MCP_PACKAGE_RE.test(tok)) {
      return true
    }
  }
  return false
}

function isServerWrapperCommand(command) {
  return (
    command.includes('stable:serve') ||
    command.includes('@manor/server') ||
    command.includes('tsx/dist/cli') ||
    command.includes('build-mcp.mjs')
  )
}

function isDirectEsbuildService(command) {
  const tokens = splitTokens(command)
  return tokens.length > 0 && ESBUILD_BIN_RE.test(tokens[0]) && command.includes('--service=')
}

/**
 * Parses `ps -axo pid=,ppid=,command=` output into structured rows.
 */
export function parseProcessTable(psOutput) {
  const rows = []
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (match !== null) {
      rows.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        command: match[3],
      })
    }
  }
  return rows
}

function descendantsOf(byPid, byParent, rootPid, excludePids) {
  const out = []
  const stack = [rootPid]
  const seen = new Set()
  while (stack.length > 0) {
    const pid = stack.pop()
    if (seen.has(pid) || excludePids.has(pid)) continue
    seen.add(pid)
    const row = byPid.get(pid)
    if (row === undefined) continue
    out.push(row)
    for (const childPid of byParent.get(pid) ?? []) {
      stack.push(childPid)
    }
  }
  return out
}

/**
 * Classifies Manor processes from a process table into a `Map<pid, kind>`.
 *
 * `excludePids` drops the recorder itself (and its children) so it never counts itself.
 */
export function classifyProcesses(table, { serverPid = null, desktopPid = null, excludePids = new Set() } = {}) {
  const byPid = new Map()
  const byParent = new Map()
  for (const row of table) {
    byPid.set(row.pid, row)
    const list = byParent.get(row.ppid)
    if (list === undefined) byParent.set(row.ppid, [row.pid])
    else list.push(row.pid)
  }

  // Exclude the recorder and every descendant it spawned.
  const excluded = new Set()
  for (const pid of excludePids) {
    for (const row of descendantsOf(byPid, byParent, pid, new Set())) {
      excluded.add(row.pid)
    }
  }

  const kindsByPid = new Map()

  // 1. Server tree (listening server PID, direct esbuild service if tsx, source wrappers, and MCP helpers).
  if (serverPid !== null && byPid.has(serverPid) && !excluded.has(serverPid)) {
    kindsByPid.set(serverPid, 'server')

    // Walk up source-mode wrappers (pnpm -> pnpm -> sh -> tsx).
    let cur = byPid.get(serverPid).ppid
    const seenAnc = new Set([serverPid])
    while (cur > 1 && byPid.has(cur) && !seenAnc.has(cur) && !excluded.has(cur)) {
      seenAnc.add(cur)
      const row = byPid.get(cur)
      if (!isServerWrapperCommand(row.command)) break
      kindsByPid.set(row.pid, 'server')
      cur = row.ppid
    }

    // Walk descendants of the server: direct esbuild helper counts as server; MCP/CUA helpers count as connector_helpers.
    for (const row of descendantsOf(byPid, byParent, serverPid, excluded)) {
      if (row.pid === serverPid) continue
      if (row.ppid === serverPid && isDirectEsbuildService(row.command)) {
        kindsByPid.set(row.pid, 'server')
      } else if (isConnectorHelperCommand(row.command)) {
        kindsByPid.set(row.pid, 'connector_helpers')
      }
    }
  }

  // 2. Desktop tree (Electron main, main window renderer, GPU, browser guest renderers, utilities, embedded CUA).
  if (desktopPid !== null && byPid.has(desktopPid) && !excluded.has(desktopPid)) {
    const desktopTree = descendantsOf(byPid, byParent, desktopPid, excluded)
      // If the desktop app spawned a bundled server, keep that server and its connector helpers in
      // their own buckets. Its other children, such as provider CLIs, have no kind yet and are sorted below.
      .filter((row) => !kindsByPid.has(row.pid))

    const renderers = desktopTree.filter((row) => row.command.includes('--type=renderer'))
    // Electron webview guests receive --enable-blink-features / --disable-blink-features;
    // spare renderers lack --enable-sandbox. The Manor UI window is the earliest sandboxed
    // non-guest renderer (lowest --renderer-client-id).
    const mainCandidates = renderers.filter(
      (row) =>
        row.command.includes('--enable-sandbox') &&
        !row.command.includes('--enable-blink-features') &&
        !row.command.includes('--disable-blink-features'),
    )
    const pool = mainCandidates.length > 0 ? mainCandidates : renderers
    let mainWindowPid = null
    if (pool.length > 0) {
      mainWindowPid = pool.reduce((best, row) =>
        rendererClientId(row.command) < rendererClientId(best.command) ? row : best,
      ).pid
    }

    for (const row of desktopTree) {
      if (row.pid === desktopPid) {
        kindsByPid.set(row.pid, 'desktop_main')
      } else if (row.command.includes('--type=gpu-process')) {
        kindsByPid.set(row.pid, 'graphics')
      } else if (row.command.includes('--type=renderer')) {
        kindsByPid.set(row.pid, row.pid === mainWindowPid ? 'main_window' : 'browser_pages')
      } else if (isConnectorHelperCommand(row.command)) {
        kindsByPid.set(row.pid, 'connector_helpers')
      } else {
        kindsByPid.set(row.pid, 'desktop_utility')
      }
    }
  }

  return kindsByPid
}

/**
 * Finds the root PID of the desktop app in a process table.
 */
export function findDesktopRootPid(table, matchPrefix = '/Applications/Manor.app/Contents/MacOS/Manor') {
  const candidates = table.filter(
    (row) => row.command.startsWith(matchPrefix) && !row.command.includes('--type='),
  )
  if (candidates.length === 0) return null
  return candidates[0].pid
}

/**
 * Builds a privacy-strict sample record containing only timestamps, fixed kinds,
 * process counts, and physical footprint MB totals.
 */
export function buildSample(kindsByPid, footprintBytesByPid, nowMs = Date.now()) {
  const sums = Object.fromEntries(PROCESS_KINDS.map((k) => [k, { bytes: 0, count: 0 }]))
  let totalBytes = 0
  let procs = 0

  for (const [pid, kind] of kindsByPid.entries()) {
    const bytes = footprintBytesByPid.get(pid)
    if (bytes === undefined || !Number.isFinite(bytes)) continue
    if (!(kind in sums)) continue
    sums[kind].bytes += bytes
    sums[kind].count += 1
    totalBytes += bytes
    procs += 1
  }

  const kinds = {}
  for (const kind of PROCESS_KINDS) {
    kinds[kind] = { mb: toMb(sums[kind].bytes), count: sums[kind].count }
  }

  return {
    ts: new Date(nowMs).toISOString(),
    t: Math.round(nowMs),
    totalMb: toMb(totalBytes),
    procs,
    kinds,
  }
}

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1))
}

/**
 * Ordinary least-squares slope in MB per hour over `(elapsedHours, mb)` pairs.
 */
export function slopeMbPerHour(points) {
  if (points.length < 2) return 0
  let sumX = 0
  let sumY = 0
  for (const [x, y] of points) {
    sumX += x
    sumY += y
  }
  const meanX = sumX / points.length
  const meanY = sumY / points.length
  let num = 0
  let den = 0
  for (const [x, y] of points) {
    const dx = x - meanX
    num += dx * (y - meanY)
    den += dx * dx
  }
  if (den === 0) return 0
  return Number((num / den).toFixed(2))
}

function summarizeSeries(samples, pickMb, pickCount) {
  const t0 = samples[0].t
  const points = samples.map((s) => [(s.t - t0) / 3_600_000, pickMb(s)])
  const values = points.map(([, y]) => y)
  const counts = samples.map((s) => pickCount(s))
  const spanHours = points[points.length - 1][0]

  const edgeSize = Math.max(1, Math.min(3, Math.floor(values.length / 4) || 1))
  const startMb = Number(median(values.slice(0, edgeSize)).toFixed(1))
  const endMb = Number(median(values.slice(-edgeSize)).toFixed(1))
  const startCount = Math.round(median(counts.slice(0, edgeSize)))
  const endCount = Math.round(median(counts.slice(-edgeSize)))
  const minMb = Number(Math.min(...values).toFixed(1))
  const maxMb = Number(Math.max(...values).toFixed(1))
  const medianMb = Number(median(values).toFixed(1))
  const deltaMb = Number((endMb - startMb).toFixed(1))
  const slope = slopeMbPerHour(points)
  const halfIndex = Math.floor(points.length / 2)
  const secondHalfSlope = slopeMbPerHour(points.slice(halfIndex))

  // Per-process growth separates opening more tabs/helpers from a leak inside fixed processes.
  const perProcPoints = samples.flatMap((s, i) => (counts[i] > 0 ? [[points[i][0], values[i] / counts[i]]] : []))
  const perProcStart = startCount > 0 ? startMb / startCount : 0
  const perProcEnd = endCount > 0 ? endMb / endCount : 0
  const perProcDelta = perProcEnd - perProcStart
  const perProcSecondHalfSlope = slopeMbPerHour(perProcPoints.slice(Math.floor(perProcPoints.length / 2)))

  let verdict = 'too short'
  if (samples.length >= 6 && spanHours >= 1) {
    const recovers = maxMb - endMb >= Math.max(25, maxMb * 0.15)
    if (slope >= 2 && secondHalfSlope >= 2 && deltaMb >= 20 && !recovers) {
      const countDriven = endCount > startCount && (perProcSecondHalfSlope < 2 || perProcDelta < 20)
      verdict = countDriven ? 'growing (more procs)' : 'growing (possible leak)'
    } else if (maxMb - minMb >= 30 && recovers) {
      verdict = 'fluctuating (recovers)'
    } else if (Math.abs(secondHalfSlope) < 2 && maxMb - minMb < 30) {
      verdict = 'stable'
    } else if (secondHalfSlope < 2) {
      verdict = 'plateau (settled)'
    } else {
      verdict = 'drifting (watch)'
    }
  }

  return {
    startMb,
    medianMb,
    endMb,
    minMb,
    maxMb,
    deltaMb,
    startCount,
    endCount,
    slopeMbPerHr: slope,
    secondHalfSlopeMbPerHr: secondHalfSlope,
    verdict,
  }
}

function timelineRow(label, group) {
  return {
    label,
    ts: group[0].ts,
    samples: group.length,
    totalMb: median(group.map((s) => s.totalMb)),
    mainWindowMb: median(group.map((s) => s.kinds?.main_window?.mb ?? 0)),
    graphicsMb: median(group.map((s) => s.kinds?.graphics?.mb ?? 0)),
    browserPagesMb: median(group.map((s) => s.kinds?.browser_pages?.mb ?? 0)),
    serverMb: median(group.map((s) => s.kinds?.server?.mb ?? 0)),
    helpersMb: median(group.map((s) => s.kinds?.connector_helpers?.mb ?? 0)),
    otherDesktopMb: median(
      group.map((s) => Number(((s.kinds?.desktop_main?.mb ?? 0) + (s.kinds?.desktop_utility?.mb ?? 0)).toFixed(1))),
    ),
    procs: Math.round(median(group.map((s) => s.procs))),
  }
}

/**
 * Analyzes recorded JSONL samples into per-kind growth statistics and timeline rows.
 */
export function analyzeSamples(samples) {
  if (samples.length === 0) {
    return { count: 0, spanHours: 0, firstTs: null, lastTs: null, total: null, kinds: {}, timeline: [] }
  }
  const ordered = [...samples].sort((a, b) => a.t - b.t)
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const spanHours = Number(((last.t - first.t) / 3_600_000).toFixed(2))

  const total = summarizeSeries(ordered, (s) => s.totalMb, (s) => s.procs)
  const kinds = {}
  for (const kind of PROCESS_KINDS) {
    kinds[kind] = summarizeSeries(ordered, (s) => s.kinds?.[kind]?.mb ?? 0, (s) => s.kinds?.[kind]?.count ?? 0)
  }

  // Bucket by hour when span >= 2 hours; otherwise show individual samples (capped to 24 rows).
  let timeline
  if (spanHours >= 2) {
    const byHour = new Map()
    for (const s of ordered) {
      const hourBucket = Math.floor((s.t - first.t) / 3_600_000)
      const list = byHour.get(hourBucket)
      if (list === undefined) byHour.set(hourBucket, [s])
      else list.push(s)
    }
    timeline = [...byHour.entries()].map(([hour, group]) => timelineRow(`+${hour}h`, group))
  } else {
    const step = Math.max(1, Math.ceil((ordered.length - 1) / 23))
    timeline = ordered
      .filter((_, idx) => idx % step === 0 || idx === ordered.length - 1)
      .map((s) => timelineRow(s.ts.slice(11, 19), [s]))
  }

  return {
    count: ordered.length,
    spanHours,
    firstTs: first.ts,
    lastTs: last.ts,
    total,
    kinds,
    timeline,
  }
}

/**
 * Formats an analysis object as a compact human-readable report.
 */
export function formatReport(analysis, filePath = '') {
  if (analysis.count === 0) {
    return filePath ? `No samples recorded yet in ${filePath}.` : 'No samples recorded yet.'
  }
  const lines = []
  const header = `Manor memory report: ${analysis.count} samples over ${analysis.spanHours}h (${analysis.firstTs} to ${analysis.lastTs})`
  lines.push(header)
  if (analysis.spanHours < 1 || analysis.count < 6) {
    lines.push('Note: recording span is under 1 hour or fewer than 6 samples; collect a longer stretch to separate a leak from a plateau.')
  }
  lines.push('')
  lines.push(
    `${'Kind'.padEnd(19)} ${'Start'.padStart(7)} ${'Median'.padStart(7)} ${'End'.padStart(7)} ${'Max'.padStart(7)} ${'Delta'.padStart(8)} ${'Procs'.padStart(7)} ${'Slope'.padStart(9)} ${'2ndHalf'.padStart(9)}  Verdict`,
  )
  const fmtSigned = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
  const showSlope = analysis.spanHours >= 0.25
  const fmtSlope = (n) => (showSlope ? `${n >= 0 ? '+' : ''}${n.toFixed(1)}/h` : 'n/a')
  const fmtCount = (stats) => (stats.startCount === stats.endCount ? String(stats.endCount) : `${stats.startCount}->${stats.endCount}`)
  const addRow = (name, stats) => {
    lines.push(
      `${name.padEnd(19)} ${stats.startMb.toFixed(1).padStart(7)} ${stats.medianMb.toFixed(1).padStart(7)} ${stats.endMb.toFixed(1).padStart(7)} ${stats.maxMb.toFixed(1).padStart(7)} ${fmtSigned(stats.deltaMb).padStart(8)} ${fmtCount(stats).padStart(7)} ${fmtSlope(stats.slopeMbPerHr).padStart(9)} ${fmtSlope(stats.secondHalfSlopeMbPerHr).padStart(9)}  ${stats.verdict}`,
    )
  }
  addRow('total', analysis.total)
  for (const kind of PROCESS_KINDS) {
    addRow(kind, analysis.kinds[kind])
  }
  lines.push('')
  lines.push('Timeline (MB):')
  lines.push(
    `${'Time'.padEnd(9)} ${'Total'.padStart(7)} ${'Window'.padStart(7)} ${'GPU'.padStart(7)} ${'Pages'.padStart(7)} ${'Server'.padStart(7)} ${'Helpers'.padStart(7)} ${'Main+U'.padStart(7)} ${'Procs'.padStart(5)}`,
  )
  for (const row of analysis.timeline) {
    lines.push(
      `${row.label.padEnd(9)} ${row.totalMb.toFixed(1).padStart(7)} ${row.mainWindowMb.toFixed(1).padStart(7)} ${row.graphicsMb.toFixed(1).padStart(7)} ${row.browserPagesMb.toFixed(1).padStart(7)} ${row.serverMb.toFixed(1).padStart(7)} ${row.helpersMb.toFixed(1).padStart(7)} ${row.otherDesktopMb.toFixed(1).padStart(7)} ${String(row.procs).padStart(5)}`,
    )
  }
  return lines.join('\n')
}

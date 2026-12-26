import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error ESM script module without declaration file
import { analyzeSamples, buildSample, classifyProcesses, findDesktopRootPid, formatReport, parseProcessTable, PROCESS_KINDS, slopeMbPerHour } from '../../../scripts/lib/memoryRecorder.mjs'
import { seedCompetingNodeBin, seedFakeManorNode } from './manorNodeFixture.js'

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const RECORDER_SCRIPT = path.join(REPO, 'scripts/record-memory.mjs')

let tmpDir: string | undefined
afterEach(() => {
  if (tmpDir !== undefined) {
    rmSync(tmpDir, { recursive: true, force: true })
    tmpDir = undefined
  }
})

describe('memoryRecorder classification', () => {
  it('classifies desktop, browser pages, built server, and connector helpers without false positives', () => {
    const table = parseProcessTable([
      '  100     1 /Applications/Manor.app/Contents/MacOS/Manor',
      '  101   100 /Applications/Manor.app/Contents/Frameworks/Manor Helper.app/Contents/MacOS/Manor Helper --type=gpu-process',
      '  102   100 /Applications/Manor.app/Contents/Frameworks/Manor Helper.app/Contents/MacOS/Manor Helper --type=utility --utility-sub-type=network.mojom.NetworkService',
      '  103   100 /Applications/Manor.app/Contents/Frameworks/Manor Helper (Renderer).app/Contents/MacOS/Manor Helper (Renderer) --type=renderer --enable-sandbox --renderer-client-id=4',
      '  104   100 /Applications/Manor.app/Contents/Frameworks/Manor Helper (Renderer).app/Contents/MacOS/Manor Helper (Renderer) --type=renderer --enable-sandbox --enable-blink-features --disable-blink-features --renderer-client-id=1703',
      '  105   100 /Applications/Manor.app/Contents/Frameworks/Manor Helper (Renderer).app/Contents/MacOS/Manor Helper (Renderer) --type=renderer --renderer-client-id=1771',
      '  200     1 /usr/local/bin/node --optimize-for-size /repo/apps/server/.stable-bundle/dist/main.mjs',
      '  201   200 /usr/local/bin/node /repo/apps/server/.stable-bundle/mcp/mailMcp.mjs --env-prefix=MANOR_MAIL',
      '  202   200 /usr/local/bin/claude --some-flag',
      '  203   202 /usr/local/bin/node /repo/apps/server/.stable-bundle/mcp/effectProxyMcp.mjs --broker-url http://127.0.0.1:1',
      '  204   202 /usr/bin/python3 -c import sys; print("esbuild --service=1 mailMcp.mjs")',
      '  300     1 /usr/local/bin/node /repo/scripts/record-memory.mjs --once',
      '  301   300 /bin/ps -axo pid=,ppid=,command=',
    ].join('\n'))

    expect(findDesktopRootPid(table)).toBe(100)
    const kinds = classifyProcesses(table, {
      serverPid: 200,
      desktopPid: 100,
      excludePids: new Set([300]),
    })

    expect(kinds.get(100)).toBe('desktop_main')
    expect(kinds.get(101)).toBe('graphics')
    expect(kinds.get(102)).toBe('desktop_utility')
    expect(kinds.get(103)).toBe('main_window')
    expect(kinds.get(104)).toBe('browser_pages')
    expect(kinds.get(105)).toBe('browser_pages')
    expect(kinds.get(200)).toBe('server')
    expect(kinds.get(201)).toBe('connector_helpers')
    expect(kinds.get(203)).toBe('connector_helpers')
    // Provider CLI and arbitrary shell/python commands under it are never misclassified.
    expect(kinds.has(202)).toBe(false)
    expect(kinds.has(204)).toBe(false)
    // Recorder itself and its children are excluded.
    expect(kinds.has(300)).toBe(false)
    expect(kinds.has(301)).toBe(false)
  })

  it('includes source-mode pnpm/tsx wrappers and direct esbuild service under server', () => {
    const table = parseProcessTable([
      '  500     1 node /bin/pnpm stable:serve:source',
      '  501   500 node /bin/pnpm --filter @manor/server start',
      '  502   501 sh -c node scripts/build-mcp.mjs && tsx src/main.ts',
      '  503   502 node /repo/node_modules/tsx/dist/cli.mjs src/main.ts',
      '  504   503 node --require /repo/tsx/preflight.cjs src/main.ts',
      '  505   504 /repo/node_modules/@esbuild/bin/esbuild --service=0.25.0 --ping',
      '  506   504 node /repo/apps/server/.mcp-build/43179/calendarMcp.mjs',
    ].join('\n'))

    const kinds = classifyProcesses(table, { serverPid: 504, desktopPid: null })
    for (const pid of [500, 501, 502, 503, 504, 505]) {
      expect(kinds.get(pid)).toBe('server')
    }
    expect(kinds.get(506)).toBe('connector_helpers')
  })

  it('keeps a desktop-spawned bundled server in server rather than desktop_utility', () => {
    const table = parseProcessTable([
      '  100     1 /Applications/Manor.app/Contents/MacOS/Manor',
      '  110   100 /Applications/Manor.app/Contents/MacOS/Manor --optimize-for-size /Applications/Manor.app/Contents/Resources/server/dist/main.mjs',
      '  111   110 /Applications/Manor.app/Contents/MacOS/Manor /Applications/Manor.app/Contents/Resources/server/mcp/remindersMcp.mjs',
    ].join('\n'))

    const kinds = classifyProcesses(table, { serverPid: 110, desktopPid: 100 })
    expect(kinds.get(100)).toBe('desktop_main')
    expect(kinds.get(110)).toBe('server')
    expect(kinds.get(111)).toBe('connector_helpers')
  })
})

describe('memoryRecorder privacy and growth analysis', () => {
  it('records only timestamps, fixed process kinds, counts, and MB numbers', () => {
    const kinds = new Map<number, string>([
      [10, 'main_window'],
      [11, 'browser_pages'],
      [12, 'browser_pages'],
      [20, 'server'],
    ])
    const bytes = new Map<number, number>([
      [10, 200 * 1024 * 1024],
      [11, 150 * 1024 * 1024],
      [12, 100 * 1024 * 1024],
      [20, 60 * 1024 * 1024],
    ])
    const sample = buildSample(kinds, bytes, Date.UTC(2026, 11, 8, 12, 0, 0))
    expect(Object.keys(sample).sort()).toEqual(['kinds', 'procs', 't', 'totalMb', 'ts'])
    expect(Object.keys(sample.kinds).sort()).toEqual([...PROCESS_KINDS].sort())
    expect(sample.totalMb).toBe(510)
    expect(sample.procs).toBe(4)
    expect(sample.kinds.browser_pages).toEqual({ mb: 250, count: 2 })
    expect(sample.kinds.graphics).toEqual({ mb: 0, count: 0 })
  })

  it('distinguishes a leak from a high plateau, a fluctuating burst, and a short span', () => {
    const base = Date.UTC(2026, 11, 8, 8, 0, 0)
    const hour = 3_600_000
    const makeSample = (hours: number, overrides: Record<string, number>) => {
      const kinds = Object.fromEntries(PROCESS_KINDS.map((k: string) => [k, { mb: overrides[k] ?? 0, count: overrides[k] ? 1 : 0 }]))
      const totalMb = Number(Object.values(kinds).reduce((acc, v) => acc + v.mb, 0).toFixed(1))
      return {
        ts: new Date(base + hours * hour).toISOString(),
        t: base + hours * hour,
        totalMb,
        procs: 5,
        kinds,
      }
    }

    // 12 hourly samples:
    // - server: leaks +15 MB/hr linearly in 1 process (50 -> 215 MB)
    // - main_window: ramps 150 -> 400 in first 2h, then settles at 400 MB plateau
    // - browser_pages: bursts up to 900 MB mid-day, then drops back to 300 MB
    // - connector_helpers: adds 1 steady 100 MB process per hour (count-driven, not a leak)
    // - graphics: steady ~120 MB
    const samples = Array.from({ length: 12 }, (_, h) => {
      const sample = makeSample(h, {
        server: 50 + h * 15,
        main_window: h === 0 ? 150 : h === 1 ? 300 : 400,
        browser_pages: h >= 4 && h <= 6 ? 900 : 300,
        graphics: 120 + (h % 2) * 2,
      })
      sample.kinds.connector_helpers = { mb: (h + 1) * 100, count: h + 1 }
      sample.totalMb = Number(Object.values(sample.kinds).reduce((acc, v: { mb: number }) => acc + v.mb, 0).toFixed(1))
      sample.procs = Object.values(sample.kinds).reduce((acc, v: { count: number }) => acc + v.count, 0)
      return sample
    })

    const analysis = analyzeSamples(samples)
    expect(analysis.spanHours).toBe(11)
    expect(analysis.kinds.server.verdict).toBe('growing (possible leak)')
    expect(analysis.kinds.server.slopeMbPerHr).toBeCloseTo(15, 1)
    expect(analysis.kinds.connector_helpers.verdict).toBe('growing (more procs)')
    expect(analysis.kinds.connector_helpers.startCount).toBe(2)
    expect(analysis.kinds.connector_helpers.endCount).toBe(11)
    expect(analysis.kinds.main_window.verdict).toBe('plateau (settled)')
    expect(analysis.kinds.browser_pages.verdict).toBe('fluctuating (recovers)')
    expect(analysis.kinds.graphics.verdict).toBe('stable')

    const report = formatReport(analysis)
    expect(report).toContain('growing (possible leak)')
    expect(report).toContain('growing (more procs)')
    expect(report).toContain('plateau (settled)')
    expect(report).toContain('Timeline (MB):')

    const shortAnalysis = analyzeSamples(samples.slice(0, 3).map((s, i) => ({ ...s, t: base + i * 60_000 })))
    expect(shortAnalysis.total.verdict).toBe('too short')
    expect(formatReport(shortAnalysis)).toContain('under 1 hour')
    expect(formatReport(shortAnalysis)).toContain('n/a')
    expect(slopeMbPerHour([[0, 100], [2, 130]])).toBe(15)

    const minutes = analyzeSamples(Array.from({ length: 48 }, (_, i) => ({ ...samples[0]!, t: base + i * 60_000 })))
    expect(minutes.timeline.length).toBeLessThanOrEqual(24)
  })

  it('installs and removes a StartInterval LaunchAgent plist cleanly in --no-load mode using Manor\'s own Node', () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'manor-memrec-test-'))
    const home = path.join(tmpDir, 'home')
    const otherBin = seedCompetingNodeBin(tmpDir)
    const manorBin = seedFakeManorNode(home)

    const plist = path.join(tmpDir, 'test.plist')
    const out = path.join(tmpDir, 'mem.jsonl')
    const env = {
      ...process.env,
      HOME: home,
      MANOR_TOOLS_DIR: '',
      PATH: `${otherBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    }

    execFileSync(process.execPath, [RECORDER_SCRIPT, '--install', '--no-load', '--interval', '300', '--plist', plist, '--out', out], {
      env,
      stdio: 'ignore',
    })
    expect(existsSync(plist)).toBe(true)
    const xml = readFileSync(plist, 'utf8')
    expect(xml).toContain('<key>StartInterval</key>')
    expect(xml).toContain('<integer>300</integer>')
    expect(xml).toContain('<string>--once</string>')
    expect(xml).toContain(out)
    expect(xml).toContain(`<string>${path.join(manorBin, 'node')}</string>`)
    expect(xml).toContain(`<string>${manorBin}:/usr/bin:/bin:/usr/sbin:/sbin</string>`)
    expect(xml).not.toContain(otherBin)

    writeFileSync(out, '{"ts":"2026-12-08T12:00:00.000Z","t":1,"totalMb":100,"procs":1,"kinds":{}}\n')
    execFileSync(process.execPath, [RECORDER_SCRIPT, '--uninstall', '--no-load', '--plist', plist, '--out', out], {
      env,
      stdio: 'ignore',
    })
    expect(existsSync(plist)).toBe(false)
    // Samples are preserved unless --purge is passed.
    expect(existsSync(out)).toBe(true)
  })
})

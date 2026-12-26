import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkPrepRegression,
  checkPrepRegressionFile,
  formatPrepRegressionWarning,
  parseStageLog,
  watchPrepRegression,
  type StageLogEntry,
} from '../src/prepRegression.js'

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0)
const DAY = 86_400_000

function entry(daysAgo: number, inputPrepared: number, extra: Partial<StageLogEntry> = {}): StageLogEntry {
  return {
    at: new Date(NOW - daysAgo * DAY).toISOString(),
    single: true,
    stagesMs: { inputPrepared },
    ...extra,
  }
}

function spread(startDayAgo: number, endDayAgo: number, values: readonly number[], extra: Partial<StageLogEntry> = {}): StageLogEntry[] {
  return values.map((ms, i) => {
    const t = values.length === 1 ? startDayAgo : startDayAgo + ((endDayAgo - startDayAgo) * i) / (values.length - 1)
    return entry(t, ms, extra)
  })
}

describe('turn preparation regression check', () => {
  it('flags a slow sample where recent p90 regresses against the earlier baseline and names top steps', () => {
    const baseline = spread(20, 8, [600, 650, 700, 750, 800, 820, 850, 900, 950, 1000, 1100, 1200])
    const recent = spread(6, 0.2, [700, 750, 800, 850, 900, 950, 1100, 1200, 4800, 5200, 5600, 6100], {
      prepStepsMs: { threadSessions: 4900, contextBundles: 50, storeSetup: 4 },
    })
    const dmBaseline = spread(20, 8, [220, 240, 250, 260, 280, 300, 310, 320, 350, 380], { single: false })
    const dmRecent = spread(6, 0.2, [230, 250, 260, 270, 290, 310, 330, 340, 360, 400], { single: false })

    const report = checkPrepRegression([...baseline, ...recent, ...dmBaseline, ...dmRecent], NOW)
    expect(report.regressed).toBe(true)
    const single = report.cohorts.find((c) => c.cohort === 'single')!
    const other = report.cohorts.find((c) => c.cohort === 'other')!
    expect(single.status).toBe('regressed')
    expect(single.baseline.p90).toBeLessThanOrEqual(1200)
    expect(single.recent.p90).toBeGreaterThanOrEqual(5200)
    expect(single.topSteps[0]).toEqual({ step: 'threadSessions', p90: 4900 })
    expect(other.status).toBe('ok')

    const warning = formatPrepRegressionWarning(report)
    expect(warning).toContain('Sessions')
    expect(warning).toContain('threadSessions 4900ms')
    expect(warning).not.toContain('DMs/groups')
  })

  it('passes a normal sample and ignores small absolute jitter on already fast turns', () => {
    const baseline = spread(20, 8, [120, 140, 150, 160, 170, 180, 190, 200, 220, 250])
    // At least 2x on p50/p90, but delta is well below the 500ms / 1000ms floors.
    const recent = spread(6, 0.2, [250, 280, 300, 320, 340, 360, 380, 400, 460, 520])

    const report = checkPrepRegression([...baseline, ...recent], NOW)
    expect(report.regressed).toBe(false)
    expect(report.cohorts.find((c) => c.cohort === 'single')?.status).toBe('ok')
    expect(formatPrepRegressionWarning(report)).toBeUndefined()
  })

  it('excludes retry attempts and legacy >= 60s outliers, while catching new >= 60s first attempts', () => {
    const baseline = spread(20, 8, [500, 520, 540, 560, 580, 600, 620, 640, 660, 700])
    const recent = [
      ...spread(6, 0.5, [510, 530, 550, 570, 590, 610, 630, 650, 670, 710]),
      // Legacy lines without prepStepsMs at >= 60s are unlabelled retries and stay excluded.
      entry(2, 95_000),
      entry(1, 180_000),
      // Labelled retries are excluded even with prepStepsMs.
      entry(1, 65_000, { attempt: 2, prepStepsMs: { prepareAttempt: 2 } }),
    ]

    const okReport = checkPrepRegression([...baseline, ...recent], NOW)
    expect(okReport.regressed).toBe(false)
    expect(okReport.cohorts.find((c) => c.cohort === 'single')?.recent.count).toBe(10)

    // New-format first attempts with prepStepsMs at >= 60s represent real prep slowdowns and are flagged.
    const severeRecent = [
      ...spread(6, 1, [510, 530, 550, 570, 590, 610, 630], { prepStepsMs: { contextBundles: 400 } }),
      ...spread(0.9, 0.1, [65_000, 70_000, 75_000], { prepStepsMs: { threadGuard: 64_000 } }),
    ]
    const regressed = checkPrepRegression([...baseline, ...severeRecent], NOW)
    expect(regressed.regressed).toBe(true)
    const single = regressed.cohorts.find((c) => c.cohort === 'single')!
    expect(single.recent.count).toBe(10)
    expect(single.recent.p90).toBeGreaterThanOrEqual(65_000)
    expect(single.topSteps[0]?.step).toBe('threadGuard')
  })

  it('reports insufficient_data when a window has too few turns', () => {
    const report = checkPrepRegression(spread(3, 0.5, [6000, 6200, 6400]), NOW)
    expect(report.regressed).toBe(false)
    expect(report.cohorts.every((c) => c.status === 'insufficient_data')).toBe(true)
  })

  it('reads a jsonl log file, ignores malformed lines, and tolerates a missing file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'manor-prep-check-'))
    try {
      const missing = await checkPrepRegressionFile(path.join(dir, 'nope.jsonl'), NOW)
      expect(missing.regressed).toBe(false)

      const file = path.join(dir, 'turn-stages.jsonl')
      const lines = [
        ...spread(20, 8, [400, 420, 440, 460, 480, 500, 520, 540, 560, 600]).map((e) => JSON.stringify(e)),
        '{not valid json',
        '',
        ...spread(6, 0.2, [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 2100, 2400]).map((e) => JSON.stringify(e)),
      ]
      await writeFile(file, `${lines.join('\n')}\n`, 'utf8')
      expect(parseStageLog(lines.join('\n'))).toHaveLength(20)
      const report = await checkPrepRegressionFile(file, NOW)
      expect(report.regressed).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rereads the log at most once a day and warns when a check finds a slowdown', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'manor-prep-watch-'))
    try {
      const file = path.join(dir, 'turn-stages.jsonl')
      const log = (recent: readonly number[]) => writeFile(file, [
        ...spread(20, 8, [400, 420, 440, 460, 480, 500, 520, 540, 560, 600]),
        ...spread(6, 0.2, recent),
      ].map((e) => JSON.stringify(e)).join('\n'), 'utf8')
      const warnings: string[] = []
      const watch = watchPrepRegression(file, (line) => warnings.push(line))
      expect(watch.latest()).toBeUndefined()

      await log([410, 430, 450, 470, 490, 510, 530, 550, 570, 610])
      await watch.refresh(NOW)
      expect(watch.latest()?.regressed).toBe(false)
      expect(warnings).toEqual([])

      // The log slowed down, but the last check is under a day old.
      await log([1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 2100, 2400])
      await watch.refresh(NOW + DAY - 1)
      expect(watch.latest()?.regressed).toBe(false)

      await watch.refresh(NOW + DAY)
      expect(watch.latest()?.regressed).toBe(true)
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('Sessions')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

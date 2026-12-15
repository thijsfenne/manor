import { readFile } from 'node:fs/promises'

/** One line of `turn-stages.jsonl`, as far as this check reads it. Never message content. */
export interface StageLogEntry {
  at: string
  single?: boolean
  attempt?: number
  stagesMs?: { inputPrepared?: number }
  prepStepsMs?: Record<string, number>
}

/** Single Sessions are checked apart from DMs and groups, so one cannot mask the other. */
export type PrepCohort = 'single' | 'other'

export const COHORT_LABEL: Record<PrepCohort, string> = { single: 'Sessions', other: 'DMs/groups' }

export interface WindowStats {
  count: number
  p50: number
  p90: number
}

export interface StepSummary {
  step: string
  p90: number
}

export interface CohortPrepCheck {
  cohort: PrepCohort
  status: 'ok' | 'regressed' | 'insufficient_data'
  recent: WindowStats
  baseline: WindowStats
  /** Recent over baseline; null without a baseline to divide by. */
  p50Ratio: number | null
  p90Ratio: number | null
  /** The slowest steps of a regressed cohort's recent turns, slowest first. */
  topSteps: StepSummary[]
}

export interface PrepRegressionReport {
  checkedAt: string
  regressed: boolean
  cohorts: CohortPrepCheck[]
}

const DAY_MS = 86_400_000
const RECENT_DAYS = 7
const BASELINE_DAYS = 21
const MIN_SAMPLES = 10
/** Cutoff for lines from before `prepStepsMs`, which did not label their retries. */
const LEGACY_MAX_PREP_MS = 60_000

/** A percentile regressed when it at least doubled and grew by more than jitter on a fast turn. */
const RATIO_THRESHOLD = 2
const P50_DELTA_FLOOR_MS = 500
const P90_DELTA_FLOOR_MS = 1_000

/** One counted turn: its preparation time and, on newer lines, the steps inside it. */
interface Sample {
  prepMs: number
  stepsMs: Record<string, number> | undefined
}

const ascending = (a: number, b: number) => a - b

const isDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/** Nearest-rank percentile of ascending values, 0 when there are none. */
function percentile(sorted: readonly number[], p: number): number {
  return Math.round(sorted.at(Math.max(0, Math.ceil(sorted.length * p) - 1)) ?? 0)
}

function summarize(samples: readonly Sample[]): WindowStats {
  const sorted = samples.map((sample) => sample.prepMs).sort(ascending)
  return { count: sorted.length, p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) }
}

/** The three steps with the highest p90 among the samples that carry step timings. */
function slowestSteps(samples: readonly Sample[]): StepSummary[] {
  const byStep = new Map<string, number[]>()
  for (const { stepsMs } of samples) {
    for (const [step, ms] of Object.entries(stepsMs ?? {})) {
      if (!isDuration(ms)) continue
      const values = byStep.get(step) ?? []
      values.push(ms)
      byStep.set(step, values)
    }
  }
  return [...byStep]
    .map(([step, values]) => ({ step, p90: percentile(values.sort(ascending), 0.9) }))
    .filter(({ p90 }) => p90 > 0)
    .sort((a, b) => b.p90 - a.p90)
    .slice(0, 3)
}

/** Parses `turn-stages.jsonl` text, skipping blank or malformed lines. */
export function parseStageLog(raw: string): StageLogEntry[] {
  const entries: StageLogEntry[] = []
  for (const line of raw.split('\n')) {
    if (line.trim().length === 0) continue
    try {
      const parsed = JSON.parse(line) as StageLogEntry | null
      if (typeof parsed === 'object' && typeof parsed?.at === 'string') entries.push(parsed)
    } catch {
      // A line cut short by a crash; the rest of the log still counts.
    }
  }
  return entries
}

/** A first attempt's preparation time, or undefined for a line the check must not count. */
function prepMsOf(entry: StageLogEntry): number | undefined {
  if (entry.attempt !== undefined && entry.attempt > 1) return undefined
  const prepMs = entry.stagesMs?.inputPrepared
  if (!isDuration(prepMs)) return undefined
  // An unlabelled retry on an older line shows up as a wait of minutes. A line with
  // `prepStepsMs` labels its retries, so a first attempt that slow is real preparation.
  if (entry.prepStepsMs === undefined && prepMs >= LEGACY_MAX_PREP_MS) return undefined
  return prepMs
}

const ratio = (recent: number, baseline: number) =>
  baseline > 0 ? Number((recent / baseline).toFixed(2)) : null

const slowedDown = (recent: number, baseline: number, floorMs: number) =>
  baseline > 0 && recent >= baseline * RATIO_THRESHOLD && recent - baseline >= floorMs

function checkCohort(cohort: PrepCohort, recentSamples: readonly Sample[], baselineSamples: readonly Sample[]): CohortPrepCheck {
  const recent = summarize(recentSamples)
  const baseline = summarize(baselineSamples)
  const enough = recent.count >= MIN_SAMPLES && baseline.count >= MIN_SAMPLES
  const regressed = enough && (
    slowedDown(recent.p90, baseline.p90, P90_DELTA_FLOOR_MS) ||
    slowedDown(recent.p50, baseline.p50, P50_DELTA_FLOOR_MS)
  )
  return {
    cohort,
    status: !enough ? 'insufficient_data' : regressed ? 'regressed' : 'ok',
    recent,
    baseline,
    p50Ratio: enough ? ratio(recent.p50, baseline.p50) : null,
    p90Ratio: enough ? ratio(recent.p90, baseline.p90) : null,
    topSteps: regressed ? slowestSteps(recentSamples) : [],
  }
}

/**
 * Compares the `inputPrepared` latency of the last week against the three weeks before
 * it, per cohort. Retries never count: only a turn's first attempt waits on preparation.
 */
export function checkPrepRegression(entries: readonly StageLogEntry[], now = Date.now()): PrepRegressionReport {
  const recentStart = now - RECENT_DAYS * DAY_MS
  const baselineStart = recentStart - BASELINE_DAYS * DAY_MS
  const windows: Record<PrepCohort, { recent: Sample[]; baseline: Sample[] }> = {
    single: { recent: [], baseline: [] },
    other: { recent: [], baseline: [] },
  }
  for (const entry of entries) {
    const prepMs = prepMsOf(entry)
    if (prepMs === undefined) continue
    const at = Date.parse(entry.at)
    if (!Number.isFinite(at) || at < baselineStart || at > now) continue
    const cohort = windows[entry.single === true ? 'single' : 'other']
    const window = at >= recentStart ? cohort.recent : cohort.baseline
    window.push({ prepMs, stepsMs: entry.prepStepsMs })
  }
  const cohorts = (['single', 'other'] as const)
    .map((cohort) => checkCohort(cohort, windows[cohort].recent, windows[cohort].baseline))
  return {
    checkedAt: new Date(now).toISOString(),
    regressed: cohorts.some((cohort) => cohort.status === 'regressed'),
    cohorts,
  }
}

/** One warning line that names every regressed cohort, or undefined when none regressed. */
export function formatPrepRegressionWarning(report: PrepRegressionReport): string | undefined {
  const parts = report.cohorts
    .filter((cohort) => cohort.status === 'regressed')
    .map(({ cohort, recent, baseline, topSteps }) => {
      const steps = topSteps.length === 0
        ? ''
        : ` (top steps p90: ${topSteps.map(({ step, p90 }) => `${step} ${p90}ms`).join(', ')})`
      return `${COHORT_LABEL[cohort]} p50 ${baseline.p50}->${recent.p50}ms, p90 ${baseline.p90}->${recent.p90}ms (n=${recent.count} vs ${baseline.count})${steps}`
    })
  return parts.length === 0 ? undefined : `[manor] Turn preparation slowed down: ${parts.join('; ')}`
}

/** Checks the log at `filePath`. A log that does not exist yet reads as no turns. */
export async function checkPrepRegressionFile(filePath: string, now = Date.now()): Promise<PrepRegressionReport> {
  const raw = await readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return checkPrepRegression(parseStageLog(raw), now)
}

/**
 * Keeps the latest check of one stage log and warns when a check finds a slowdown.
 * `refresh` rereads the log at most once a day, so it is cheap to call after every turn.
 */
export function watchPrepRegression(filePath: string, warn: (line: string) => void = console.warn) {
  let latest: PrepRegressionReport | undefined
  let checkedAt = 0
  return {
    latest: () => latest,
    async refresh(now = Date.now()): Promise<void> {
      if (now - checkedAt < DAY_MS) return
      checkedAt = now
      try {
        latest = await checkPrepRegressionFile(filePath, now)
        const warning = formatPrepRegressionWarning(latest)
        if (warning !== undefined) warn(warning)
      } catch {
        // Best effort: an unreadable log keeps the previous report.
      }
    },
  }
}

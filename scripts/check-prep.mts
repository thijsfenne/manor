/**
 * Local check for turn preparation latency regressions in `~/.manor/logs/turn-stages.jsonl`.
 * Exits 0 when normal or insufficient data, 1 when a clear slowdown is detected.
 *
 * Usage:
 *   pnpm prep:check
 *   pnpm prep:check /path/to/turn-stages.jsonl
 */
import os from 'node:os'
import path from 'node:path'
import { COHORT_LABEL, checkPrepRegressionFile, formatPrepRegressionWarning } from '../apps/server/src/prepRegression.ts'

const target = process.argv[2] ?? path.join(os.homedir(), '.manor', 'logs', 'turn-stages.jsonl')
const report = await checkPrepRegressionFile(target)

for (const { cohort, status, recent, baseline, p50Ratio, p90Ratio, topSteps } of report.cohorts) {
  const label = COHORT_LABEL[cohort].padEnd(10)
  if (status === 'insufficient_data') {
    console.log(`${label}  insufficient_data (recent n=${recent.count}, baseline n=${baseline.count})`)
    continue
  }
  const steps = topSteps.length === 0 ? '' : `  top: ${topSteps.map(({ step, p90 }) => `${step}=${p90}ms`).join(', ')}`
  console.log(
    `${label}  ${status.toUpperCase().padEnd(9)}  p50 ${baseline.p50} -> ${recent.p50} ms (${p50Ratio ?? '-'}x)  p90 ${baseline.p90} -> ${recent.p90} ms (${p90Ratio ?? '-'}x)  n=${recent.count}/${baseline.count}${steps}`,
  )
}

const warning = formatPrepRegressionWarning(report)
if (warning !== undefined) {
  console.error(warning)
  process.exitCode = 1
}

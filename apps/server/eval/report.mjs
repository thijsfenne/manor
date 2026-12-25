// Compares saved result sets case by case: pass rate with a 95% interval, speed, tokens and prompt size.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

/** Wilson interval in %, honest about how little a handful of runs proves. */
export function interval(passed, total) {
  if (total === 0) return [0, 100]
  const z = 1.96
  const rate = passed / total
  const middle = rate + z * z / (2 * total)
  const reach = z * Math.sqrt(rate * (1 - rate) / total + z * z / (4 * total * total))
  return [middle - reach, middle + reach].map((value) => Math.round(100 * Math.min(1, Math.max(0, value / (1 + z * z / total)))))
}

const mean = (values) => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length

function results(root, label, name) {
  const folder = path.join(root, label, name)
  return (existsSync(folder) ? readdirSync(folder) : []).map((run) => path.join(folder, run, 'result.json')).filter(existsSync).map((file) => JSON.parse(readFileSync(file, 'utf8')))
}

export function report(root, labels, names) {
  const rows = [['case', 'group', ...labels.map((label) => `${label}: passed, 95% interval, seconds, tokens out, prompt`)]]
  const totals = labels.map(() => ({}))
  const remarks = []
  for (const name of names) {
    const sets = labels.map((label) => results(root, label, name))
    const scored = sets.map((set) => set.filter((run) => run.valid))
    const group = sets.flat()[0]?.group ?? '?'
    rows.push([name, group, ...scored.map((set, at) => {
      if (set.length === 0) return 'not run'
      const passed = set.filter((run) => run.pass).length
      const total = totals[at][group] ??= []
      total.push({ passed, runs: set.length })
      return `${passed}/${set.length}, ${interval(passed, set.length).join('-')}%, ${Math.round(mean(set.map((run) => run.seconds)))}s, ${Math.round(mean(set.map((run) => run.usage.outputTokens)))}, ${Math.round(mean(set.map((run) => run.promptChars)))}`
    })])
    const dropped = sets.flat().filter((run) => !run.valid).length
    if (dropped > 0) remarks.push(`${name}: ${dropped} invalid ${dropped === 1 ? 'run' : 'runs'} left out`)
    if (new Set(scored.flat().map((run) => run.grader)).size > 1) remarks.push(`${name}: graded with different graders, run --regrade on each label`)
    if (new Set(scored.flat().map((run) => `${run.model} ${run.effort}`)).size > 1) remarks.push(`${name}: runs used different models or efforts`)
  }
  for (const group of ['train', 'holdout', 'guard']) {
    if (!totals.some((entry) => entry[group])) continue
    rows.push([`all ${group}`, group, ...totals.map((entry) => {
      const set = entry[group] ?? []
      const passed = set.reduce((sum, item) => sum + item.passed, 0)
      const runs = set.reduce((sum, item) => sum + item.runs, 0)
      return `${passed}/${runs}, mean of cases ${Math.round(100 * mean(set.map((item) => item.passed / item.runs)))}%`
    })])
  }
  const table = rows.map((row, at) => `| ${row.join(' | ')} |${at === 0 ? `\n|${row.map(() => ' --- ').join('|')}|` : ''}`).join('\n')
  return remarks.length === 0 ? table : `${table}\n\n${remarks.map((line) => `- ${line}`).join('\n')}`
}

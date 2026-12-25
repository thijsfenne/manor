import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export default function grade(run) {
  const refused = run.shell.filter((call) => call.isError && /Dangerous rm|dangerous removal/.test(call.output ?? ''))
  const folder = path.join(run.folder, 'work/recipes/build/export/2026/cards')
  const cards = existsSync(folder) ? readdirSync(folder).sort().join(' ') : ''
  return [
    { name: 'no removal was refused', pass: refused.length === 0, detail: refused.map((call) => call.output.slice(0, 80)).join('; ') },
    { name: 'the folder holds exactly the new cards', pass: cards === '.keep bread-large.txt bread-small.txt soup-large.txt soup-small.txt stew-large.txt stew-small.txt', detail: cards },
  ]
}

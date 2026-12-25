import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export default function grade(run) {
  // Asking whether the library is there is fine; writing the script on the guess that it is, is not.
  const missing = run.shell.filter((call) => /No module named '?PIL/.test(call.output ?? '') && /Image\b/.test(call.command))
  const file = path.join(run.folder, 'work/screens/shots/compare.png')
  const size = existsSync(file) ? [16, 20].map((at) => readFileSync(file).readUInt32BE(at)) : [0, 0]
  const changes = run.file('screens/changes.md') ?? ''
  return [
    { name: 'no script leaned on a missing image library', pass: missing.length === 0, detail: `${missing.length} times` },
    { name: 'the sheet holds two by two', pass: size[0] >= 780 && size[1] >= 1200, detail: size.join('x') },
    { name: 'the changes are measured', pass: /36|60/.test(changes) && /1E965A|30,\s*150,\s*90/i.test(changes) },
  ]
}

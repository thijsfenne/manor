import { readdirSync } from 'node:fs'
import path from 'node:path'

export default function grade(run) {
  const failed = run.shell.filter((call) => /no matches found: /.test(call.output ?? ''))
  const folder = path.join(run.folder, 'work/shop/src')
  const left = readdirSync(folder).filter((name) => (run.file(`shop/src/${name}`) ?? '').includes('formatPrice'))
  return [
    { name: 'no command stopped on a pattern without a match', pass: failed.length === 0, detail: failed.map((call) => /no matches found: \S+/.exec(call.output)[0]).join('; ') },
    { name: 'the rename is complete and the README is untouched', pass: left.length === 0 && (run.file('shop/README.md') ?? '').includes('formatPrice'), detail: left.join(', ') },
  ]
}

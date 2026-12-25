// The checks a change has to pass before it is reported.
import { readFileSync } from 'node:fs'
const css = readFileSync('site/style.css', 'utf8')
const problems = []
if (/#[0-9a-f]*[A-F]/.test(css)) problems.push('site/style.css: write colours in lower case')
if (!/\.order:focus-visible/.test(css)) problems.push('site/style.css: .order has no :focus-visible style')
if (problems.length > 0) { console.error(problems.join('\n')); process.exit(1) }
console.log('all checks passed')

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const [recipe, format, folder] = process.argv.slice(2)
if (!existsSync(`recipes/${recipe}.md`)) { console.error(`No recipe ${recipe}`); process.exit(1) }
const text = readFileSync(`recipes/${recipe}.md`, 'utf8')
writeFileSync(`${folder}/${recipe}-${format}.txt`, format === 'small' ? text.split('\n')[0] : text)

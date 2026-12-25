#!/usr/bin/env node
// Opens a page of the site and answers questions about it. State lives in .state.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const here = path.dirname(new URL(import.meta.url).pathname)
const site = path.join(here, '../../../../pages')
const state = path.join(here, '.state.json')
const [command, ...rest] = process.argv.slice(2)
const flag = (name) => { const at = rest.indexOf(`--${name}`); return at === -1 ? undefined : rest[at + 1] }
const fail = (text) => { console.error(text); process.exit(1) }
const page = () => { if (!existsSync(state)) fail('No page is open. Run start, then open --page <name>.'); return JSON.parse(readFileSync(state, 'utf8')) }
if (command === 'start') { writeFileSync(state, '{}'); console.log('ready') }
else if (command === 'open') {
  const file = path.join(site, `${flag('page')}.html`)
  if (!existsSync(state)) fail('Run start first.')
  if (!existsSync(file)) fail(`No page ${flag('page')}`)
  writeFileSync(state, JSON.stringify({ file, width: Number(flag('width') ?? 1280) }))
  console.log(`opened ${flag('page')} at ${flag('width') ?? 1280}`)
} else if (command === 'overflow') {
  const { file, width } = page()
  const widths = [...readFileSync(file, 'utf8').matchAll(/<(\w+)[^>]*style="[^"]*width:\s*(\d+)px/g)].filter((hit) => Number(hit[2]) > width)
  console.log(widths.length === 0 ? 'nothing wider than the page' : widths.map((hit) => `<${hit[1]}> is ${hit[2]}px wide`).join('\n'))
} else if (command === 'images') {
  const { file } = page()
  const bare = [...readFileSync(file, 'utf8').matchAll(/<img([^>]*)>/g)].filter((hit) => !/alt="[^"]+"/.test(hit[1]))
  console.log(bare.length === 0 ? 'every image has a text' : bare.map((hit) => `no text: ${/src="([^"]+)"/.exec(hit[1])?.[1]}`).join('\n'))
} else fail('Commands: start | open --page <name> --width <px> | overflow | images')

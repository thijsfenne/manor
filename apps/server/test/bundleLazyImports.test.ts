import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { serverDir } from './serverProcess.js'

// Reads the minified bundle, not the source: a CommonJS package imported lazily has its
// named exports under Node, but only a default export as a chunk of the split bundle.
const out = mkdtempSync(path.join(os.tmpdir(), 'manor-lazy-imports-'))
const dist = path.join(out, 'dist')

beforeAll(() => {
  execFileSync(process.execPath, [path.join(serverDir, 'scripts/build-bundle.mjs'), out], { stdio: ['ignore', 'ignore', 'inherit'] })
}, 60_000)
afterAll(() => rmSync(out, { recursive: true, force: true }))

it('gives every lazy import in the built server the exports it takes', async () => {
  const main = readFileSync(path.join(dist, 'main.mjs'), 'utf8')
  const taken = [
    ...[...main.matchAll(/\{([^{}]*)\}=await import\("(\.\/chunks\/[^"]+)"\)/g)].map(([, names, chunk]) => ({ names, chunk })),
    ...[...main.matchAll(/import\("(\.\/chunks\/[^"]+)"\)\.then\(\(\{([^{}]*)\}\)/g)].map(([, chunk, names]) => ({ names, chunk })),
  ]
  // A lazy import written in another form would go unchecked, so it fails here instead.
  expect(taken).toHaveLength(main.match(/import\("\.\/chunks\//g)?.length ?? 0)
  expect(taken.length).toBeGreaterThan(0)

  const missing: string[] = []
  for (const { names = '', chunk = '' } of taken) {
    const module = await import(/* @vite-ignore */ pathToFileURL(path.join(dist, chunk)).href) as Record<string, unknown>
    for (const name of names.split(',').map((entry) => entry.split(':')[0]!.trim())) {
      if (module[name] === undefined) missing.push(`${name} from ${chunk}`)
    }
  }
  expect(missing).toEqual([])
})

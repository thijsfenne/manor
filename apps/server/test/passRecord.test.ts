import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const hooks = fileURLToPath(new URL('../../../.githooks/', import.meta.url))
const repoRoot = path.resolve(hooks, '..')

interface Suite { dir: string; name: string; mode: 'full' | 'files'; files: string[] }
const { snapshotKeys } = await import(pathToFileURL(path.join(hooks, 'affected-tests.mjs')).href) as {
  snapshotKeys: (root: string, index: string, changed: string[], options?: { env?: NodeJS.ProcessEnv }) => { keys: unknown; byDir: Map<string, unknown> } | null
}
const { RUNTIME_INPUTS, loadPasses, readsFingerprint, savePasses, splitSuite } = await import(pathToFileURL(path.join(hooks, 'pass-record.mjs')).href) as {
  RUNTIME_INPUTS: Record<string, { reads: string }>
  readsFingerprint: (src: string) => string
  loadPasses: (file: string, now?: number) => Map<string, number>
  savePasses: (file: string, keys: string[], now?: number) => void
  splitSuite: (suite: Suite, pkg: unknown, keys: unknown, passes: Map<string, number>) => { run: Suite | null; record: string[] }
}

let fixture: string
let root: string
let passes: string

const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  writeFileSync(path.join(root, rel), text)
}

beforeEach(() => {
  fixture = mkdtempSync(path.join(os.tmpdir(), 'manor-pass-record-'))
  root = path.join(fixture, 'snapshot')
  passes = path.join(fixture, 'passes.json')
  write('package.json', '{"private":true}')
  write('pnpm-lock.yaml', 'lockfileVersion: 9\n')
  write('README.md', '# Demo\n')
  write('apps/demo/package.json', '{"name":"@demo/app","scripts":{"test":"vitest run"},"dependencies":{"@demo/lib":"workspace:*"}}')
  write('apps/demo/vitest.config.ts', "export default { test: { setupFiles: ['./test/setup.ts'] } }\n")
  write('apps/demo/test/setup.ts', 'export {}\n')
  write('apps/demo/data.json', '{}')
  write('apps/demo/src/a.ts', "import { deep } from '@demo/lib/deep'\nexport const a = deep\n")
  write('apps/demo/src/b.ts', 'export const b = 1\n')
  write('apps/demo/test/a.test.ts', "import { a } from '../src/a.js'\nexport default a\n")
  write('apps/demo/test/b.test.ts', "import type { b } from '../src/b.js'\nexport type B = typeof b\n")
  write('apps/demo/test/reader.test.ts', "import { readFileSync } from 'node:fs'\nreadFileSync(new URL('../src/b.ts', import.meta.url))\n")
  write('packages/lib/package.json', '{"name":"@demo/lib","exports":{"./deep":"./src/deep.ts"}}')
  write('packages/lib/src/deep.ts', "export * from './deeper.js'\n")
  write('packages/lib/src/deeper.ts', 'export const deep = 1\n')
})

afterEach(() => rmSync(fixture, { recursive: true, force: true }))

const ALL = ['a', 'b', 'reader']

/** What `git ls-files --stage -z` prints for the snapshot. */
const index = () => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => {
    const file = path.join(entry.parentPath, entry.name)
    return `100644 ${createHash('sha1').update(readFileSync(file)).digest('hex')} 0\t${path.relative(root, file)}\0`
  }).join('')

/** One passing hook run over the whole demo suite. Answers with the test files it had to start. */
function hook({ env = {}, now = Date.now() }: { env?: NodeJS.ProcessEnv; now?: number } = {}): string[] {
  const planned = snapshotKeys(root, index(), ['pnpm-lock.yaml'], { env })!
  const suite: Suite = { dir: 'apps/demo', name: '@demo/app', mode: 'full', files: [] }
  const { run, record } = splitSuite(suite, planned.byDir.get('apps/demo'), planned.keys, loadPasses(passes, now))
  savePasses(passes, record, now)
  if (run === null) return []
  return run.mode === 'full' ? ALL : run.files.map((file) => path.basename(file, '.test.ts'))
}

/** The planner as pre-commit starts it, with a `pnpm` that notes its arguments and fails when the snapshot holds FAIL. */
function command(indexText = index(), settings: NodeJS.ProcessEnv = {}): { ran: string[]; code: number | null; stderr: string } {
  const ran = path.join(fixture, 'ran')
  rmSync(ran, { force: true })
  writeFileSync(path.join(fixture, 'pnpm'), `#!/bin/sh\necho "$*\${MANOR_CLAUDE_AUTOCOMPACT}" >> '${ran}'\n[ ! -f FAIL ]\n`)
  chmodSync(path.join(fixture, 'pnpm'), 0o755)
  writeFileSync(path.join(fixture, 'index'), indexText)
  writeFileSync(path.join(fixture, 'staged'), 'pnpm-lock.yaml\0')
  const result = spawnSync(process.execPath, [
    path.join(hooks, 'affected-tests.mjs'), '--run', root, path.join(fixture, 'staged'),
    '--index', path.join(fixture, 'index'), '--passes', passes,
  ], { encoding: 'utf8', env: { ...process.env, ...settings, PATH: `${fixture}:${process.env.PATH}` } })
  return { ran: existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : [], code: result.status, stderr: result.stderr }
}

describe('the record of passed tests', () => {
  it('runs a suite once, not again on the same code, and only what changed after an edit', () => {
    expect(command()).toMatchObject({ ran: ['--stream --filter @demo/app test'], code: 0 })
    const again = command()
    expect(again).toMatchObject({ ran: [], code: 0 })
    expect(again.stderr).toContain('3 already passed on exactly this code')
    write('apps/demo/src/a.ts', 'export const a = 2\n')
    expect(command()).toMatchObject({ ran: ['--stream --filter @demo/app test test/a.test.ts test/reader.test.ts'], code: 0 })
  })

  it('never records a failed run', () => {
    write('FAIL', '')
    expect(command()).toMatchObject({ ran: ['--stream --filter @demo/app test'], code: 1 })
    expect(existsSync(passes)).toBe(false)
    expect(command()).toMatchObject({ ran: ['--stream --filter @demo/app test'], code: 1 })
  })

  it('gives the tests no setting of whoever commits, so a pass holds for every caller', () => {
    expect(command(index(), { MANOR_CLAUDE_AUTOCOMPACT: '150000' }).ran).toEqual(['--stream --filter @demo/app test'])
    expect(command().ran).toEqual([])
  })

  it('runs everything when the index is not one tree', () => {
    expect(command().ran).toHaveLength(1)
    const conflicted = command(index().replace(' 0\t', ' 1\t'))
    expect(conflicted.ran).toEqual(['--stream --filter @demo/app test'])
    expect(conflicted.stderr).not.toContain('already passed')
  })

  // Every row is an input of at least one test. `reader` finds files by path, so any change runs it.
  it.each([
    ['the test itself', 'apps/demo/test/a.test.ts', "import { a } from '../src/a.js'\nexport default [a]\n", ['a', 'reader']],
    ['code it imports', 'apps/demo/src/a.ts', "import { deep } from '@demo/lib/deep'\nexport const a = [deep]\n", ['a', 'reader']],
    ['code two packages away', 'packages/lib/src/deeper.ts', 'export const deep = 2\n', ['a', 'reader']],
    ['a type-only import', 'apps/demo/src/b.ts', 'export const b = 2\n', ['b', 'reader']],
    ['the lockfile', 'pnpm-lock.yaml', 'lockfileVersion: 9.1\n', ALL],
    ['the root manifest', 'package.json', '{"private":true,"pnpm":{}}', ALL],
    ['a manifest of another package', 'packages/lib/package.json', '{"name":"@demo/lib","type":"module","exports":{"./deep":"./src/deep.ts"}}', ALL],
    ['the Vitest config', 'apps/demo/vitest.config.ts', "export default { test: { setupFiles: ['./test/setup.ts'], globals: true } }\n", ALL],
    ['the setup file', 'apps/demo/test/setup.ts', 'export const changed = 1\n', ALL],
    ['a data file no import names', 'apps/demo/data.json', '{"changed":true}', ALL],
    ['a new tsconfig', 'apps/demo/tsconfig.json', '{}', ALL],
    ['the hook itself', '.githooks/affected-tests.mjs', '// changed\n', ALL],
    ['a patch of a dependency', 'patches/dep.patch', 'changed\n', ALL],
    ['prose', 'README.md', '# Changed\n', ['reader']],
  ])('runs the tests that can read %s again when it changes', (_, file, text, expected) => {
    expect(hook()).toEqual(ALL)
    write(file, text)
    expect(hook()).toEqual(expected)
    expect(hook()).toEqual([])
  })

  it.each([
    ['a path from the working directory', "import { readFileSync } from 'node:fs'\nreadFileSync('src/a.ts')\n"],
    ['process.cwd()', 'export const where = process.cwd()\n'],
    ['a computed import', 'export const load = (name: string) => import(name)\n'],
    ['an import that resolves to nothing', "import '../src/gone.js'\n"],
  ])('treats %s as reading the whole tree', (_, text) => {
    write('apps/demo/src/b.ts', text)
    expect(hook()).toEqual(ALL)
    write('README.md', '# Changed\n')
    expect(hook()).toEqual(['b', 'reader'])
  })

  it('counts a tracked file a string names', () => {
    write('apps/demo/src/b.ts', "export const sample = 'src/a.ts'\n")
    expect(hook()).toEqual(ALL)
    write('apps/demo/src/a.ts', 'export const a = 3\n')
    expect(hook()).toEqual(ALL)
  })

  it('runs everything when the environment steers the run, a pass is old or the record is damaged', () => {
    const now = Date.now()
    expect(hook({ now })).toEqual(ALL)
    expect(hook({ now, env: { TZ: 'Pacific/Kiritimati' } })).toEqual(ALL)
    expect(hook({ now })).toEqual([])
    expect(hook({ now: now + 4 * 24 * 60 * 60 * 1000 })).toEqual(ALL)
    writeFileSync(passes, '{"format":1,"pas')
    expect(hook()).toEqual(ALL)
  })

  it('keeps every audited exception in step with the lines that open files', () => {
    const actual = Object.fromEntries(Object.keys(RUNTIME_INPUTS).map((rel) => [rel, readsFingerprint(readFileSync(path.join(repoRoot, rel), 'utf8'))]))
    const listed = Object.fromEntries(Object.entries(RUNTIME_INPUTS).map(([rel, entry]) => [rel, entry.reads]))
    expect(actual, 'Read the changed lines, check that RUNTIME_INPUTS in .githooks/pass-record.mjs still names every file they reach, then update its fingerprint').toEqual(listed)
  })
})

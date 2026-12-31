import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const selectorUrl = pathToFileURL(path.join(repoRoot, '.githooks/affected-tests.mjs')).href
const hookLogUrl = pathToFileURL(path.join(repoRoot, '.githooks/hook-log.mjs')).href

interface AffectedPlan {
  packages: Array<{ dir: string; name: string; mode: 'full' | 'files'; files: string[] }>
  changedFiles: string[]
}

async function loadSelector() {
  return await import(selectorUrl) as {
    SOURCE_SCANNERS: Array<{ test: string; watches: string[]; watchTestFiles?: boolean }>
    planAffectedTests: (
      root: string,
      stagedFiles: string[],
      options?: { headPackageJson?: string; headFiles?: Record<string, string>; headFilesDir?: string },
    ) => AffectedPlan
    rootPackageRequiresFullSuite: (root: string, prevManifestText?: string) => boolean
    findUnregisteredPathReadingTests: (root: string) => string[]
  }
}

describe('pre-commit affected-test selector coverage', () => {
  it('registers every repo path-reading test in SOURCE_SCANNERS and drops no stale entries', async () => {
    const { SOURCE_SCANNERS, findUnregisteredPathReadingTests } = await loadSelector()
    const missing = SOURCE_SCANNERS
      .map((entry) => entry.test)
      .filter((rel) => !existsSync(path.join(repoRoot, rel)))
    expect(missing, 'Remove or rename stale SOURCE_SCANNERS entries in .githooks/affected-tests.mjs').toEqual([])
    expect(
      findUnregisteredPathReadingTests(repoRoot),
      'Register new path-reading tests in SOURCE_SCANNERS in .githooks/affected-tests.mjs so pre-commit runs them',
    ).toEqual([])
  })

  it('never takes a commit with a watched file for docs only', async () => {
    const { SOURCE_SCANNERS } = await loadSelector()
    const outside = [...new Set(SOURCE_SCANNERS.flatMap((entry) => entry.watches))]
      .filter((watch) => !/^(apps|packages)\//.test(watch))
      .map((watch) => (watch.endsWith('/') ? `${watch}file` : watch))
    expect(outside).toContain('scripts/ensure-node.sh')
    const temp = mkdtempSync(path.join(os.tmpdir(), 'manor-hook-filter-'))
    try {
      const env = { PATH: '/usr/bin:/bin', HOME: temp, MANOR_HOOK_LOG: path.join(temp, 'log.jsonl') }
      const git = (...args: string[]) => spawnSync('git', args, { cwd: temp, env, encoding: 'utf8' })
      git('init', '-q')
      // Without pnpm on PATH the hook ends at its first step after the docs-only exit.
      const hook = () => spawnSync('sh', [path.join(repoRoot, '.githooks/pre-commit')], { cwd: temp, env, encoding: 'utf8' })
      const stage = (file: string) => {
        git('rm', '-rq', '--cached', '--ignore-unmatch', '.')
        mkdirSync(path.dirname(path.join(temp, file)), { recursive: true })
        writeFileSync(path.join(temp, file), 'x')
        git('add', '--', file)
      }
      stage('README.md')
      expect(hook().status).toBe(0)
      const skipped = outside.filter((file) => {
        stage(file)
        return !hook().stderr.includes('pnpm is required')
      })
      expect(skipped).toEqual([])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('traces cross-package imports without dragging unrelated server tests into client-runtime edits', async () => {
    const { planAffectedTests } = await loadSelector()
    // transcriptState.ts exports `rowsOf`, which apps/server/test/toolActivity.test.ts imports via the state barrel.
    // storedCopyLinks.test.ts runs the client's `reduce` against the server's answers.
    const transcriptPlan = planAffectedTests(repoRoot, ['packages/client-runtime/src/transcriptState.ts'])
    const transcriptByDir = new Map(transcriptPlan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(transcriptByDir.get('packages/client-runtime')?.mode).toBe('files')
    expect(transcriptByDir.get('apps/server')).toMatchObject({ mode: 'files', files: ['test/storedCopyLinks.test.ts', 'test/toolActivity.test.ts'] })
    expect(transcriptByDir.get('apps/web')?.files).toContain('test/phoneIconImports.test.ts')

    // workspaceState.ts is re-exported through the same state barrel; with a HEAD baseline
    // showing only its own runtime export changed, only the server test that runs `reduce` is selected.
    const currentWorkspace = readFileSync(path.join(repoRoot, 'packages/client-runtime/src/workspaceState.ts'), 'utf8')
    const prevWorkspace = currentWorkspace.replace(
      "export const UNHEARD: WorkspaceState['unheard'] = ['routines', 'provider_usage']",
      "export const UNHEARD: WorkspaceState['unheard'] = ['routines']",
    )
    expect(prevWorkspace).not.toBe(currentWorkspace)
    const workspacePlan = planAffectedTests(repoRoot, ['packages/client-runtime/src/workspaceState.ts'], {
      headFiles: { 'packages/client-runtime/src/workspaceState.ts': prevWorkspace },
    })
    const workspaceByDir = new Map(workspacePlan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(workspaceByDir.get('packages/client-runtime')?.mode).toBe('files')
    expect(workspaceByDir.get('apps/server')).toMatchObject({ mode: 'files', files: ['test/storedCopyLinks.test.ts'] })
    expect(workspaceByDir.get('apps/web')?.files).toContain('test/phoneIconImports.test.ts')
  })

  it('narrows small packages/contracts/src/index.ts edits to importers of changed exports and their transitive dependencies', async () => {
    const { planAffectedTests } = await loadSelector()
    const currentContracts = readFileSync(path.join(repoRoot, 'packages/contracts/src/index.ts'), 'utf8')
    // Simulated small edit: only `writtenFileName` changed compared to HEAD.
    const headWithOldHelper = currentContracts.replace(
      "export const writtenFileName = (write: Pick<ProjectFileWrite, 'file' | 'botId'>): string =>\n  write.botId === undefined ? write.file : 'its notes'",
      "export const writtenFileName = (write: Pick<ProjectFileWrite, 'file' | 'botId'>): string =>\n  write.botId === undefined ? write.file : 'notes'",
    )
    expect(headWithOldHelper).not.toBe(currentContracts)
    const narrowed = planAffectedTests(repoRoot, ['packages/contracts/src/index.ts'], {
      headFiles: { 'packages/contracts/src/index.ts': headWithOldHelper },
    })
    const byDir = new Map(narrowed.packages.map((pkg) => [pkg.dir, pkg]))
    // Non-Vitest contracts suite still runs in full, while consumers stay narrowed with real positives kept.
    expect(byDir.get('packages/contracts')?.mode).toBe('full')
    expect(byDir.get('packages/client-runtime')).toMatchObject({ mode: 'files', files: ['src/projectThreads.test.ts'] })
    expect(byDir.get('apps/server')?.mode).toBe('files')
    expect(byDir.get('apps/server')?.files).toContain('test/projectThreads.test.ts')
    expect(byDir.get('apps/web')?.mode).toBe('files')
    expect(byDir.get('apps/web')?.files).toContain('test/botMentionChips.test.tsx')
    expect((byDir.get('apps/web')?.files.length ?? 999)).toBeLessThan(25)
    expect(byDir.get('apps/desktop')).toBeUndefined()

    // Editing an unexported schema (`ClientMessageWireSchema`) propagates to `ClientMessageSchema` and its tests.
    const headWithOldWire = currentContracts.replace(
      "z.object({ type: z.literal('get_dm_files'), chatId: z.string(), ...optionalRequestId }),",
      "z.object({ type: z.literal('get_dm_files'), chatId: z.string() }),",
    )
    expect(headWithOldWire).not.toBe(currentContracts)
    const wirePlan = planAffectedTests(repoRoot, ['packages/contracts/src/index.ts'], {
      headFiles: { 'packages/contracts/src/index.ts': headWithOldWire },
    })
    const wireByDir = new Map(wirePlan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(wireByDir.get('apps/server')?.mode).toBe('files')
    expect(wireByDir.get('apps/server')?.files).toContain('test/service.test.ts')
    expect((wireByDir.get('apps/server')?.files.length ?? 999)).toBeLessThan(80)

    // Without HEAD baseline, contracts changes fall back broadly to all runtime importers.
    const noHead = planAffectedTests(repoRoot, ['packages/contracts/src/index.ts'])
    const noHeadByDir = new Map(noHead.packages.map((pkg) => [pkg.dir, pkg]))
    const noHeadServer = noHeadByDir.get('apps/server')
    const noHeadWeb = noHeadByDir.get('apps/web')
    expect(noHeadServer?.mode === 'full' || (noHeadServer?.files.length ?? 0) > 100).toBe(true)
    expect(noHeadWeb?.mode === 'full' || (noHeadWeb?.files.length ?? 0) > 100).toBe(true)
  }, 90_000)

  it('handles barrel re-exports, type-only imports, mutable module state, and conservative fallbacks safely', async () => {
    const { planAffectedTests } = await loadSelector()
    const temp = mkdtempSync(path.join(os.tmpdir(), 'manor-symbol-selector-'))
    try {
      mkdirSync(path.join(temp, 'apps/demo/src'), { recursive: true })
      writeFileSync(path.join(temp, 'apps/demo/package.json'), JSON.stringify({
        name: '@demo/app',
        scripts: { test: 'vitest run' },
      }))
      writeFileSync(path.join(temp, 'apps/demo/src/a.ts'), 'export const alpha = 2\nexport const beta = 1\nexport interface OnlyType { a: number }\n')
      writeFileSync(path.join(temp, 'apps/demo/src/b.ts'), 'export const gamma = 1\n')
      writeFileSync(path.join(temp, 'apps/demo/src/barrel.ts'), "export * from './a.js'\nexport * from './b.js'\n")
      writeFileSync(path.join(temp, 'apps/demo/src/state.ts'), [
        'const cache = new Map<string, number>()',
        'export function writeCache(k: string, v: number) { cache.set(k, v + 1) }',
        'export function readCache(k: string) { return cache.get(k) }',
        'export function unrelated() { return 42 }',
      ].join('\n'))
      writeFileSync(path.join(temp, 'apps/demo/src/alpha.test.ts'), "import { alpha } from './barrel.js'\nexport { alpha }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/beta.test.ts'), "import { beta } from './barrel.js'\nexport { beta }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/gamma.test.ts'), "import { gamma } from './barrel.js'\nexport { gamma }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/typeOnly.test.ts'), "import type { OnlyType } from './barrel.js'\nexport type T = OnlyType\n")
      writeFileSync(path.join(temp, 'apps/demo/src/star.test.ts'), "import * as all from './barrel.js'\nexport { all }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/readCache.test.ts'), "import { readCache } from './state.js'\nexport { readCache }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/unrelatedState.test.ts'), "import { unrelated } from './state.js'\nexport { unrelated }\n")

      // Narrowed edit to `alpha` runs alpha.test.ts + star.test.ts, skips beta, gamma, and typeOnly.
      const narrow = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': 'export const alpha = 1\nexport const beta = 1\nexport interface OnlyType { a: string }\n' },
      })
      expect(narrow.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/alpha.test.ts', 'src/star.test.ts'] },
      ])

      // Type-only / comment-only edit skips all runtime tests.
      const typeOnly = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': '// comment\nexport const alpha = 2\nexport const beta = 1\nexport interface OnlyType { a: string }\n' },
      })
      expect(typeOnly.packages).toEqual([])

      // Mutating shared module-level state propagates writeCache -> cache -> readCache, without unrelated.
      const statePlan = planAffectedTests(temp, ['apps/demo/src/state.ts'], {
        headFiles: {
          'apps/demo/src/state.ts': [
            'const cache = new Map<string, number>()',
            'export function writeCache(k: string, v: number) { cache.set(k, v) }',
            'export function readCache(k: string) { return cache.get(k) }',
            'export function unrelated() { return 42 }',
          ].join('\n'),
        },
      })
      expect(statePlan.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/readCache.test.ts'] },
      ])

      // Top-level side-effect change falls back conservatively through `export *` to all barrel importers.
      const sideEffect = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': 'globalThis.init?.()\nexport const alpha = 2\nexport const beta = 1\nexport interface OnlyType { a: number }\n' },
      })
      expect(sideEffect.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/alpha.test.ts', 'src/beta.test.ts', 'src/gamma.test.ts', 'src/star.test.ts'] },
      ])

      // Syntax error in HEAD falls back conservatively instead of under-selecting.
      const broken = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': 'export const alpha = {{{' },
      })
      expect(broken.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/alpha.test.ts', 'src/beta.test.ts', 'src/gamma.test.ts', 'src/star.test.ts'] },
      ])

      // Changing an unexported local read by an unchanged top-level side effect still falls back to ALL.
      writeFileSync(path.join(temp, 'apps/demo/src/a.ts'), 'const val = 2\nglobalThis.answer = val\nexport const alpha = 2\nexport const beta = 1\n')
      const sideEffectDep = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': 'const val = 1\nglobalThis.answer = val\nexport const alpha = 2\nexport const beta = 1\n' },
      })
      expect(sideEffectDep.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/alpha.test.ts', 'src/beta.test.ts', 'src/gamma.test.ts', 'src/star.test.ts'] },
      ])

      // Changing an unexported or exported class with a static initializer falls back to ALL.
      writeFileSync(path.join(temp, 'apps/demo/src/a.ts'), 'export class C { static x = (globalThis.flag = 2) }\nexport const alpha = 2\nexport const beta = 1\n')
      const impureClass = planAffectedTests(temp, ['apps/demo/src/a.ts'], {
        headFiles: { 'apps/demo/src/a.ts': 'export class C { static x = (globalThis.flag = 1) }\nexport const alpha = 2\nexport const beta = 1\n' },
      })
      expect(impureClass.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/alpha.test.ts', 'src/beta.test.ts', 'src/gamma.test.ts', 'src/star.test.ts'] },
      ])

      // Mutating state through module-level alias, local alias, or `delete` propagates to readers without unrelated exports.
      writeFileSync(path.join(temp, 'apps/demo/src/state.ts'), [
        'const bag: Record<string, number> = { v: 1 }',
        'const alias = bag',
        'export function writeCache() { alias.v = 2 }',
        'export function readCache() { return bag.v }',
        'export function unrelated() { return 42 }',
      ].join('\n'))
      const moduleAlias = planAffectedTests(temp, ['apps/demo/src/state.ts'], {
        headFiles: {
          'apps/demo/src/state.ts': [
            'const bag: Record<string, number> = { v: 1 }',
            'const alias = bag',
            'export function writeCache() { alias.v = 1 }',
            'export function readCache() { return bag.v }',
            'export function unrelated() { return 42 }',
          ].join('\n'),
        },
      })
      expect(moduleAlias.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/readCache.test.ts'] },
      ])

      writeFileSync(path.join(temp, 'apps/demo/src/state.ts'), [
        'const bag: Record<string, number> = { v: 1 }',
        'export function writeCache() { const ref = bag; delete ref.v }',
        'export function readCache() { return bag.v }',
        'export function unrelated() { return 42 }',
      ].join('\n'))
      const localAliasDelete = planAffectedTests(temp, ['apps/demo/src/state.ts'], {
        headFiles: {
          'apps/demo/src/state.ts': [
            'const bag: Record<string, number> = { v: 1 }',
            'export function writeCache() { const ref = bag; return ref }',
            'export function readCache() { return bag.v }',
            'export function unrelated() { return 42 }',
          ].join('\n'),
        },
      })
      expect(localAliasDelete.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/readCache.test.ts'] },
      ])

      writeFileSync(path.join(temp, 'apps/demo/src/state.ts'), [
        'const bag: Record<string, number> = { v: 1 }',
        'export function writeCache() { Reflect.set(bag, "v", 2) }',
        'export function readCache() { return bag.v }',
        'export function unrelated() { return 42 }',
      ].join('\n'))
      const reflectSet = planAffectedTests(temp, ['apps/demo/src/state.ts'], {
        headFiles: {
          'apps/demo/src/state.ts': [
            'const bag: Record<string, number> = { v: 1 }',
            'export function writeCache() { Reflect.set(bag, "v", 1) }',
            'export function readCache() { return bag.v }',
            'export function unrelated() { return 42 }',
          ].join('\n'),
        },
      })
      expect(reflectSet.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/readCache.test.ts'] },
      ])

      // Removing an export from `a.ts` without a HEAD baseline still selects a test importing it through `export *`.
      writeFileSync(path.join(temp, 'apps/demo/src/a.ts'), 'export const beta = 1\n')
      const removedNoHead = planAffectedTests(temp, ['apps/demo/src/a.ts'])
      expect(removedNoHead.packages[0]?.files).toContain('src/alpha.test.ts')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('includes mobile guard tests in apps/web when apps/mobile source changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const plan = planAffectedTests(repoRoot, ['apps/mobile/src/lib/zoom.ts'])
    const byDir = new Map(plan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(byDir.get('apps/mobile')).toMatchObject({ mode: 'files', files: expect.arrayContaining(['lib/zoom.test.ts']) })
    expect(byDir.get('apps/web')?.files).toEqual(expect.arrayContaining([
      'test/englishUi.test.ts',
      'test/phoneCompiledComponents.test.ts',
      'test/phoneIconImports.test.ts',
    ]))
  })

  it('triggers static.test.ts when apps/web/index.html changes and botConfig.test.ts when reviewer.md changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const cspPlan = planAffectedTests(repoRoot, ['apps/web/index.html'])
    expect(cspPlan.packages.find((pkg) => pkg.dir === 'apps/server')?.files).toContain('test/static.test.ts')

    const reviewerPlan = planAffectedTests(repoRoot, ['.claude/agents/reviewer.md'])
    expect(reviewerPlan.packages.find((pkg) => pkg.dir === 'apps/server')?.files).toContain('test/botConfig.test.ts')
  })

  it('falls back to full suites on lockfile or package manifest changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const lockPlan = planAffectedTests(repoRoot, ['pnpm-lock.yaml'])
    expect(lockPlan.packages.length).toBeGreaterThanOrEqual(6)
    expect(lockPlan.packages.every((pkg) => pkg.mode === 'full')).toBe(true)

    const webConfigPlan = planAffectedTests(repoRoot, ['apps/web/vite.config.ts'])
    expect(webConfigPlan.packages).toEqual([
      // The config is one of the audited files of the pass record.
      { dir: 'apps/server', name: '@manor/server', mode: 'files', files: ['test/passRecord.test.ts'] },
      { dir: 'apps/web', name: '@manor/web', mode: 'full', files: [] },
    ])
  })

  it('narrows root package.json edits when only non-lifecycle helper scripts change', async () => {
    const { planAffectedTests } = await loadSelector()
    const currentPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
      devDependencies: Record<string, string>
    }
    // Helper script addition only: stays scoped to SOURCE_SCANNERS watching package.json.
    const prevHelperOnly = JSON.stringify({
      ...currentPkg,
      scripts: { ...currentPkg.scripts, 'bench:extra': 'node scripts/extra.mjs' },
    })
    const scoped = planAffectedTests(repoRoot, ['package.json'], { headPackageJson: prevHelperOnly })
    expect(scoped.packages).toEqual([
      { dir: 'apps/server', name: '@manor/server', mode: 'files', files: ['test/manorNodeToolchain.test.ts'] },
    ])

    // Dependency, test/prepare script, or missing HEAD baseline still triggers all full suites.
    const prevDepChange = JSON.stringify({
      ...currentPkg,
      devDependencies: { ...currentPkg.devDependencies, extra: '^1.0.0' },
    })
    expect(planAffectedTests(repoRoot, ['package.json'], { headPackageJson: prevDepChange }).packages.every((pkg) => pkg.mode === 'full')).toBe(true)
    for (const critical of ['test', 'pretest', 'posttest', 'preprepare', 'postprepare', 'build:all', 'pretypecheck']) {
      const prevCritical = JSON.stringify({
        ...currentPkg,
        scripts: { ...currentPkg.scripts, [critical]: 'echo old' },
      })
      expect(
        planAffectedTests(repoRoot, ['package.json'], { headPackageJson: prevCritical }).packages.every((pkg) => pkg.mode === 'full'),
        `expected ${critical} script change to run full suites`,
      ).toBe(true)
    }
    expect(planAffectedTests(repoRoot, ['package.json']).packages.every((pkg) => pkg.mode === 'full')).toBe(true)
  })

  it('handles deleted source files by still selecting their importing tests and skips docs-only commits', async () => {
    const { planAffectedTests } = await loadSelector()
    expect(planAffectedTests(repoRoot, ['README.md']).packages).toEqual([])

    const temp = mkdtempSync(path.join(os.tmpdir(), 'manor-selector-'))
    try {
      mkdirSync(path.join(temp, 'apps/demo/src'), { recursive: true })
      writeFileSync(path.join(temp, 'apps/demo/package.json'), JSON.stringify({
        name: '@demo/app',
        scripts: { test: 'vitest run' },
      }))
      writeFileSync(path.join(temp, 'apps/demo/src/app.test.ts'), "import { gone } from './deleted.js'\nexport { gone }\n")
      writeFileSync(path.join(temp, 'apps/demo/src/other.test.ts'), "export const ok = 1\n")
      const plan = planAffectedTests(temp, ['apps/demo/src/deleted.ts'])
      expect(plan.packages).toEqual([
        { dir: 'apps/demo', name: '@demo/app', mode: 'files', files: ['src/app.test.ts'] },
      ])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('parses failing test names, strips private paths from session context, and rotates the hook log', async () => {
    const { appendHookLog, extractFailedTests, sessionFromContext } = await import(hookLogUrl) as {
      appendHookLog: (record: Record<string, unknown>, options?: { logPath?: string; maxBytes?: number }) => boolean
      extractFailedTests: (output: string, limit?: number) => string[]
      sessionFromContext: (branch?: string, cwd?: string) => string | undefined
    }

    const vitestOut = [
      'apps/server test: \x1b[31mFAIL\x1b[39m  test/workMergeDirty.test.ts > merge > reports owner [12ms]',
      'apps/server test:  × reports owner 12ms',
      'apps/server test: AssertionError: expected a to equal b',
    ].join('\n')
    expect(extractFailedTests(vitestOut)).toEqual([
      'test/workMergeDirty.test.ts > merge > reports owner',
      'reports owner',
    ])
    expect(extractFailedTests('AssertionError [ERR_ASSERTION]: broken source at /Users/alice/projects/repo/a.ts')).toEqual([
      'AssertionError [ERR_ASSERTION]: broken source at ~/projects/repo/a.ts',
    ])

    expect(sessionFromContext('manor/15cc02c2', '/Users/someone/repo')).toBe('15cc02c2')
    expect(sessionFromContext('detached@abc123', '/Users/someone/.manor/worktrees/proj-1/abcdef12-3456/hash/Repo')).toBe('abcdef12')
    expect(sessionFromContext('main', '/Users/someone/projects/repo')).toBeUndefined()

    const temp = mkdtempSync(path.join(os.tmpdir(), 'manor-hook-log-'))
    try {
      const logPath = path.join(temp, 'git-hooks.jsonl')
      expect(appendHookLog({ hook: 'pre-commit', branch: 'manor/15cc02c2', status: 'pass', durationMs: 120, suites: [] }, { logPath, maxBytes: 120 })).toBe(true)
      expect(appendHookLog({ hook: 'pre-commit', branch: 'manor/15cc02c2', status: 'fail', durationMs: 250, suites: [], failedTests: ['test/a.test.ts at /Users/alice/secret'] }, { logPath, maxBytes: 120 })).toBe(true)
      expect(existsSync(`${logPath}.1`)).toBe(true)
      const rotated = JSON.parse(readFileSync(`${logPath}.1`, 'utf8').trim()) as { status: string }
      const current = JSON.parse(readFileSync(logPath, 'utf8').trim()) as { status: string; failedTests: string[] }
      expect(rotated.status).toBe('pass')
      expect(current.status).toBe('fail')
      expect(current.failedTests).toEqual(['test/a.test.ts at ~/secret'])

      // --capture streams output, writes the tail to the capture file, and preserves exit code.
      const captureFile = path.join(temp, 'step.out')
      const captured = spawnSync(process.execPath, [
        path.join(repoRoot, '.githooks/hook-log.mjs'),
        '--capture', captureFile, '--',
        process.execPath, '-e', 'console.error("FAIL  test/example.test.ts > fails"); process.exit(3)',
      ], { encoding: 'utf8' })
      expect(captured.status).toBe(3)
      expect(extractFailedTests(readFileSync(captureFile, 'utf8'))).toEqual(['test/example.test.ts > fails'])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })
})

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
    planAffectedTests: (root: string, stagedFiles: string[], options?: { headPackageJson?: string }) => AffectedPlan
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

  it('traces cross-package imports without dragging unrelated server tests into client-runtime edits', async () => {
    const { planAffectedTests } = await loadSelector()
    const plan = planAffectedTests(repoRoot, ['packages/client-runtime/src/workspaceState.ts'])
    const byDir = new Map(plan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(byDir.get('packages/client-runtime')?.mode).toBe('files')
    expect(byDir.get('apps/server')?.mode).toBe('files')
    expect((byDir.get('apps/server')?.files.length ?? 0)).toBeGreaterThan(0)
    expect((byDir.get('apps/server')?.files.length ?? 999)).toBeLessThan(15)
    expect(byDir.get('apps/web')?.files).toContain('test/phoneIconImports.test.ts')
  })

  it('includes mobile guard tests in apps/web when apps/mobile source changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const plan = planAffectedTests(repoRoot, ['apps/mobile/src/lib/zoom.ts'])
    const byDir = new Map(plan.packages.map((pkg) => [pkg.dir, pkg]))
    expect(byDir.get('apps/mobile')).toMatchObject({ mode: 'files', files: ['lib/zoom.test.ts'] })
    expect(byDir.get('apps/web')?.files).toEqual(expect.arrayContaining([
      'test/englishUi.test.ts',
      'test/phoneCompiledComponents.test.ts',
      'test/phoneIconImports.test.ts',
    ]))
  })

  it('triggers static.test.ts when apps/web/index.html changes and agentConfig.test.ts when reviewer.md changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const cspPlan = planAffectedTests(repoRoot, ['apps/web/index.html'])
    expect(cspPlan.packages.find((pkg) => pkg.dir === 'apps/server')?.files).toContain('test/static.test.ts')

    const reviewerPlan = planAffectedTests(repoRoot, ['.claude/agents/reviewer.md'])
    expect(reviewerPlan.packages.find((pkg) => pkg.dir === 'apps/server')?.files).toContain('test/agentConfig.test.ts')
  })

  it('falls back to full suites on lockfile or package manifest changes', async () => {
    const { planAffectedTests } = await loadSelector()
    const lockPlan = planAffectedTests(repoRoot, ['pnpm-lock.yaml'])
    expect(lockPlan.packages.length).toBeGreaterThanOrEqual(6)
    expect(lockPlan.packages.every((pkg) => pkg.mode === 'full')).toBe(true)

    const webConfigPlan = planAffectedTests(repoRoot, ['apps/web/vite.config.ts'])
    expect(webConfigPlan.packages).toEqual([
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

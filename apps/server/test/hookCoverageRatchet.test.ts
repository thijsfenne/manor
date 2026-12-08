import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const selectorUrl = pathToFileURL(path.join(repoRoot, '.githooks/affected-tests.mjs')).href

interface AffectedPlan {
  packages: Array<{ dir: string; name: string; mode: 'full' | 'files'; files: string[] }>
  changedFiles: string[]
}

async function loadSelector() {
  return await import(selectorUrl) as {
    SOURCE_SCANNERS: Array<{ test: string; watches: string[]; watchTestFiles?: boolean }>
    planAffectedTests: (root: string, stagedFiles: string[]) => AffectedPlan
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
})

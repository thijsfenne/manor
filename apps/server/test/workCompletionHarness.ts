import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach } from 'vitest'

/**
 * Shared real-Git fixture for `workCompletion.test.ts` and `workCompletionMerge.test.ts`.
 * `GIT_EDITOR: 'true'` keeps `rebase --continue` immune to agent shells that export `GIT_EDITOR=false`.
 * `maintenance.auto` is off because each commit otherwise starts a detached repack that can race the
 * next one. `gc.auto=0` does not stop it: Git 2.54 repacks geometrically by default.
 */
export function workCompletionFixture() {
  const roots: string[] = []
  let templateDir: string | undefined
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  afterAll(() => {
    if (templateDir !== undefined) rmSync(templateDir, { recursive: true, force: true })
    templateDir = undefined
  })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  function baseTemplate() {
    if (templateDir !== undefined) return templateDir
    const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-completion-tpl-'))
    templateDir = dir
    git(dir, 'init', '-b', 'main')
    git(dir, 'config', 'user.name', 'Test')
    git(dir, 'config', 'user.email', 'test@example.test')
    git(dir, 'config', 'maintenance.auto', 'false')
    writeFileSync(path.join(dir, 'result.txt'), 'before\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-m', 'Initial')
    return dir
  }
  function fixture() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-completion-'))
    roots.push(root)
    cpSync(baseTemplate(), root, { recursive: true })
    return root
  }
  function commit(root: string) {
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'Reviewed result')
  }
  return { roots, git, fixture, commit }
}

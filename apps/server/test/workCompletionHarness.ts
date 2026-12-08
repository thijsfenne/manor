import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach } from 'vitest'

/**
 * Shared real-Git fixture for `workCompletion.test.ts` and `workCompletionMerge.test.ts`.
 * `GIT_EDITOR: 'true'` keeps `rebase --continue` immune to agent shells that export `GIT_EDITOR=false`.
 */
export function workCompletionFixture() {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  function fixture() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-completion-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.test')
    writeFileSync(path.join(root, 'result.txt'), 'before\n')
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'Initial')
    return root
  }
  function commit(root: string) {
    git(root, 'add', '.')
    git(root, 'commit', '-m', 'Reviewed result')
  }
  return { roots, git, fixture, commit }
}

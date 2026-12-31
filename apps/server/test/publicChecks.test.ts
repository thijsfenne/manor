import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const NONE = '0'.repeat(40)
let root: string
let repo: string
let names: string

const run = (command: string, args: string[], input = '') => spawnSync(command, args, {
  cwd: repo,
  input,
  encoding: 'utf8',
  env: { PATH: process.env['PATH'], HOME: root, GIT_CONFIG_NOSYSTEM: '1', MANOR_PRIVATE_NAMES_FILE: names },
})
const git = (...args: string[]): string => gitWith('', ...args)
const gitWith = (input: string, ...args: string[]): string => {
  const result = run('git', args, input)
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}
const commit = (message: string): string => {
  git('add', '-A')
  // On stdin, because Linux takes no single argument over 128 KB.
  gitWith(message, 'commit', '-qF', '-')
  return git('rev-parse', 'HEAD')
}
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  writeFileSync(path.join(repo, file), text)
}
const outgoing = (local: string, remote: string, ref = 'refs/heads/main') =>
  run('bash', [path.join(repoRoot, 'scripts/check-outgoing.sh'), 'origin'], `${ref} ${local} ${ref} ${remote}\n`)
const tracked = () => run('bash', [path.join(repoRoot, 'scripts/check-public.sh')])

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'manor-public-checks-')))
  repo = path.join(root, 'repo')
  names = path.join(root, 'names')
  mkdirSync(repo)
  writeFileSync(names, 'zorgklant|foobar\n')
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@users.noreply.github.com')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('checks before a push to the public repository', () => {
  it('finds a private name in a commit that a later commit cleaned up', () => {
    write('a.md', 'fine\n')
    const base = commit('Start')
    write('a.md', 'fine\nmeeting with Zorgklant\n')
    const leak = commit('Add notes')
    write('a.md', 'fine\n')
    const clean = commit('Remove notes')

    expect(tracked().status).toBe(0)
    const result = outgoing(clean, base)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(git('rev-parse', '--short', leak))
    expect(result.stderr).toContain('a.md')
    // Taking a name out that is public already is not a leak.
    expect(outgoing(clean, leak).status).toBe(0)
    // A new branch has no remote side to compare with.
    expect(outgoing(clean, NONE).status).toBe(1)
  })

  it('finds a private name in a file name, and one that only a merge brought in', () => {
    write('a.md', 'fine\n')
    const base = commit('Start')
    write('docs/zorgklant.png', 'binary\0')
    const named = commit('Add picture')
    expect(outgoing(named, base).status).toBe(1)
    expect(tracked().status).toBe(1)

    git('reset', '-q', '--hard', base)
    git('checkout', '-qb', 'side')
    write('b.md', 'side\n')
    commit('Side')
    git('checkout', '-q', 'main')
    write('c.md', 'main\n')
    commit('Main')
    git('merge', '-q', '--no-commit', '--no-ff', 'side')
    write('b.md', 'side foobar\n')
    expect(outgoing(commit('Merge side'), base).status).toBe(1)
  })

  it('leaves the publisher name alone where it is meant to be', () => {
    const publisher = 'com.thijsfenne.manor'.split('.')[1]
    writeFileSync(names, `${publisher}\n`)
    write('a.md', 'fine\n')
    const base = commit('Start')
    write('LICENSE', `Copyright ${publisher}\n`)
    write('a.md', 'com.thijsfenne.manor on https://github.com/thijsfenne/manor\n')
    const result = outgoing(commit('Add licence'), base)
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(tracked().status).toBe(0)
  })

  it('reads the message of a pushed tag', () => {
    write('a.md', 'fine\n')
    const base = commit('Start')
    git('update-ref', 'refs/remotes/origin/main', base)
    git('tag', '-a', 'v1', '-m', 'For Zorgklant')
    git('tag', '-a', 'v2', '-m', 'Second release')
    expect(outgoing(git('rev-parse', 'v1'), NONE, 'refs/tags/v1').status).toBe(1)
    expect(outgoing(git('rev-parse', 'v2'), NONE, 'refs/tags/v2').status).toBe(0)
    // The name of a tag or branch is as public as its content.
    expect(outgoing(git('rev-parse', 'v2'), NONE, 'refs/tags/zorgklant-v2').status).toBe(1)
  })

  it('finds a private name at the start of a message longer than a pipe holds', () => {
    write('a.md', 'fine\n')
    const base = commit('Start')
    write('a.md', 'more\n')
    expect(outgoing(commit(`For Zorgklant\n\n${'a plain line of text\n'.repeat(10_000)}`), base).status).toBe(1)
  })

  it('stops on a names pattern that grep cannot read', () => {
    write('a.md', 'meeting with Zorgklant\n')
    const head = commit('Start')
    writeFileSync(names, 'zorgklant|foo(bar\n')
    for (const result of [tracked(), outgoing(head, NONE)]) {
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('not a valid')
    }
  })
})

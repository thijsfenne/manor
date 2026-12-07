import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isPreviewablePath, sensitiveGitPathspecExcludes } from '../src/repoFiles.js'
import { captureTurnTree } from '../src/turnFileSnapshots.js'

/**
 * `captureTurnTree` finds the real index without asking git and runs some of its git
 * calls side by side. These tests hold its tree to the slow way to the same answer, in
 * every repo layout and index state those shortcuts touch.
 */
const run = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
async function git(cwd: string, ...args: string[]) {
  return (await run('git', [...identity, ...args], { cwd, encoding: 'utf8' })).stdout
}

async function folder(): Promise<string> {
  // Resolved, so a path git prints compares equal to one built here.
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'manor-turn-layouts-')))
  roots.push(root)
  return root
}

async function repo(files: Record<string, string> = { 'a.txt': 'one\n', 'dir/b.txt': 'two\n' }): Promise<string> {
  const root = await folder()
  await git(root, 'init', '-q')
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })
    await writeFile(path.join(root, file), text)
  }
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'initial')
  return root
}

async function linkedWorktree(root: string, relative: boolean): Promise<string> {
  const tree = path.join(await folder(), 'tree')
  await git(root, 'worktree', 'add', '-q', '-b', 'side', tree)
  if (relative) {
    const gitDir = (await readFile(path.join(tree, '.git'), 'utf8')).slice('gitdir: '.length).trim()
    await writeFile(path.join(tree, '.git'), `gitdir: ${path.relative(tree, gitDir)}\n`)
  }
  return tree
}

async function submodule(): Promise<string> {
  const library = await repo({ 'lib.txt': 'lib\n' })
  const root = await repo()
  await git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'vendor/lib')
  await git(root, 'commit', '-qm', 'submodule')
  return path.join(root, 'vendor/lib')
}

/**
 * The slow way to the same tree: HEAD in a fresh index, every file hashed from disk,
 * one git call after the other. No stat cache, and nothing runs side by side.
 */
async function plainTree(cwd: string): Promise<string> {
  const temp = await mkdtemp(path.join(tmpdir(), 'manor-turn-plain-'))
  const index = path.join(temp, 'index')
  const plain = async (...args: string[]) =>
    (await run('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index } })).stdout
  try {
    await plain('read-tree', 'HEAD').catch(() => plain('read-tree', '--empty'))
    await plain('add', '-A', '--', '.', ...sensitiveGitPathspecExcludes())
    const notes = (await plain('ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', '.claude/ideas', '.claude/plans'))
      .split('\0').filter((file) => file.length > 0 && isPreviewablePath(file))
    for (const note of notes) await plain('add', '-f', '--', `:(literal)${note}`)
    return (await plain('write-tree')).trim()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/** The real index as bytes and modification time; a snapshot may change neither. */
async function realIndex(cwd: string): Promise<string> {
  const file = (await git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'index')).trim()
  const bytes = await readFile(file).catch(() => undefined)
  return bytes === undefined ? 'none' : `${createHash('sha256').update(bytes).digest('hex')} at ${(await stat(file)).mtimeMs}`
}

const filesOf = async (cwd: string, tree: string) => (await git(cwd, 'ls-tree', '-r', '--name-only', tree)).trim().split('\n')

/** Edits a tracked file, adds one, and stages a third change the snapshot must not take from the index. */
async function work(cwd: string, tracked: string): Promise<void> {
  await writeFile(path.join(cwd, tracked), 'edited\n')
  await writeFile(path.join(cwd, 'new.txt'), 'new\n')
  await writeFile(path.join(cwd, 'staged.txt'), 'staged\n')
  await git(cwd, 'add', 'staged.txt')
  await writeFile(path.join(cwd, 'staged.txt'), 'changed after staging\n')
  await writeFile(path.join(cwd, '.env'), 'NOT_A_REAL_SECRET=test\n')
}

describe('captureTurnTree against the plain tree', () => {
  const layouts: [string, () => Promise<string>][] = [
    ['a linked worktree', async () => {
      const tree = await linkedWorktree(await repo(), false)
      await work(tree, 'a.txt')
      return tree
    }],
    ['a linked worktree whose .git names a relative folder', async () => {
      const tree = await linkedWorktree(await repo(), true)
      await work(tree, 'a.txt')
      return tree
    }],
    ['a submodule', async () => {
      const inner = await submodule()
      await work(inner, 'lib.txt')
      return inner
    }],
    ['a subfolder of a repo', async () => {
      const root = await repo()
      await writeFile(path.join(root, 'a.txt'), 'outside the subfolder\n')
      await work(path.join(root, 'dir'), 'b.txt')
      return path.join(root, 'dir')
    }],
    ['a repo without a commit', async () => {
      const root = await folder()
      await git(root, 'init', '-q')
      await work(root, 'a.txt')
      return root
    }],
    ['a repo whose index file is gone', async () => {
      const root = await repo()
      await rm(path.join(root, '.git/index'))
      await writeFile(path.join(root, 'a.txt'), 'edited\n')
      return root
    }],
    ['a split index', async () => {
      const root = await repo()
      await git(root, 'config', 'core.splitIndex', 'true')
      await git(root, 'update-index', '--split-index')
      await work(root, 'a.txt')
      return root
    }],
    ['a sparse checkout, whose index hides the files left out', async () => {
      const root = await repo({ 'a.txt': 'one\n', 'dir/b.txt': 'two\n', 'other/c.txt': 'three\n' })
      await git(root, 'sparse-checkout', 'set', '--no-cone', '/a.txt', '/dir/')
      await writeFile(path.join(root, 'a.txt'), 'edited\n')
      await writeFile(path.join(root, 'dir/new.txt'), 'new\n')
      return root
    }],
    ['an assume-unchanged entry beside ordinary edits', async () => {
      const root = await repo()
      await git(root, 'update-index', '--assume-unchanged', 'a.txt')
      await work(root, 'a.txt')
      await writeFile(path.join(root, 'dir/b.txt'), 'edited too\n')
      return root
    }],
    ['ignored notes with a secret and a dangling link among them', async () => {
      const root = await repo({ '.gitignore': '.claude/\n', 'a.txt': 'one\n' })
      await mkdir(path.join(root, '.claude/plans/deep'), { recursive: true })
      await mkdir(path.join(root, '.claude/ideas'), { recursive: true })
      await writeFile(path.join(root, '.claude/plans/next.md'), 'plan\n')
      await writeFile(path.join(root, '.claude/plans/deep/later.md'), 'deep\n')
      await writeFile(path.join(root, '.claude/ideas/idea.md'), 'idea\n')
      await writeFile(path.join(root, '.claude/plans/.env'), 'NOT_A_REAL_SECRET=test\n')
      await symlink('nowhere.md', path.join(root, '.claude/plans/link.md'))
      await work(root, 'a.txt')
      return root
    }],
    ['note folders that are dangling links themselves', async () => {
      const root = await repo({ '.gitignore': '.claude/\n', 'a.txt': 'one\n' })
      await mkdir(path.join(root, '.claude'))
      await symlink('nowhere', path.join(root, '.claude/plans'))
      await symlink('nowhere-else', path.join(root, '.claude/ideas'))
      return root
    }],
    ['a tracked keep file beside ignored notes', async () => {
      const root = await repo({ '.gitignore': '.claude/plans/*\n!.claude/plans/.gitkeep\n', '.claude/plans/.gitkeep': '' })
      await writeFile(path.join(root, '.claude/plans/next.md'), 'plan\n')
      return root
    }],
    ['an ignored note the real index holds staged', async () => {
      const root = await repo({ '.gitignore': '.claude/\n', 'a.txt': 'one\n' })
      await mkdir(path.join(root, '.claude/plans'), { recursive: true })
      await writeFile(path.join(root, '.claude/plans/staged.md'), 'staged\n')
      await git(root, 'add', '-f', '.claude/plans/staged.md')
      await writeFile(path.join(root, '.claude/plans/staged.md'), 'changed after staging\n')
      return root
    }],
  ]

  it.each(layouts)('matches it in %s, and leaves the real index alone', async (_name, build) => {
    const cwd = await build()
    const before = await realIndex(cwd)

    const tree = await captureTurnTree(cwd)

    expect(tree).toBe(await plainTree(cwd))
    expect(await realIndex(cwd)).toBe(before)
    // The same answer again: nothing of the first snapshot leaks into the second.
    expect(await captureTurnTree(cwd)).toBe(tree)
  })

  it('names the files it holds: the worktree as it is, staged or not, without secrets', async () => {
    const tree = await linkedWorktree(await repo(), true)
    await work(tree, 'a.txt')
    const captured = await captureTurnTree(tree)
    expect(await filesOf(tree, captured)).toEqual(['a.txt', 'dir/b.txt', 'new.txt', 'staged.txt'])
    expect(await git(tree, 'show', `${captured}:staged.txt`)).toBe('changed after staging\n')
  })

  it('names the ignored notes it holds, a dangling link included', async () => {
    const root = await repo({ '.gitignore': '.claude/\n', 'a.txt': 'one\n' })
    await mkdir(path.join(root, '.claude/plans'), { recursive: true })
    await mkdir(path.join(root, '.claude/skills'), { recursive: true })
    await writeFile(path.join(root, '.claude/plans/next.md'), 'plan\n')
    await writeFile(path.join(root, '.claude/skills/skip.md'), 'not a note\n')
    await symlink('nowhere.md', path.join(root, '.claude/plans/link.md'))
    await symlink('nowhere', path.join(root, '.claude/ideas'))
    expect(await filesOf(root, await captureTurnTree(root)))
      .toEqual(['.claude/ideas', '.claude/plans/link.md', '.claude/plans/next.md', '.gitignore', 'a.txt'])
  })

  it('rejects in a folder that is no repo, so the caller walks it instead', async () => {
    const root = await folder()
    await writeFile(path.join(root, 'a.txt'), 'one\n')
    await expect(captureTurnTree(root)).rejects.toThrow()
    await expect(captureTurnTree(path.join(root, 'missing'))).rejects.toThrow()
  })
})

describe('captureTurnTree seeded from the real index', () => {
  /**
   * A rewrite of the same size whose times equal the index entry and lie before the
   * index's own: git status reads it clean, and so does a snapshot that found the real
   * index. Only a snapshot that fell back to hashing every file would see it, so the
   * unchanged tree proves the stat cache was found.
   */
  async function staleRewrite(cwd: string, file: string): Promise<void> {
    await git(cwd, 'config', 'core.trustctime', 'false')
    await git(cwd, 'config', 'core.checkStat', 'minimal')
    const target = path.join(cwd, file)
    const clock = new Date(Math.floor(Date.now() / 1000 - 3600) * 1000)
    const text = await readFile(target, 'utf8')
    await utimes(target, clock, clock)
    await git(cwd, 'update-index', '--refresh')
    await writeFile(target, text.replace(/[a-z]/g, 'z'))
    await utimes(target, clock, clock)
    expect(await git(cwd, 'status', '--porcelain')).toBe('')
  }

  it.each<[string, () => Promise<[string, string]>]>([
    ['an ordinary checkout', async () => [await repo(), 'a.txt']],
    ['a linked worktree', async () => [await linkedWorktree(await repo(), false), 'a.txt']],
    ['a linked worktree whose .git names a relative folder', async () => [await linkedWorktree(await repo(), true), 'a.txt']],
    ['a submodule', async () => [await submodule(), 'lib.txt']],
    ['a subfolder of a repo', async () => [path.join(await repo(), 'dir'), 'b.txt']],
  ])('finds the stat cache of %s', async (_name, build) => {
    const [cwd, file] = await build()
    await staleRewrite(cwd, file)
    const head = (await git(cwd, 'rev-parse', 'HEAD^{tree}')).trim()
    const prefix = (await git(cwd, 'rev-parse', '--show-prefix')).trim()

    const tree = await captureTurnTree(cwd)

    expect(tree).toBe(head)
    // The file did change, which the plain way sees.
    expect(await git(cwd, 'show', `${await plainTree(cwd)}:${prefix}${file}`)).toMatch(/^z+\n$/)
  })
})

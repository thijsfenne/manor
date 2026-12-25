import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@manor/contracts'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import type { ChatWorktree } from '../src/store.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { readExistingBranches, releaseMergedWorktrees } from '../src/worktree.js'
import { roster, scratchFor } from './helpers.js'

/** Every Git process of the worktree code asks for its command here, so this counts them. */
const spawned = vi.hoisted(() => ({ git: 0 }))
vi.mock('../src/gitBinary.js', () => ({ gitBinary: () => { spawned.git += 1; return 'git' } }))

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd,
  stdio: 'pipe',
  env: {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Manor',
    GIT_AUTHOR_EMAIL: 'manor@local',
    GIT_COMMITTER_NAME: 'Manor',
    GIT_COMMITTER_EMAIL: 'manor@local',
  },
}).toString('utf8').trim()

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'manor-sweep-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function repo(name: string): string {
  const dir = path.join(root, name)
  git(root, 'init', '--quiet', '-b', 'main', name)
  writeFileSync(path.join(dir, 'README.md'), 'hi\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '--quiet', '-m', 'init')
  return dir
}

/** Looks the branch up by name; a listing misses `manor/x` beside `Manor/y` on a disk that ignores case. */
const has = (source: string, branch: string): boolean => {
  try {
    git(source, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
    return true
  } catch {
    return false
  }
}

/** A branch with a commit main lacks, checked out nowhere. */
function unmergedBranch(source: string, branch: string): void {
  git(source, 'branch', branch, git(source, 'commit-tree', '-p', 'main', '-m', 'work', 'main^{tree}'))
}

function house() {
  const store = createMemoryStore({ agents: roster })
  const replies: ServerMessage[] = []
  const manor = new ManorService({
    store,
    agents: () => roster,
    setAgents: () => undefined,
    mcpServers: () => [],
    setMcpServers: () => undefined,
    resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }),
    ensureScratchDir: scratchFor,
    broadcast: () => undefined,
    worktreesRoot: path.join(root, 'worktrees'),
  })
  const link = async (...sources: string[]) => {
    const [project] = await store.listProjects()
    await store.updateProject(project!.id, project!.name, sources)
  }
  /** An isolated chat with its folder still on disk. */
  const isolated = async (): Promise<{ chatId: string; rows: ChatWorktree[] }> => {
    const [project] = await store.listProjects()
    replies.length = 0
    await manor.handle({ type: 'create_chat', projectId: project!.id, title: 'Plan', checkout: { mode: 'worktree' } }, (message) => replies.push(message))
    const created = replies.find((message) => message.type === 'chat_created')
    if (created?.type !== 'chat_created') throw new Error('expected chat_created')
    return { chatId: created.chatId, rows: await store.loadChatWorktrees(created.chatId) }
  }
  /** A settled chat whose folder and branch already left disk. */
  const released = async () => {
    const chat = await isolated()
    await manor.handle({ type: 'set_chat_settled', chatId: chat.chatId, settled: true }, () => undefined)
    for (const row of chat.rows) {
      expect(existsSync(row.worktreePath)).toBe(false)
      expect(has(row.sourcePath, row.branch)).toBe(false)
    }
    return chat
  }
  /** One sweep, with the Git processes it started. */
  const sweep = async () => {
    const chats = await store.listChats()
    spawned.git = 0
    const result = await manor.sweepChatWorktrees(chats)
    return { released: result.worktreesReleased, git: spawned.git }
  }
  return { store, link, isolated, released, sweep }
}

describe('worktree sweep', () => {
  it('asks Git once per linked folder, however many chats were released, and again on the next sweep', async () => {
    const h = house()
    await h.link(repo('one'), repo('two'))
    await h.released()
    expect(await h.sweep()).toEqual({ released: 0, git: 2 })
    for (let count = 0; count < 3; count += 1) await h.released()
    expect(await h.sweep()).toEqual({ released: 0, git: 2 })
    expect(await h.sweep()).toEqual({ released: 0, git: 2 })
  })

  it('still drops a merged branch an earlier release left behind, also beside a branch that differs in case', async () => {
    const h = house()
    const source = repo('one')
    // On a disk that ignores case this makes the folder `Manor`, so Git lists the leftover as `Manor/<hex>`.
    git(source, 'branch', 'Manor/notes')
    await h.link(source)
    const { rows: [row] } = await h.released()
    git(source, 'branch', row!.branch, 'main')
    expect(has(source, row!.branch)).toBe(true)
    await h.sweep()
    expect(has(source, row!.branch)).toBe(false)
    expect(has(source, 'main')).toBe(true)
  })

  it('keeps an unmerged leftover, a leftover checked out elsewhere, and a dirty, detached or unmerged checkout', async () => {
    const h = house()
    const source = repo('one')
    await h.link(source)
    const unmerged = (await h.released()).rows[0]!
    unmergedBranch(source, unmerged.branch)
    const elsewhere = (await h.released()).rows[0]!
    git(source, 'worktree', 'add', '--quiet', '-b', elsewhere.branch, path.join(root, 'elsewhere'), 'main')
    const present = [await h.isolated(), await h.isolated(), await h.isolated()]
    const [dirty, detached, ahead] = present.map((chat) => chat.rows[0]!)
    writeFileSync(path.join(dirty!.worktreePath, 'draft.md'), 'only copy\n')
    git(detached!.worktreePath, 'checkout', '--quiet', '--detach')
    git(ahead!.worktreePath, 'commit', '--quiet', '--allow-empty', '-m', 'work')
    for (const chat of present) await h.store.setChatSettled(chat.chatId, true)

    expect((await h.sweep()).released).toBe(0)
    for (const row of [unmerged, elsewhere, dirty!, detached!, ahead!]) expect(has(source, row.branch)).toBe(true)
    for (const row of [dirty!, detached!, ahead!]) expect(existsSync(row.worktreePath)).toBe(true)
  })

  it('decides on the branch as it is now, not as the list saw it', async () => {
    const source = repo('one')
    const row = (branch: string): ChatWorktree =>
      ({ sourcePath: source, worktreePath: path.join(root, branch), branch, createdAt: 0, baseBranch: 'main' })
    const [moved, restored, appeared] = ['manor/aaaaaaaa', 'manor/bbbbbbbb', 'manor/cccccccc'] as const
    git(source, 'branch', moved, 'main')
    git(source, 'branch', restored, 'main')
    const existing = readExistingBranches()
    expect([...(await existing(source))!].sort()).toEqual(['main', moved, restored])

    git(source, 'branch', '-D', moved)
    unmergedBranch(source, moved)
    // A reopened chat checks its branch out again, wherever that is.
    git(source, 'worktree', 'add', '--quiet', path.join(root, 'reopened'), restored)
    git(source, 'branch', appeared, 'main')
    for (const branch of [moved, restored, appeared]) {
      expect(await releaseMergedWorktrees([row(branch)], async () => true, existing)).toEqual({ ok: true, removed: 0 })
      expect(has(source, branch)).toBe(true)
    }
    // The next sweep lists again and finds the one that is merged and free.
    await releaseMergedWorktrees([row(appeared)], async () => true, readExistingBranches())
    expect(has(source, appeared)).toBe(false)
  })

  it('works as without a list when the linked folder could not be read', async () => {
    const h = house()
    const source = repo('one')
    await h.link(source)
    const chats = [await h.released(), await h.released()]
    const [leftover] = chats.map((chat) => chat.rows[0]!)
    git(source, 'branch', leftover!.branch, 'main')
    const hidden = path.join(source, 'git-away')
    renameSync(path.join(source, '.git'), hidden)
    const existing = readExistingBranches()
    expect(await existing(source)).toBeNull()
    // The failed list, then the full live check for each chat.
    expect(await h.sweep()).toEqual({ released: 0, git: 5 })
    renameSync(hidden, path.join(source, '.git'))
    expect(has(source, leftover!.branch)).toBe(true)

    // Readable again within the same sweep: a failed list never counts as "no branches".
    await releaseMergedWorktrees([leftover!], async () => true, existing)
    expect(has(source, leftover!.branch)).toBe(false)
  })
})

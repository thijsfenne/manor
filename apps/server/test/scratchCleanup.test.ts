import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Driver, RuntimeEvent } from '@manor/contracts'
import { AsyncQueue } from '../src/asyncQueue.js'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { cleanScratchFolder, type ScratchMentions } from '../src/scratchCleanup.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { roster } from './helpers.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
const temp = (): string => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-scratch-clean-'))
  directories.push(directory)
  return directory
}
const put = (root: string, ...files: string[]) => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), 'content')
  }
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe', env: {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Manor', GIT_AUTHOR_EMAIL: 'manor@local', GIT_COMMITTER_NAME: 'Manor', GIT_COMMITTER_EMAIL: 'manor@local',
} })

describe('cleanScratchFolder', () => {
  const chatId = 'chat-1'
  const work = () => {
    const scratchRoot = temp()
    const root = path.join(scratchRoot, chatId)
    mkdirSync(root)
    const clean = (mentions: Partial<ScratchMentions> = {}, extra: { quietSince?: number } = {}) =>
      cleanScratchFolder({ scratchRoot, chatId, quietSince: 0, mentions: async () => ({ texts: [], pictures: [], ...mentions }), ...extra })
    return { scratchRoot, root, clean, has: (file: string) => existsSync(path.join(root, file)) }
  }

  it('removes the whole folder when nothing points at it', async () => {
    const { root, clean } = work()
    put(root, 'out/a.mp4', 'node_modules/pkg/index.js', '.hidden/state')
    expect(await clean()).toMatchObject({ filesRemoved: 3, bytesKept: 0 })
    expect(existsSync(root)).toBe(false)
    expect(await clean()).toBeUndefined()
  })

  it('keeps every file and folder a message names, however it is written', async () => {
    const { root, clean, has } = work()
    put(root, 'report.pdf', 'deep/plan.md', 'Final offer (v2).pdf', 'café notes.md', 'proto/index.html', 'proto/node_modules/x.js',
      'my shots/one.png', 'raw data/one.csv', 'site/app.js', 'out/frame.png', 'log.txt', 'shot.png', 'other/shot2.png')
    await clean({
      texts: [
        'See report.pdf. The plan is in `deep/plan.md`, and [the offer](/x/Final%20offer%20(v2).pdf).',
        `Open file://${root}/my%20shots or ${root}/proto/. Notes: cafe\u0301 notes.md`,
        'The site is under site/, its input in `./raw data`, and the output went out yesterday.',
      ],
      pictures: [path.join(root, 'shot.png')],
    })
    for (const kept of ['report.pdf', 'deep/plan.md', 'Final offer (v2).pdf', 'café notes.md', 'proto/index.html', 'my shots/one.png', 'raw data/one.csv', 'site/app.js', 'shot.png'])
      expect(has(kept), kept).toBe(true)
    // `out` is an ordinary word in that sentence, and packages come back with an install.
    for (const gone of ['out', 'log.txt', 'other', 'proto/node_modules']) expect(has(gone), gone).toBe(false)
  })

  it('keeps a checkout whose own setting hides its new files from git status', async () => {
    const { root, clean, has } = work()
    const remote = path.join(temp(), 'remote.git')
    git(root, 'init', '--quiet', '--bare', '-b', 'main', remote)
    git(root, 'clone', '--quiet', remote, 'app')
    const checkout = path.join(root, 'app')
    git(checkout, 'checkout', '--quiet', '-B', 'main')
    put(checkout, 'app.ts')
    git(checkout, 'add', '.')
    git(checkout, 'commit', '--quiet', '-m', 'init')
    git(checkout, 'push', '--quiet', '-u', 'origin', 'main')
    git(checkout, 'config', 'status.showUntrackedFiles', 'no')
    put(checkout, 'draft.ts')
    await clean()
    expect(has('app/draft.ts')).toBe(true)
  })

  it('keeps a checkout with work that exists nowhere else, whole, and drops one the remote holds', async () => {
    const { root, clean, has } = work()
    const remote = path.join(temp(), 'remote.git')
    git(root, 'init', '--quiet', '--bare', '-b', 'main', remote)
    for (const name of ['saved', 'dirty', 'unpushed', 'stashed', 'tagged']) {
      git(root, 'clone', '--quiet', remote, name)
      const checkout = path.join(root, name)
      if (name === 'saved') {
        put(checkout, 'app.ts')
        git(checkout, 'checkout', '--quiet', '-B', 'main')
        git(checkout, 'add', '.')
        git(checkout, 'commit', '--quiet', '-m', 'init')
        git(checkout, 'push', '--quiet', '-u', 'origin', 'main')
      }
    }
    put(path.join(root, 'dirty'), 'draft.ts')
    put(path.join(root, 'unpushed'), 'work.ts')
    git(path.join(root, 'unpushed'), 'checkout', '--quiet', '-B', 'topic')
    git(path.join(root, 'unpushed'), 'add', '.')
    git(path.join(root, 'unpushed'), 'commit', '--quiet', '-m', 'work')
    put(path.join(root, 'stashed'), 'idea.ts')
    git(path.join(root, 'stashed'), 'stash', '--quiet', '-u')
    put(path.join(root, 'tagged'), 'release.ts')
    git(path.join(root, 'tagged'), 'checkout', '--quiet', '--detach')
    git(path.join(root, 'tagged'), 'add', '.')
    git(path.join(root, 'tagged'), 'commit', '--quiet', '-m', 'release')
    git(path.join(root, 'tagged'), 'tag', 'v1')
    git(path.join(root, 'tagged'), 'checkout', '--quiet', 'main')
    git(root, 'init', '--quiet', 'local')
    put(path.join(root, 'local'), 'only-here.ts')
    git(path.join(root, 'local'), 'add', '.')
    git(path.join(root, 'local'), 'commit', '--quiet', '-m', 'only here')
    git(root, 'init', '--quiet', '--bare', 'bare')
    put(root, 'broken/.git/HEAD', 'broken/file.ts')

    // Naming the folder of a clone the remote holds is no reason to keep it.
    await clean({ texts: [`Cloned to ${root}/saved for reference.`] })
    expect(has('saved')).toBe(false)
    for (const kept of ['dirty/draft.ts', 'unpushed/work.ts', 'unpushed/.git/HEAD', 'stashed/.git/HEAD', 'tagged/.git/HEAD', 'local/only-here.ts', 'bare/HEAD', 'broken/file.ts'])
      expect(has(kept), kept).toBe(true)
  })

  it('removes a link and never what it points at', async () => {
    const { root, clean } = work()
    const outside = temp()
    put(outside, 'precious.txt')
    symlinkSync(outside, path.join(root, 'link'))
    await clean()
    expect(existsSync(root)).toBe(false)
    expect(existsSync(path.join(outside, 'precious.txt'))).toBe(true)

    // A work folder that is itself a link is not Manor's to empty.
    symlinkSync(outside, root)
    expect(await clean()).toBeUndefined()
    expect(lstatSync(root).isSymbolicLink()).toBe(true)
    expect(readdirSync(outside)).toEqual(['precious.txt'])
  })

  it('looks at a cleaned folder again only after the Session was used again', async () => {
    const { root, clean, has } = work()
    put(root, 'keep.md', 'junk')
    await clean({ texts: ['keep.md'] })
    expect(readdirSync(root).sort()).toEqual(['.manor-cleaned', 'keep.md'])
    put(root, 'junk')
    expect(await clean({ texts: ['keep.md'] })).toBeUndefined()
    expect(has('junk')).toBe(true)
    utimesSync(path.join(root, '.manor-cleaned'), new Date(1_000), new Date(1_000))
    expect(await clean({ texts: ['keep.md'] }, { quietSince: 2_000 })).toMatchObject({ filesRemoved: 2 })
    expect(readdirSync(root).sort()).toEqual(['.manor-cleaned', 'keep.md'])
  })
})

describe('sweepSettledScratch', () => {
  const harness = async (driver: Driver = createMockDriver({ deltaDelayMs: 0 })) => {
    const scratchRoot = temp()
    const store = createMemoryStore({ bots: roster })
    const manor = new ManorService({
      store, bots: () => roster, setBots: () => undefined, mcpServers: () => [], setMcpServers: () => undefined,
      resolveDriver: () => driver, broadcast: () => undefined,
      ensureScratchDir: async (id) => { const dir = path.join(scratchRoot, id); mkdirSync(dir, { recursive: true }); return dir },
    })
    const [project] = await store.listProjects()
    const session = async (settled = true) => {
      const { id } = await store.createChat({ kind: 'project', projectId: project!.id, title: 'Session' })
      put(path.join(scratchRoot, id), 'work.bin', 'result.pdf')
      if (settled) await store.setChatSettled(id, true)
      return id
    }
    const files = (id: string) => existsSync(path.join(scratchRoot, id)) ? readdirSync(path.join(scratchRoot, id)).sort() : []
    const sweep = async (quietMs = 0) => manor.sweepSettledScratch(await store.listChats(), scratchRoot, quietMs)
    return { scratchRoot, store, manor, session, files, sweep }
  }

  it('empties a settled Session, and leaves an open one, a recent one and a direct message alone', async () => {
    const { scratchRoot, store, session, files, sweep } = await harness()
    const settled = await session()
    const open = await session(false)
    const dm = await store.createChat({ kind: 'dm', memberIds: [roster[0]!.id], title: 'Direct' })
    await store.setChatSettled(dm.id, true).catch(() => undefined)
    put(path.join(scratchRoot, dm.id), 'work.bin')
    expect(await sweep(60_000)).toEqual({ foldersCleaned: 0, bytesRemoved: 0 })
    expect(files(settled)).toEqual(['result.pdf', 'work.bin'])

    expect(await sweep()).toMatchObject({ foldersCleaned: 1 })
    expect(files(settled)).toEqual([])
    expect(files(open)).toEqual(['result.pdf', 'work.bin'])
    expect(files(dm.id)).toEqual(['work.bin'])
  })

  it('keeps what this chat or another one names, and a delivered file opens after the folder is gone', async () => {
    const { store, session, files, sweep } = await harness()
    const own = await session()
    const linked = await session()
    const elsewhere = await session(false)
    const bytes = new TextEncoder().encode('delivered')
    await store.appendEvent(own, { type: 'bot_message', botId: roster[0]!.id, turnId: 't1', text: 'Done.' }, [{ id: 'file_1', bytes }])
    await store.appendEvent(elsewhere, { type: 'user_message', text: `Read /scratch/${linked}/result.pdf first.`, mentions: [] })
    await sweep()
    expect(files(own)).toEqual([])
    expect(await store.loadDocument(own, 'file_1')).toEqual(bytes)
    expect(files(linked)).toEqual(['.manor-cleaned', 'result.pdf'])
  })

  it('keeps a picture the trace shows, in the Session or in a subagent that worked in its folder', async () => {
    const { scratchRoot, store, session, files, sweep } = await harness()
    const id = await session()
    put(path.join(scratchRoot, id), 'own.png', 'child.webp', 'unseen.png')
    const botId = roster[0]!.id
    const child = await store.createSubagentChat(id, 'Review', {
      botId, turnId: 't1', toolCallId: 'c1', driver: 'mock', model: 'mock', effort: 'high', role: 'Review', state: 'done', startedAt: 1, depth: 1,
    })
    for (const [chat, name] of [[id, 'own.png'], [child.id, 'child.webp']] as const) {
      await store.appendEvent(chat, { type: 'tool_use', botId, turnId: 't1', toolCallId: name, tool: 'Read', targets: [path.join(scratchRoot, id, name)] })
    }
    await sweep()
    expect(files(id)).toEqual(['.manor-cleaned', 'child.webp', 'own.png'])
  })

  it('leaves a Session alone while a turn runs in it', async () => {
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    const { store, manor, session, files, sweep } = await harness({
      startTurn() {
        const events = new AsyncQueue<RuntimeEvent>()
        void released.then(() => events.close())
        return { events, stop: () => events.close() }
      },
    })
    const id = await session()
    const pending = manor.handle({ type: 'send_message', chatId: id, text: `@${roster[0]!.name} hold` }, () => undefined)
    await store.setChatSettled(id, true)
    expect(await sweep()).toMatchObject({ foldersCleaned: 0 })
    expect(files(id)).toEqual(['result.pdf', 'work.bin'])
    release()
    await pending
  })
})

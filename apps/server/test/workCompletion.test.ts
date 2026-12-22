import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertSameWorkResult, observeWorkCompletion, prepareWorkCompletion } from '../src/workCompletion.js'
import { workCompletionFixture } from './workCompletionHarness.js'

const { roots, git, fixture, commit } = workCompletionFixture()

describe('observed Work completion', () => {
  it('requires a fresh result after an intervening write and skips ignored or reverted files', async () => {
    const root = fixture()
    writeFileSync(path.join(root, '.gitignore'), 'private.txt\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    writeFileSync(path.join(root, 'private.txt'), 'not for git\n')
    const files = [path.join(root, 'result.txt'), path.join(root, 'private.txt')]
    const ready = await prepareWorkCompletion([root], files, [])
    expect(ready.repos[0]?.files).toEqual(['result.txt'])
    writeFileSync(path.join(root, 'result.txt'), 'changed\n')
    await expect(assertSameWorkResult(ready, await prepareWorkCompletion([root], files, []))).rejects.toThrow('files changed')
    writeFileSync(path.join(root, 'result.txt'), 'before\n')
    expect((await prepareWorkCompletion([root], files, [])).operation).toBe('none')
  })

  it('refuses a file that was clean at publication and changed again before Accept', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'touched.txt'), 'kept\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const files = [path.join(root, 'result.txt'), path.join(root, 'touched.txt')]
    const ready = await prepareWorkCompletion([root], files, [])
    expect(ready.repos[0]?.files).toEqual(['result.txt'])
    writeFileSync(path.join(root, 'touched.txt'), 'another writer\n')
    await expect(assertSameWorkResult(ready, await prepareWorkCompletion([root], files, []))).rejects.toThrow('files changed')
  })

  it('approves both sides of a moved file, so the old path leaves with the commit', async () => {
    const root = fixture()
    git(root, 'mv', 'result.txt', 'moved.txt')
    const ready = await prepareWorkCompletion([root], [path.join(root, 'moved.txt'), path.join(root, 'result.txt')], [])
    expect(ready.repos[0]?.files).toEqual(['moved.txt', 'result.txt'])
  })

  it('measures a symlink as its own entry, also when it points outside the repository or nowhere', async () => {
    const root = fixture()
    const outside = mkdtempSync(path.join(os.tmpdir(), 'manor-outside-'))
    roots.push(outside)
    writeFileSync(path.join(outside, 'target.txt'), 'outside\n')
    symlinkSync(path.join(outside, 'target.txt'), path.join(root, 'link'))
    symlinkSync(path.join(root, 'missing.txt'), path.join(root, 'dangling'))
    const held = await prepareWorkCompletion([root], [path.join(root, 'link'), path.join(root, 'dangling')], [])
    expect(held).toMatchObject({ status: 'pending', operation: 'commit' })
    expect(held.repos[0]?.files.sort()).toEqual(['dangling', 'link'])
    expect((await observeWorkCompletion(held)).status).toBe('blocked')
    commit(root)
    expect((await observeWorkCompletion(held)).status).toBe('complete')
  })

  it('can observe the first commit in a new repository', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'manor-first-commit-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.test')
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const ready = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    commit(root)
    expect(ready.repos[0]?.files).toEqual(['result.txt'])
    expect((await observeWorkCompletion(ready)).status).toBe('complete')
  })

  it('keeps approval pending until the exact accepted content is committed, preserving the real index', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const held = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    expect(held.status).toBe('pending')
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('')
    expect((await observeWorkCompletion(held)).status).toBe('blocked')
    commit(root)
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'complete', operation: 'commit',
      commits: [{ path: realpathSync(root), hash: git(root, 'rev-parse', 'HEAD') }] })
  })

  it('counts the confirmed content as landed even when its commit also carries other work, and only then', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const held = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    writeFileSync(path.join(root, 'other.txt'), 'unrelated\n')
    commit(root)
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'complete', commits: [{ hash: git(root, 'rev-parse', 'HEAD') }] })
  })

  it('accepts a committed later version that still holds the confirmed change, whatever changed around it', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'header\nbefore\nfooter\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'header\napproved\nfooter\n')
    const held = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    // A neighbouring line changed too, and lines were added at both ends.
    writeFileSync(path.join(root, 'result.txt'), 'moved on first\nupdated header\napproved\nfooter\nand after\n')
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'blocked', message: 'result.txt is not committed on main.' })
    commit(root)
    expect((await observeWorkCompletion(held)).status).toBe('complete')
    // An edit since, still uncommitted, does not take back what the branch holds.
    writeFileSync(path.join(root, 'result.txt'), 'rewritten later\n')
    expect((await observeWorkCompletion(held)).status).toBe('complete')
  })

  it('reports verified absence as blocked and a rewrite of the changed lines as unknown', async () => {
    // The confirmed line never reached the branch, though another line in the file did.
    const elsewhere = fixture()
    writeFileSync(path.join(elsewhere, 'result.txt'), 'a\nb\nc\nd\ne\nf\n')
    commit(elsewhere)
    writeFileSync(path.join(elsewhere, 'result.txt'), 'a\nB\nc\nd\ne\nf\n')
    const skipped = await prepareWorkCompletion([elsewhere], [path.join(elsewhere, 'result.txt')], [])
    writeFileSync(path.join(elsewhere, 'result.txt'), 'a\nb\nc\nd\ne\nF\n')
    commit(elsewhere)
    expect((await observeWorkCompletion(skipped)).status).toBe('blocked')
    // An approved deletion, while the branch kept that line beside other work.
    const kept = fixture()
    writeFileSync(path.join(kept, 'result.txt'), 'keep\nremove this\n')
    commit(kept)
    writeFileSync(path.join(kept, 'result.txt'), 'keep\n')
    const deletion = await prepareWorkCompletion([kept], [path.join(kept, 'result.txt')], [])
    writeFileSync(path.join(kept, 'result.txt'), 'keep\nremove this\nother work\n')
    commit(kept)
    expect((await observeWorkCompletion(deletion)).status).toBe('blocked')
    // Another writer replaced the confirmed content before it was committed: Git cannot
    // tell that from a later version, so nothing is claimed either way.
    const replaced = fixture()
    writeFileSync(path.join(replaced, 'result.txt'), 'approved\n')
    const held = await prepareWorkCompletion([replaced], [path.join(replaced, 'result.txt')], [])
    writeFileSync(path.join(replaced, 'result.txt'), 'an unrelated replacement\n')
    commit(replaced)
    expect(await observeWorkCompletion(held)).toEqual(held)
    // A reason Git no longer backs gives way to saying Manor could not confirm it.
    expect(await observeWorkCompletion({ ...held, status: 'blocked', message: 'result.txt is not committed on main.' }))
      .toMatchObject({ status: 'blocked', message: 'Manor could not confirm result.txt on main.' })
  })

  it('counts a reordering only where the branch keeps the confirmed order', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'save()\nvalidate()\nnotify()\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'validate()\nsave()\nnotify()\n')
    const held = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    // Same lines, but validation still runs after saving.
    writeFileSync(path.join(root, 'result.txt'), 'save()\nnotify()\nvalidate()\n')
    commit(root)
    expect(await observeWorkCompletion(held)).toEqual(held)
    writeFileSync(path.join(root, 'result.txt'), 'validate()\nlog()\nsave()\nnotify()\n')
    commit(root)
    expect((await observeWorkCompletion(held)).status).toBe('complete')
  })

  it('counts the file mode as part of the confirmed change', async () => {
    const root = fixture()
    chmodSync(path.join(root, 'result.txt'), 0o755)
    const executable = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    chmodSync(path.join(root, 'result.txt'), 0o644)
    writeFileSync(path.join(root, 'result.txt'), 'another edit\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'before\n')
    commit(root)
    expect((await observeWorkCompletion(executable)).status).toBe('blocked')
    chmodSync(path.join(root, 'result.txt'), 0o755)
    commit(root)
    expect((await observeWorkCompletion(executable)).status).toBe('complete')
  })

  // 2026-10-07: the confirmed files reached main in two commits, one of them another
  // chat's that also carried unrelated files, and a later commit moved one file on. The
  // old check refused the unrelated files and the card warned the commit was missing.
  it('finds confirmed content spread over several commits in a shared checkout, also after a later edit', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'shared.txt'), 'kept\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    writeFileSync(path.join(root, 'shared.txt'), 'approved too\n')
    const files = [path.join(root, 'result.txt'), path.join(root, 'shared.txt')]
    const held = { ...await prepareWorkCompletion([root], files, []), status: 'pending' as const }
    writeFileSync(path.join(root, 'bubble.txt'), 'another chat\n')
    git(root, 'add', 'shared.txt', 'bubble.txt')
    git(root, 'commit', '-m', 'Another chat sweeps in shared.txt')
    const swept = git(root, 'rev-parse', 'HEAD')
    git(root, 'add', 'result.txt')
    git(root, 'commit', '-m', 'Session result')
    const own = git(root, 'rev-parse', 'HEAD')
    writeFileSync(path.join(root, 'shared.txt'), 'moved on later\n')
    git(root, 'add', 'shared.txt')
    git(root, 'commit', '-m', 'Later edit')
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'complete', commits: [{ hash: swept }, { hash: own }] })
  })

  it('reads a long history in few Git processes, and an unchanged one not again', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'moving.txt'), 'start\n')
    commit(root)
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    writeFileSync(path.join(root, 'moving.txt'), 'approved too\n')
    writeFileSync(path.join(root, 'new.txt'), 'approved as well\n')
    const held = await prepareWorkCompletion([root], ['result.txt', 'moving.txt', 'new.txt'].map((file) => path.join(root, file)), [])
    git(root, 'checkout', '--', '.')
    rmSync(path.join(root, 'new.txt'))
    // More commits than one batch, and the confirmed content in the middle of the second.
    let landed = ''
    for (let at = 0; at < 70; at += 1) {
      writeFileSync(path.join(root, 'moving.txt'), at === 60 ? 'approved too\n' : `version ${at}\n`)
      git(root, 'commit', '-qam', `Version ${at}`)
      if (at === 60) landed = git(root, 'rev-parse', 'HEAD')
    }
    const trace = path.join(mkdtempSync(path.join(os.tmpdir(), 'manor-trace-')), 'git.log')
    roots.push(path.dirname(trace))
    const observed = async () => {
      writeFileSync(trace, '')
      process.env.GIT_TRACE = trace
      try {
        const seen = await observeWorkCompletion(held)
        return { seen, started: readFileSync(trace, 'utf8').split('\n').filter((line) => line.includes('trace: built-in: git ')).length }
      } finally {
        delete process.env.GIT_TRACE
      }
    }
    const first = await observed()
    expect(first.seen).toMatchObject({ status: 'blocked', message: 'result.txt and new.txt are not committed on main.' })
    expect(first.started).toBeGreaterThan(5)
    expect(first.started).toBeLessThan(40)
    const again = await observed()
    expect(again.seen).toEqual(first.seen)
    expect(again.started).toBeLessThanOrEqual(3)
    // The reason comes from the folder as it is now, not from the kept reading.
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    expect((await observeWorkCompletion(held)).message).toBe('result.txt is not committed on main.')
    writeFileSync(path.join(root, 'new.txt'), 'approved as well\n')
    commit(root)
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'complete', commits: [{ hash: landed }, { hash: git(root, 'rev-parse', 'HEAD') }] })
  })

  it('claims nothing when Git cannot answer', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const held = await prepareWorkCompletion([root], [path.join(root, 'result.txt')], [])
    rmSync(root, { recursive: true, force: true })
    expect(await observeWorkCompletion(held)).toEqual(held)
  })

  it('ignores another chat committing other files in a shared checkout', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const files = [path.join(root, 'result.txt')]
    const ready = await prepareWorkCompletion([root], files, [])
    writeFileSync(path.join(root, 'other.txt'), 'another chat\n')
    git(root, 'add', 'other.txt')
    git(root, 'commit', '-m', 'Another chat')
    const held = await prepareWorkCompletion([root], files, [])
    await assertSameWorkResult(ready, held)
    git(root, 'add', 'result.txt')
    git(root, 'commit', '-m', 'Session result')
    const session = git(root, 'rev-parse', 'HEAD')
    writeFileSync(path.join(root, 'third.txt'), 'later\n')
    git(root, 'add', 'third.txt')
    git(root, 'commit', '-m', 'Third chat')
    expect(await observeWorkCompletion(held)).toMatchObject({ status: 'complete', commits: [{ hash: session }] })
  })

  it('credits nothing by authorship in a shared checkout: a rewritten file stays unconfirmed, a dropped change blocked', async () => {
    const approve = async () => {
      const root = fixture()
      writeFileSync(path.join(root, 'result.txt'), 'a\nb\nc\nd\ne\n')
      commit(root)
      writeFileSync(path.join(root, 'result.txt'), 'a\nB\nc\nd\ne\n')
      writeFileSync(path.join(root, 'notes.txt'), 'approved\n')
      return { root, held: await prepareWorkCompletion([root], [path.join(root, 'result.txt'), path.join(root, 'notes.txt')], []) }
    }
    // notes.txt lands exactly, but in a shared tree that does not say who rewrote the changed line.
    const rewrote = await approve()
    writeFileSync(path.join(rewrote.root, 'result.txt'), 'a\nB2\nc\nd\ne\n')
    commit(rewrote.root)
    expect(await observeWorkCompletion(rewrote.held)).toEqual(rewrote.held)
    // The same commit shape with the change dropped and another line edited instead.
    const dropped = await approve()
    writeFileSync(path.join(dropped.root, 'result.txt'), 'a\nb\nc\nd\nE\n')
    commit(dropped.root)
    expect(await observeWorkCompletion(dropped.held)).toMatchObject({ status: 'blocked', message: 'result.txt is not committed on main.' })
  })

  it('measures a result published after another chat committed against the moved branch, so only its own files count', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'own.txt'), 'mine\n')
    writeFileSync(path.join(root, 'other.txt'), 'theirs\n')
    git(root, 'add', 'other.txt')
    git(root, 'commit', '-m', 'Another chat')
    // The turn measurement saw both files change in the shared tree.
    const files = [path.join(root, 'own.txt'), path.join(root, 'other.txt')]
    const ready = await prepareWorkCompletion([root], files, [])
    expect(ready.repos[0]).toMatchObject({ before: git(root, 'rev-parse', 'HEAD'), files: ['own.txt'] })
    await assertSameWorkResult(ready, await prepareWorkCompletion([root], files, []))
  })

  it('narrows a shared-checkout approval to the files another chat did not land with the published content', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'own.txt'), 'mine\n')
    writeFileSync(path.join(root, 'other.txt'), 'theirs\n')
    const files = [path.join(root, 'own.txt'), path.join(root, 'other.txt')]
    // Published while the other chat's edit still sat uncommitted in the same tree.
    const ready = await prepareWorkCompletion([root], files, [])
    expect(ready.repos[0]?.files.sort()).toEqual(['other.txt', 'own.txt'])
    git(root, 'add', 'other.txt')
    git(root, 'commit', '-m', 'Another chat')
    const current = await prepareWorkCompletion([root], files, [])
    expect(current.repos[0]?.files).toEqual(['own.txt'])
    await assertSameWorkResult(ready, current)

    // Landed with other content than the result published: the approval changed.
    writeFileSync(path.join(root, 'other.txt'), 'theirs, revised\n')
    git(root, 'commit', '-qam', 'Another chat again')
    await expect(assertSameWorkResult(ready, await prepareWorkCompletion([root], files, []))).rejects.toThrow('files changed')
  })

  it('confirms nothing to commit when another chat landed every published file', async () => {
    const root = fixture()
    writeFileSync(path.join(root, 'result.txt'), 'approved\n')
    const files = [path.join(root, 'result.txt')]
    const ready = await prepareWorkCompletion([root], files, [])
    commit(root)
    const current = await prepareWorkCompletion([root], files, [])
    expect(current).toMatchObject({ status: 'complete', operation: 'none', repos: [] })
    await assertSameWorkResult(ready, current)
    // A later edit still refuses, also once the folder is no longer measured at all.
    writeFileSync(path.join(root, 'result.txt'), 'unreviewed\n')
    await expect(assertSameWorkResult(ready, await prepareWorkCompletion([], files, []))).rejects.toThrow('files changed')
  })
})

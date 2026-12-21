import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cloneDirectoryWithFallback, cloneFileWithFallback } from '../src/apfsClone.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  tempDirs.length = 0
})

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('cloneFileWithFallback', () => {
  it('uses the clone path on darwin same-volume and isolates post-clone writes', async () => {
    const root = temp('manor-apfs-file-')
    const src = path.join(root, 'source.txt')
    const dst = path.join(root, 'nested', 'dest.txt')
    writeFileSync(src, 'initial payload\n', 'utf8')

    if (process.platform === 'darwin') {
      const mode = await cloneFileWithFallback(src, dst)
      expect(mode).toBe('cloned')
      writeFileSync(src, 'mutated source\n', 'utf8')
      expect(readFileSync(dst, 'utf8')).toBe('initial payload\n')
    } else {
      let cloneCalls = 0
      const mode = await cloneFileWithFallback(src, dst, {
        platform: 'darwin',
        sameVolume: async () => true,
        cloneFile: async (from, to) => {
          cloneCalls += 1
          writeFileSync(to, readFileSync(from))
        },
      })
      expect(mode).toBe('cloned')
      expect(cloneCalls).toBe(1)
      expect(readFileSync(dst, 'utf8')).toBe('initial payload\n')
    }
  })

  it('falls back to copyFile on non-darwin hosts, across volumes, or when clone fails', async () => {
    const root = temp('manor-apfs-file-fb-')
    const src = path.join(root, 'source.txt')
    writeFileSync(src, 'fallback payload\n', 'utf8')

    let cloneCalls = 0
    const nonDarwinDest = path.join(root, 'linux.txt')
    expect(
      await cloneFileWithFallback(src, nonDarwinDest, {
        platform: 'linux',
        cloneFile: async () => {
          cloneCalls += 1
        },
      }),
    ).toBe('copied')
    expect(cloneCalls).toBe(0)
    expect(readFileSync(nonDarwinDest, 'utf8')).toBe('fallback payload\n')

    const crossVolDest = path.join(root, 'cross-vol.txt')
    expect(
      await cloneFileWithFallback(src, crossVolDest, {
        platform: 'darwin',
        sameVolume: async () => false,
        cloneFile: async () => {
          cloneCalls += 1
        },
      }),
    ).toBe('copied')
    expect(cloneCalls).toBe(0)
    expect(readFileSync(crossVolDest, 'utf8')).toBe('fallback payload\n')

    const failedDest = path.join(root, 'after-fail.txt')
    expect(
      await cloneFileWithFallback(src, failedDest, {
        platform: 'darwin',
        sameVolume: async () => true,
        cloneFile: async (_from, to) => {
          cloneCalls += 1
          writeFileSync(to, 'partial-garbage', 'utf8')
          throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' })
        },
      }),
    ).toBe('copied')
    expect(cloneCalls).toBe(1)
    expect(readFileSync(failedDest, 'utf8')).toBe('fallback payload\n')
  })
})

describe('cloneDirectoryWithFallback', () => {
  it('clones directories preserving nested files and symlinks, and falls back cleanly on error or non-darwin', async () => {
    const root = temp('manor-apfs-dir-')
    const src = path.join(root, 'src-dir')
    mkdirSync(path.join(src, 'sub'), { recursive: true })
    writeFileSync(path.join(src, 'a.txt'), 'alpha\n', 'utf8')
    writeFileSync(path.join(src, 'sub', 'b.txt'), 'beta\n', 'utf8')
    symlinkSync('a.txt', path.join(src, 'link.txt'))

    if (process.platform === 'darwin') {
      const cloned = path.join(root, 'cloned-dir')
      expect(await cloneDirectoryWithFallback(src, cloned)).toBe('cloned')
      expect(readFileSync(path.join(cloned, 'sub', 'b.txt'), 'utf8')).toBe('beta\n')
      expect(lstatSync(path.join(cloned, 'link.txt')).isSymbolicLink()).toBe(true)
      expect(readlinkSync(path.join(cloned, 'link.txt'))).toBe('a.txt')
    }

    const nonDarwin = path.join(root, 'linux-dir')
    let cloneCalls = 0
    expect(
      await cloneDirectoryWithFallback(src, nonDarwin, {
        platform: 'linux',
        cloneDirectory: async () => {
          cloneCalls += 1
        },
      }),
    ).toBe('copied')
    expect(cloneCalls).toBe(0)
    expect(readFileSync(path.join(nonDarwin, 'sub', 'b.txt'), 'utf8')).toBe('beta\n')
    expect(lstatSync(path.join(nonDarwin, 'link.txt')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(path.join(nonDarwin, 'link.txt'))).toBe('a.txt')

    const failed = path.join(root, 'failed-dir')
    expect(
      await cloneDirectoryWithFallback(src, failed, {
        platform: 'darwin',
        sameVolume: async () => true,
        cloneDirectory: async (_from, to) => {
          cloneCalls += 1
          mkdirSync(to, { recursive: true })
          writeFileSync(path.join(to, 'partial.txt'), 'junk', 'utf8')
          throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
        },
      }),
    ).toBe('copied')
    expect(cloneCalls).toBe(1)
    expect(existsSync(path.join(failed, 'partial.txt'))).toBe(false)
    expect(readFileSync(path.join(failed, 'sub', 'b.txt'), 'utf8')).toBe('beta\n')
    expect(readlinkSync(path.join(failed, 'link.txt'))).toBe('a.txt')
  })

  it('refuses an existing destination without removing its contents', async () => {
    const root = temp('manor-apfs-dir-exists-')
    const src = path.join(root, 'src-dir')
    const dst = path.join(root, 'dst-dir')
    mkdirSync(src, { recursive: true })
    mkdirSync(dst, { recursive: true })
    writeFileSync(path.join(src, 'new.txt'), 'new\n', 'utf8')
    writeFileSync(path.join(dst, 'keep.txt'), 'keep\n', 'utf8')

    await expect(cloneDirectoryWithFallback(src, dst)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(path.join(dst, 'keep.txt'), 'utf8')).toBe('keep\n')
  })
})

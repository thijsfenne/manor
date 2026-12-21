import { execFile, execFileSync } from 'node:child_process'
import { copyFile, cp, lstat, mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface CloneOptions {
  /** Override platform detection in tests (defaults to `process.platform`). */
  platform?: NodeJS.Platform
  /** Override same-volume detection in tests. */
  sameVolume?: (source: string, destParent: string) => Promise<boolean>
  /** Replace the darwin file clone step in tests to prove clone and fallback paths. */
  cloneFile?: (source: string, dest: string) => Promise<void>
  /** Replace the darwin directory clone step in tests to prove clone and fallback paths. */
  cloneDirectory?: (source: string, dest: string) => Promise<void>
}

/**
 * Synchronously clones one file with `/bin/cp -c` (copy-on-write on APFS, plain
 * copy on other macOS volumes). Runs in a child process so callers holding POSIX
 * file locks on `source` (such as SQLite) do not drop them by opening the file.
 */
export function cloneFileSync(source: string, dest: string): void {
  execFileSync('/bin/cp', ['-c', source, dest], { stdio: 'ignore' })
}

async function onSameDevice(source: string, destParent: string, followSourceSymlink: boolean): Promise<boolean> {
  try {
    const [srcInfo, dstInfo] = await Promise.all([
      followSourceSymlink ? stat(source) : lstat(source),
      stat(destParent),
    ])
    return srcInfo.dev === dstInfo.dev
  } catch {
    return false
  }
}

async function defaultCloneFile(source: string, dest: string): Promise<void> {
  // `-f` matches `copyFile` overwrite semantics when a destination already exists.
  await run('/bin/cp', ['-cf', source, dest])
}

async function defaultCloneDirectory(source: string, dest: string): Promise<void> {
  // `-R` clones recursively and `-P` keeps symbolic links verbatim without following them.
  await run('/bin/cp', ['-cRP', source, dest])
}

/**
 * Copies a regular file into `dest`, preferring a macOS APFS copy-on-write clone
 * when source and destination share a volume, and falling back to `fs.copyFile`
 * on non-darwin hosts, across volumes, or when the clone command fails.
 */
export async function cloneFileWithFallback(
  source: string,
  dest: string,
  options: CloneOptions = {},
): Promise<'cloned' | 'copied'> {
  const destParent = path.dirname(dest)
  await mkdir(destParent, { recursive: true })
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const sameVolume = options.sameVolume ?? ((from, toParent) => onSameDevice(from, toParent, true))
    if (await sameVolume(source, destParent)) {
      const clone = options.cloneFile ?? defaultCloneFile
      try {
        await clone(source, dest)
        return 'cloned'
      } catch {
        // Drop any partial file left by a failed clone before falling back.
        await rm(dest, { force: true }).catch(() => undefined)
      }
    }
  }
  await copyFile(source, dest)
  return 'copied'
}

/**
 * Copies a directory into a non-existent `dest`, preferring a macOS APFS
 * copy-on-write clone when source and destination share a volume, and falling
 * back to `fs.cp` with verbatim symlinks on non-darwin hosts, across volumes, or
 * when the clone command fails.
 */
export async function cloneDirectoryWithFallback(
  source: string,
  dest: string,
  options: CloneOptions = {},
): Promise<'cloned' | 'copied'> {
  const exists = await lstat(dest).then(() => true, () => false)
  if (exists) {
    throw Object.assign(new Error(`Destination already exists: ${dest}`), { code: 'EEXIST' })
  }
  const destParent = path.dirname(dest)
  await mkdir(destParent, { recursive: true })
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const sameVolume = options.sameVolume ?? ((from, toParent) => onSameDevice(from, toParent, false))
    if (await sameVolume(source, destParent)) {
      const clone = options.cloneDirectory ?? defaultCloneDirectory
      try {
        await clone(source, dest)
        return 'cloned'
      } catch {
        // Safe to remove because we verified `dest` did not exist before cloning.
        await rm(dest, { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }
  await cp(source, dest, { recursive: true, verbatimSymlinks: true, force: true })
  return 'copied'
}

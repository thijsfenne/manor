import { execFile } from 'node:child_process'
import { lstat, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { childProcessEnv } from './childEnv.js'
import { gitBinary } from './gitBinary.js'
import { scratchDirectoryName } from './scratch.js'

const run = promisify(execFile)

/** Folders a package manager or toolchain writes again on demand. */
const REBUILDABLE = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'Pods', 'DerivedData'])

/** Left behind beside kept files. An agent that comes back to the Session reads it; the sweep skips the folder on it. */
const MARKER = '.manor-cleaned'

/** What the transcripts still say about one chat's work folder. */
export interface ScratchMentions {
  /** Every message of the chat, plus messages elsewhere that name its folder. */
  texts: readonly string[]
  /** Absolute paths of pictures its tool calls show in the trace. */
  pictures: readonly string[]
}

export interface ScratchCleanup {
  filesRemoved: number
  bytesRemoved: number
  bytesKept: number
}

const decoded = (text: string): string => text.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
  try { return decodeURIComponent(encoded) } catch { return encoded }
})

/** Answers whether a message named a file or folder. When in doubt it did: a kept file costs less than a lost one. */
function mentionReader(folder: string, mentions: ScratchMentions) {
  const raw = mentions.texts.join('\n')
  const text = (raw.includes('%') ? `${raw}\n${decoded(raw)}` : raw).normalize('NFC')
  const tokens = new Set<string>()
  for (const token of text.split(/[\s`"'()<>[\]|,;:*{}=]+/)) {
    const whole = token.replace(/[.!?]+$/, '')
    for (const part of [token, whole]) {
      tokens.add(part)
      // `./out/` and `out/` both name the folder `out`; a bare `out` is an ordinary word.
      if (part.includes('/')) tokens.add(`/${part.replace(/^\.?\/+/, '').replace(/\/+$/, '')}`)
      for (const segment of part.split('/')) tokens.add(`file:${segment}`)
    }
  }
  /** A name with a space or a bracket never survives the split, so it is looked up in the text itself. */
  const plain = (name: string) => !/[\s`"'()<>[\]|,;:*{}=]/.test(name)
  const absolute = new Set([...text.matchAll(new RegExp(`${folder}(/[^\\s\`"'<>()[\\]|]+)`, 'g'))]
    .map((match) => match[1]!.replace(/[.,:;/!?]+$/, '')))
  return {
    file: (name: string) => plain(name) ? tokens.has(`file:${name}`) : text.includes(name),
    /** `relative` starts with a slash, as in `/out/frames`. */
    folder: (relative: string) => absolute.has(relative) || tokens.has(relative)
      || (!plain(relative) && text.includes(relative.slice(1))),
  }
}

/**
 * True only when Git says a checkout holds nothing of its own: no change, no stash and no
 * commit missing on its remote, on a branch or in the reflog, which also holds a commit
 * only a local tag names. Any doubt or error keeps the checkout. Ignored files do not count: they are kept by name, like any other work file.
 */
async function savedElsewhere(checkout: string): Promise<boolean> {
  const git = async (...args: string[]) => (await run(gitBinary(),
    ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: checkout, env: childProcessEnv(process.env, [], { GIT_CONFIG_GLOBAL: '/dev/null' }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout.trim()
  try {
    // A `.git` Git does not accept would answer for a repository further up.
    if (await git('rev-parse', '--show-prefix') !== '') return false
    return await git('status', '--porcelain') === ''
      && await git('stash', 'list') === ''
      && await git('rev-list', '-n', '1', 'HEAD', '--branches', '--reflog', '--not', '--remotes') === ''
  } catch {
    return false
  }
}

/**
 * Empties the work folder of a Session that ended, except for what someone may still look
 * for: a file or folder a message names, a picture the trace shows, and a Git checkout
 * with work that exists nowhere else. Files delivered in a chat are in the database, so
 * they do not depend on this folder. Undefined when there was nothing to do.
 *
 * The caller holds the chat's queue, so no turn works in the folder meanwhile.
 */
export async function cleanScratchFolder(options: {
  scratchRoot: string
  chatId: string
  /** The last sign of life of the chat; a folder already cleaned after it is left alone. */
  quietSince: number
  mentions: () => Promise<ScratchMentions>
  /** Counts what would go and touches nothing. */
  dryRun?: boolean
  now?: number
}): Promise<ScratchCleanup | undefined> {
  const folder = scratchDirectoryName(options.chatId)
  const root = path.join(options.scratchRoot, folder)
  const info = await lstat(root).catch(() => undefined)
  if (info?.isDirectory() !== true) return undefined
  const cleaned = await stat(path.join(root, MARKER)).catch(() => undefined)
  if (cleaned !== undefined && cleaned.mtimeMs > options.quietSince) return undefined

  const mentions = await options.mentions()
  const named = mentionReader(folder, mentions)
  const pictures = new Set(mentions.pictures.map((picture) => path.normalize(picture)))
  const result: ScratchCleanup = { filesRemoved: 0, bytesRemoved: 0, bytesKept: 0 }

  /** Why a folder's files stay: `none` do, the `named` ones, a whole named `folder`, or a whole `repo` with unsaved work. */
  type Mode = 'none' | 'named' | 'folder' | 'repo'
  /** Answers whether something in the folder stays. What cannot be read or removed stays too. */
  const walk = async (dir: string, asked: Mode, insideClone: boolean): Promise<boolean> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined)
    if (entries === undefined) return true
    let mode = asked
    let clone = insideClone
    if ((mode === 'named' || mode === 'folder') && entries.some((entry) => entry.name === '.git')) {
      clone = await savedElsewhere(dir)
      mode = clone ? 'named' : 'repo'
    } else if (mode === 'named' && ['HEAD', 'objects', 'refs'].every((name) => entries.some((entry) => entry.name === name))) {
      mode = 'repo' // A bare repository, which has no working tree to ask Git about.
    }
    let kept = false
    for (const entry of entries) {
      const target = path.join(dir, entry.name)
      const settled = mode === 'none' || mode === 'repo'
      if (entry.isDirectory()) {
        const next: Mode = settled ? mode
          : REBUILDABLE.has(entry.name) || (clone && entry.name === '.git') ? 'none'
          // A clone can be fetched again, so naming a folder inside it is no reason to keep that.
          : mode === 'folder' || (!clone && named.folder(target.slice(root.length))) ? 'folder' : 'named'
        if (await walk(target, next, clone)) kept = true
        continue
      }
      const stays = target !== path.join(root, MARKER) && (mode === 'repo' || mode === 'folder'
        || (mode === 'named' && (pictures.has(target) || (entry.name !== '.git' && named.file(entry.name.normalize('NFC'))))))
      const info = await lstat(target).catch(() => undefined)
      if (info === undefined) continue
      const bytes = info.blocks * 512
      if (!stays && (options.dryRun === true || await unlink(target).then(() => true, () => false))) {
        result.filesRemoved += 1
        result.bytesRemoved += bytes
      } else {
        kept = true
        result.bytesKept += bytes
      }
    }
    if (kept || options.dryRun === true) return kept
    return rmdir(dir).then(() => false, () => true)
  }

  const kept = await walk(root, 'named', false)
  if (kept && options.dryRun !== true) {
    const day = new Date(options.now ?? Date.now()).toISOString().slice(0, 10)
    await writeFile(path.join(root, MARKER), `Manor cleaned this work folder on ${day}, after its Session had been settled for a while. `
      + 'Files that messages name, pictures from the trace and Git work that was not pushed are still here.\n')
  }
  return result
}

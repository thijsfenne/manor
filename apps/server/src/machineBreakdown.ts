import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Chat, MachineBreakdown, MachineUser } from '@manor/contracts'

const execFileAsync = promisify(execFile)

export interface MachineProcess {
  pid: number
  ppid: number
  /** Percent of one core. */
  cpu: number
  /** Path of the program, or its bare name where macOS gives no more. */
  command: string
}

export interface ProcessTable {
  processes: MachineProcess[]
  /** Bytes per process, compressed and swapped memory included, as Activity Monitor counts it. */
  memory: ReadonlyMap<number, number>
  /** Working folder per process. Only the user's own processes tell theirs. */
  folders: ReadonlyMap<number, string>
}

const UNIT: Record<string, number> = { B: 1, K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 }

export const parsePs = (text: string): MachineProcess[] =>
  [...text.matchAll(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.+?)\s*$/gm)]
    .map(([, pid, ppid, cpu, command]) => ({ pid: Number(pid), ppid: Number(ppid), cpu: Number(cpu), command: command! }))

export const parseTop = (text: string): Map<number, number> =>
  new Map([...text.matchAll(/^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/gm)]
    .map(([, pid, amount, unit]) => [Number(pid), Number(amount) * UNIT[unit!]!]))

/** `lsof -Fpn` writes a `p<pid>` line and then an `n<folder>` line. */
export const parseFolders = (text: string): Map<number, string> => {
  const folders = new Map<number, string>()
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n/')) folders.set(pid, line.slice(1))
  }
  return folders
}

/** One reading of every process on this Mac: about 0.8 s of CPU, nearly all of it in `top`. */
async function readProcessTable(): Promise<ProcessTable> {
  const run = async (command: string, args: string[]) =>
    (await execFileAsync(command, args, { env: { LC_ALL: 'C' }, timeout: 10_000, maxBuffer: 8 * 2 ** 20 })).stdout
  // First and alone, so the two readers below do not show up as work of Manor's own.
  const processes = parsePs(await run('/bin/ps', ['-axo', 'pid=,ppid=,%cpu=,comm=']))
  const [memory, folders] = await Promise.all([
    run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem']).then(parseTop),
    // It exits with an error when one process ended meanwhile, with the others still listed.
    run('/usr/sbin/lsof', ['-w', '-b', '-a', '-d', 'cwd', '-u', String(process.getuid?.() ?? 0), '-Fpn'])
      .catch((error: { stdout?: string }) => error.stdout ?? '')
      .then(parseFolders),
  ])
  return { processes, memory, folders }
}

const SYSTEM = /^\/(System\/(?!Applications\/)|usr\/(?!local\/)|sbin\/|Library\/Apple\/)/

/** Only starts other programs, so it never names what it started. */
const SHELL = /(^|[/-])(sh|bash|zsh|login)$/

/** The outermost app bundle around a program. macOS's own parts count as the system, not as apps. */
const appBundle = (command: string): string | undefined =>
  SYSTEM.test(command) ? undefined : /^(\/.*?\.app)\//.exec(command)?.[1]

/** The app a program belongs to: the bundle around it, macOS itself, or the program's own name. */
export function appName(command: string): string {
  if (SYSTEM.test(command)) return 'macOS'
  const bundle = appBundle(command)
  return bundle === undefined ? path.basename(command).replace(/^-/, '') : path.basename(bundle, '.app')
}

/**
 * Which chat folder a working folder lies in: `<scratch>/<chat>` or
 * `<worktrees>/<project>/<chat>`. Every turn runs in one, and what it starts inherits it,
 * so this also finds a server that a Session left running.
 */
export function chatFolderOf(folder: string, roots: { scratch: string; worktrees: string }): string | undefined {
  const below = (root: string) => (folder.startsWith(root + path.sep) ? folder.slice(root.length + 1).split(path.sep) : [])
  return below(roots.scratch)[0] ?? below(roots.worktrees)[1]
}

/** Adds processes up per owner. `chatOf` answers undefined for a folder that is no chat's: Manor's own side work. */
export async function groupProcesses(
  { processes, memory, folders }: ProcessTable,
  options: {
    roots: { scratch: string; worktrees: string }
    serverPid: number
    cores: number
    chatOf: (folder: string) => Promise<{ id: string; title: string } | undefined>
    iconSrc: (bundle: string) => string
  },
): Promise<MachineUser[]> {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]))
  const chats = new Map<string, Promise<{ id: string; title: string } | undefined>>()
  const users = new Map<string, MachineUser>()

  for (const entry of processes) {
    let owner: { chatId: string | null; name: string } | undefined
    let top = entry
    const seen = new Set<number>()
    for (let at: MachineProcess | undefined = entry; at !== undefined && at.pid > 1 && !seen.has(at.pid); at = byPid.get(at.ppid)) {
      seen.add(at.pid)
      if (!SHELL.test(at.command)) top = at
      const folder = chatFolderOf(folders.get(at.pid) ?? '', options.roots)
      if (folder !== undefined) {
        if (!chats.has(folder)) chats.set(folder, options.chatOf(folder))
        const chat = await chats.get(folder)
        owner = chat === undefined ? { chatId: null, name: 'Manor' } : { chatId: chat.id, name: chat.title }
        break
      }
      if (at.pid === options.serverPid) {
        owner = { chatId: null, name: 'Manor' }
        break
      }
    }
    // What an app starts counts for that app, the way a build in a terminal is the terminal's.
    owner ??= { chatId: null, name: appName(top.command) }
    const key = owner.chatId ?? `app ${owner.name}`
    const user = users.get(key) ?? { ...owner, memory: 0, cpu: 0 }
    user.memory += memory.get(entry.pid) ?? 0
    user.cpu += entry.cpu / options.cores
    // Manor's own server has no bundle where it runs without the desktop app, so any part that has one will do.
    const bundle = owner.chatId === null && owner.name === appName(top.command) ? appBundle(top.command) : undefined
    if (bundle !== undefined) user.iconSrc ??= options.iconSrc(bundle)
    users.set(key, user)
  }
  return [...users.values()]
}

/** What uses this machine, read only when a client asks. Clients that ask at once share one reading. */
export function createMachineBreakdown(options: {
  scratch: string
  worktrees: string
  getChat: (id: string) => Promise<Pick<Chat, 'id' | 'title' | 'parentChatId'> | undefined>
  /** The link that serves the icon of an app bundle on this machine. */
  iconSrc: (bundle: string) => string
  read?: () => Promise<ProcessTable>
  platform?: NodeJS.Platform
}): () => Promise<MachineBreakdown> {
  const { read = readProcessTable, platform = process.platform } = options
  let pending: Promise<MachineBreakdown> | undefined

  const chatOf = async (folder: string) => {
    const chat = await options.getChat(folder)
    // A side chat or subagent is listed under the chat it hangs off, which is the one that opens.
    return chat?.parentChatId == null ? chat : (await options.getChat(chat.parentChatId)) ?? chat
  }
  // `lsof` names the real folder, also where a root is reached through a link.
  const real = (root: string) => realpath(root).catch(() => root)

  const measure = async (): Promise<MachineBreakdown> => {
    if (platform !== 'darwin') return { users: null }
    try {
      const [table, scratch, worktrees] = await Promise.all([read(), real(options.scratch), real(options.worktrees)])
      return { users: await groupProcesses(table, { roots: { scratch, worktrees }, serverPid: process.pid, cores: os.cpus().length, chatOf, iconSrc: options.iconSrc }) }
    } catch (error: unknown) {
      console.error('[manor] could not read what uses this machine', error)
      return { users: null }
    }
  }
  return () => {
    pending ??= measure().finally(() => { pending = undefined })
    return pending
  }
}

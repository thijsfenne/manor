import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import type { NotchGroup, NotchGroupId, NotchRow, NotchStatus } from '@manor/contracts'

/**
 * The status surface in the notch of the Mac's display.
 *
 * A small native helper draws it, because only AppKit knows where the notch is and a
 * second Chromium window costs twice the memory. The helper knows nothing about Manor:
 * the page derives the status from the same rules as its own lists and the dock count,
 * main passes it on as one JSON line on the helper's stdin, and a clicked row comes back
 * as one line on its stdout. The helper runs only while the switch in Settings is on.
 */

/** The preload repeats these literals; `smoke:preload` proves the two still agree. */
export const NOTCH_AVAILABLE_CHANNEL = 'manor:notch:available'
export const NOTCH_SET_CHANNEL = 'manor:notch:set'

/** A helper that exits sooner than this after its start counts as a failed start. */
const STEADY_MS = 10_000
const MAX_QUICK_FAILURES = 3
const RESPAWN_MS = 1_000
/** More rows than the page ever sends; a status past it did not come from the page. */
const MAX_ROWS = 16
const MAX_TEXT = 200
const GROUP_IDS: readonly NotchGroupId[] = ['needs', 'working', 'done']

/** The helper this app carries, or null off macOS and in a build without one. */
export function notchHelperPath(options: { packaged: boolean; resourcesPath: string; appPath: string; platform?: NodeJS.Platform }): string | null {
  if ((options.platform ?? process.platform) !== 'darwin') return null
  const helper = options.packaged
    ? path.join(options.resourcesPath, 'notch', 'manor-notch')
    : path.join(options.appPath, '.notch-helper', 'manor-notch')
  return existsSync(helper) ? helper : null
}

type SpawnHelper = (helper: string) => ChildProcess

// EOF on stdin tells the helper its host is gone, so a crashed Manor leaves no shape behind.
const spawnHelper: SpawnHelper = (helper) => spawn(helper, [], { stdio: ['pipe', 'pipe', 'ignore'] })

/**
 * One helper process, alive exactly while there is a status to draw. An unexpected exit
 * is retried; a helper that keeps dying right after its start is given up on until the
 * switch is turned off and on again.
 */
export class NotchSurface {
  private status: NotchStatus | null = null
  private child: ChildProcess | null = null
  private startedAt = 0
  private quickFailures = 0
  private respawn: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly helper: string | null,
    private readonly onOpen: (chatId: string) => void,
    private readonly spawnFn: SpawnHelper = spawnHelper,
  ) {}

  get available(): boolean {
    return this.helper !== null
  }

  /** Whether the switch is on: the page has handed over a status to draw. */
  get active(): boolean {
    return this.helper !== null && this.status !== null
  }

  /** The status to draw. Null takes the surface and its process away at once. */
  set(status: NotchStatus | null): void {
    this.status = status
    if (status === null) {
      this.end()
      return
    }
    if (this.child !== null) this.write()
    else if (this.respawn === null && this.quickFailures < MAX_QUICK_FAILURES) this.start()
  }

  private start(): void {
    if (this.helper === null || this.status === null) return
    this.startedAt = Date.now()
    let child: ChildProcess
    try {
      child = this.spawnFn(this.helper)
    } catch (error: unknown) {
      console.error('[manor] the notch helper did not start:', error instanceof Error ? error.message : error)
      this.ended()
      return
    }
    this.child = child
    child.once('error', (error) => console.error('[manor] the notch helper did not start:', error.message))
    // A helper that died takes the pipe with it; its `close` below is what answers that.
    child.stdin?.on('error', () => undefined)
    let pending = ''
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) this.heard(line)
    })
    // `close` follows both an exit and a spawn that failed, which emits no `exit`.
    child.once('close', () => {
      if (this.child !== child) return
      this.child = null
      this.ended()
    })
    this.write()
  }

  private write(): void {
    this.child?.stdin?.write(`${JSON.stringify({ type: 'state', state: this.status })}\n`)
  }

  private heard(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (typeof message !== 'object' || message === null) return
    const { type, chatId } = message as Record<string, unknown>
    if (type === 'open' && typeof chatId === 'string' && chatId !== '') this.onOpen(chatId)
  }

  private end(): void {
    if (this.respawn !== null) clearTimeout(this.respawn)
    this.respawn = null
    this.quickFailures = 0
    const child = this.child
    this.child = null
    child?.stdin?.end()
    child?.kill('SIGTERM')
  }

  private ended(): void {
    if (this.status === null) return
    this.quickFailures = Date.now() - this.startedAt < STEADY_MS ? this.quickFailures + 1 : 0
    if (this.quickFailures >= MAX_QUICK_FAILURES) {
      console.error('[manor] the notch helper keeps exiting; turn the switch in Settings off and on to try again')
      return
    }
    this.respawn = setTimeout(() => {
      this.respawn = null
      this.start()
    }, RESPAWN_MS)
  }
}

/**
 * The page's two calls. Only the Manor window may make them, and what it sends is
 * checked again here: the helper draws these strings above every other app.
 */
export function registerNotchIpc(owner: () => BrowserWindow | null, surface: NotchSurface): void {
  const owned = (senderId: number) => {
    const window = owner()
    if (window === null || window.isDestroyed() || senderId !== window.webContents.id) {
      throw new Error('Notch IPC came from outside the Manor window.')
    }
  }
  ipcMain.handle(NOTCH_AVAILABLE_CHANNEL, (event) => {
    owned(event.sender.id)
    return surface.available
  })
  ipcMain.handle(NOTCH_SET_CHANNEL, (event, status: unknown) => {
    owned(event.sender.id)
    surface.set(status === null ? null : checkedNotchStatus(status))
  })
}

export function checkedNotchStatus(value: unknown): NotchStatus {
  if (typeof value !== 'object' || value === null) throw new Error('A notch status has to be an object.')
  const { rest, groups, more } = value as Record<string, unknown>
  if (!Array.isArray(groups) || groups.length > GROUP_IDS.length) throw new Error('A notch status needs its groups.')
  const checked = groups.map(checkedGroup)
  if (checked.reduce((sum, group) => sum + group.rows.length, 0) > MAX_ROWS) throw new Error('A notch status holds too many rows.')
  return { rest: rest === null ? null : checkedRest(rest), groups: checked, more: checkedCount(more) }
}

function checkedRest(value: unknown): NonNullable<NotchStatus['rest']> {
  if (typeof value !== 'object' || value === null) throw new Error('A notch count has to be an object.')
  const { kind, count } = value as Record<string, unknown>
  return { kind: checkedGroupId(kind), count: checkedCount(count) }
}

function checkedGroup(value: unknown): NotchGroup {
  if (typeof value !== 'object' || value === null) throw new Error('A notch group has to be an object.')
  const { id, label, rows } = value as Record<string, unknown>
  if (!Array.isArray(rows)) throw new Error('A notch group needs its rows.')
  return { id: checkedGroupId(id), label: checkedText(label), rows: rows.map(checkedRow) }
}

function checkedRow(value: unknown): NotchRow {
  if (typeof value !== 'object' || value === null) throw new Error('A notch row has to be an object.')
  const { chatId, title, detail } = value as Record<string, unknown>
  if (typeof chatId !== 'string' || chatId === '') throw new Error('A notch row needs a chat id.')
  return { chatId, title: checkedText(title), detail: checkedText(detail) }
}

function checkedGroupId(value: unknown): NotchGroupId {
  const id = GROUP_IDS.find((known) => known === value)
  if (id === undefined) throw new Error('A notch group needs a known id.')
  return id
}

function checkedText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Notch text has to be a string.')
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
}

function checkedCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('A notch count has to be a number.')
  return Math.floor(value)
}

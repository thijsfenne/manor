import { execFile } from 'node:child_process'

/**
 * Which parked page drops its renderer when the browser holds too many, or when the Mac
 * runs short of memory. No clock decides it: a tab stays live however long the user is
 * away, and goes only when it is the least recently seen one over the cap, the way
 * desktop browsers unload tabs.
 */
export interface LiveTab {
  chatId: string
  tabId: string
  /** When the tab was last on screen or acted on. */
  seenAt: number
  /** The page the user is looking at; it is not a background tab and never counts. */
  onScreen: boolean
  /** Counts toward the cap but is never taken: pinned, audible, held by a turn, or mid-load. */
  kept: boolean
  /** The renderer process, for weighing tabs under memory pressure. */
  pid?: number
}

export type MemoryPressure = 'normal' | 'warn' | 'critical'

/**
 * The tab to discard next, or none. Over the cap it is the least recently seen one.
 * Under memory pressure it is the heaviest of the older half, so one discard frees as
 * much as it can without reaching for a page the user just left. `memory` maps a
 * process id to its resident kilobytes; tabs that share a process split its weight.
 */
export function pickDiscard(tabs: readonly LiveTab[], reason: 'cap' | 'pressure', memory?: ReadonlyMap<number, number>): LiveTab | undefined {
  const oldest = tabs.filter((tab) => !tab.onScreen && !tab.kept).sort((a, b) => a.seenAt - b.seenAt)
  if (reason === 'cap' || memory === undefined || memory.size === 0) return oldest[0]
  const sharing = new Map<number, number>()
  for (const tab of tabs) if (tab.pid !== undefined) sharing.set(tab.pid, (sharing.get(tab.pid) ?? 0) + 1)
  const weight = (tab: LiveTab) => tab.pid === undefined ? 0 : (memory.get(tab.pid) ?? 0) / (sharing.get(tab.pid) ?? 1)
  // Stable sort keeps the older tab first between equal weights.
  return oldest.slice(0, Math.ceil(oldest.length / 2)).sort((a, b) => weight(b) - weight(a))[0]
}

/**
 * The kernel's own pressure level, the reading Chromium's macOS monitor follows:
 * 1 normal, 2 warn, 4 critical. Electron exposes no pressure event, and its free-memory
 * figure on macOS leaves out the cache the system reclaims, so it reads low on a healthy
 * Mac. Undefined elsewhere and when the reading fails, which leaves the cap as the limit.
 */
export function readMemoryPressure(): Promise<MemoryPressure | undefined> {
  if (process.platform !== 'darwin') return Promise.resolve(undefined)
  return new Promise((resolve) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2_000 }, (error, stdout) => {
      const level = error === null ? Number(stdout.trim()) : Number.NaN
      resolve(level >= 4 ? 'critical' : level >= 2 ? 'warn' : level === 1 ? 'normal' : undefined)
    })
  })
}

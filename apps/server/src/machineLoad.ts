import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import { promisify } from 'node:util'
import { MACHINE_LOAD_HIGH, type MachineLoad, type MachineShare, type ServerMessage } from '@manor/contracts'

const execFileAsync = promisify(execFile)

export const SAMPLE_MS = 5_000
/** CPU is the mean over this long, so a build step or an app that opens does not count as a busy Mac. */
export const CPU_WINDOW_MS = 30_000
/** Once high, a reading stays high until it is this far below the threshold. */
const HIGH_RELEASE = 5

/** Counted since the machine started: time its cores worked, and all of their time. */
export interface CpuTimes { busy: number; total: number }

export interface MachineReadings {
  /** Bytes in use and in all, or null where this machine does not say. */
  memory: () => Promise<{ used: number; total: number } | null>
  cpu: () => CpuTimes
  disk: () => Promise<{ used: number; total: number } | null>
}

/**
 * Activity Monitor's Memory Used, out of `vm_stat`: all memory but the free pages and what
 * it calls Cached Files (file-backed and purgeable pages), which macOS hands back the
 * moment a program asks. Adding up app, wired and compressed memory instead falls short.
 */
export function memoryUsedFromVmStat(text: string, total: number): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm').exec(text)?.[1])
  const used = total - (pages('Pages free') + pages('File-backed pages') + pages('Pages purgeable')) * pageSize
  return Number.isFinite(used) && used > 0 ? used : null
}

/** Reads the machine this server runs on; `dir` is on the disk Manor writes to. */
export const machineReadings = (dir: string): MachineReadings => ({
  memory: async () => {
    const total = os.totalmem()
    // Elsewhere Node already reports what programs can still get, cache included.
    if (process.platform !== 'darwin') return { used: total - os.freemem(), total }
    const { stdout } = await execFileAsync('/usr/bin/vm_stat', { env: {}, timeout: 2_000 })
    const used = memoryUsedFromVmStat(stdout, total)
    return used === null ? null : { used, total }
  },
  cpu: () => {
    let busy = 0
    let total = 0
    for (const { times } of os.cpus()) {
      const working = times.user + times.nice + times.sys + times.irq
      busy += working
      total += working + times.idle
    }
    return { busy, total }
  },
  disk: async () => {
    const { blocks, bavail, bsize } = await statfs(dir)
    return blocks === 0 ? null : { used: (blocks - bavail) * bsize, total: blocks * bsize }
  },
})

const percentOf = (part: number, whole: number) => Math.min(100, Math.max(0, Math.round((part / whole) * 100)))
const share = (reading: { used: number; total: number } | null): MachineShare | null =>
  reading === null ? null : { ...reading, percent: percentOf(reading.used, reading.total) }

/**
 * How full the machine is, sampled only while a client watches and sent only to those that
 * do. Nothing is stored: the last reading lives here and a new watcher gets it at once.
 */
export function createMachineLoad({ readings, now = Date.now }: { readings: MachineReadings; now?: () => number }) {
  const watchers = new Map<object, (message: ServerMessage) => void>()
  let ticks: ({ at: number } & CpuTimes)[] = []
  let load: MachineLoad | null = null
  let timer: NodeJS.Timeout | undefined
  let sampling = false

  const cpuPercent = (): number | null => {
    const at = now()
    const latest = { at, ...readings.cpu() }
    // Older ones are from before a pause in watching or a sleep, and say nothing about now.
    ticks = [...ticks.filter((tick) => at - tick.at <= 2 * CPU_WINDOW_MS), latest]
    // Null until a whole window has passed: a mean over a few seconds would be a spike.
    const start = ticks.filter((tick) => at - tick.at >= CPU_WINDOW_MS).at(-1)
    if (start === undefined || latest.total <= start.total) return null
    return percentOf(latest.busy - start.busy, latest.total - start.total)
  }

  const sample = async () => {
    sampling = true
    const cpu = cpuPercent()
    const [memory, disk] = await Promise.all([
      readings.memory().then(share, () => null),
      readings.disk().then(share, () => null),
    ])
    const threshold = load?.high === true ? MACHINE_LOAD_HIGH - HIGH_RELEASE : MACHINE_LOAD_HIGH
    load = { memory, cpu, disk, high: Math.max(memory?.percent ?? 0, cpu ?? 0) >= threshold }
    sampling = false
    for (const send of watchers.values()) send({ type: 'machine_load', load })
    if (watchers.size === 0) return
    timer = setTimeout(() => void sample(), SAMPLE_MS)
    timer.unref()
  }

  const unwatch = (client: object) => {
    watchers.delete(client)
    if (watchers.size > 0) return
    clearTimeout(timer)
    timer = undefined
  }

  return {
    watch(client: object, send: (message: ServerMessage) => void): void {
      const first = watchers.size === 0
      watchers.set(client, send)
      // The first watcher waits for a fresh reading; the last one may be hours old.
      if (first && !sampling) void sample()
      else if (load !== null && !first) send({ type: 'machine_load', load })
    },
    unwatch,
  }
}

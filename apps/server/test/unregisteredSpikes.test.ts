import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SPIKE_IDLE_MS, stopUnregisteredSpikes } from '../src/spikeSweep.js'

interface Listed { pid: number; ppid: number; startedAt: number; command: string; env: string }
/** A made-up process list: the real one could hold somebody's actual leftover spike. */
const mac = vi.hoisted(() => ({ now: 0, processes: [] as Listed[], unreadable: new Set<number>(), fails: false }))

vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util')
  const execFile = Object.assign(() => { throw new Error('unused') }, {
    [promisify.custom]: async (_file: string, args: string[]) => {
      if (mac.fails) throw new Error('ps failed')
      if (args[0] === 'eww') {
        const found = mac.processes.find((item) => item.pid === Number(args[2]))
        if (found === undefined || mac.unreadable.has(found.pid)) throw new Error('no such process')
        return { stdout: `${found.command} ${found.env}`, stderr: '' }
      }
      const elapsed = (ms: number) => {
        const s = Math.max(0, Math.floor(ms / 1000))
        return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((part) => String(part).padStart(2, '0')).join(':')
      }
      return {
        stdout: mac.processes.map((item) => args[1] === 'pid=,pgid='
          ? `${item.pid} ${item.pid}`
          : `${item.pid} ${item.pid} ${item.ppid} ${elapsed(mac.now - item.startedAt)} ${item.command}`).join('\n'),
        stderr: '',
      }
    },
  })
  return { ...await importOriginal<typeof import('node:child_process')>(), execFile }
})

const BOOT = Date.UTC(2026, 0, 1)
const MINUTE = 60_000
const daemon = (startedAt: number, pid = 4_194_310): Listed => ({
  pid, ppid: 1, startedAt, command: 'node /x/skills/verify-manor/session-daemon.mjs', env: 'MANOR_VERIFY_ORIGIN=http://127.0.0.1:43180',
})
const pass = (sinceBoot: number) => {
  mac.now = BOOT + sinceBoot
  return stopUnregisteredSpikes({ startedBefore: BOOT, now: mac.now })
}

describe('stopUnregisteredSpikes', () => {
  let signals: [number, unknown][] = []
  let refuse = false
  beforeEach(() => {
    signals = []
    refuse = false
    Object.assign(mac, { processes: [], unreadable: new Set(), fails: false })
    // Never call through: these pids are made up.
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      signals.push([pid, signal])
      if (refuse) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      mac.processes = mac.processes.filter((item) => item.pid !== -pid)
      return true
    })
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('is not cleared before the server is up longer than the limit', async () => {
    expect(await pass(0)).toEqual({ stopped: 0, cleared: false })
    expect(await pass(SPIKE_IDLE_MS)).toEqual({ stopped: 0, cleared: false })
    expect(await pass(SPIKE_IDLE_MS + 1000)).toEqual({ stopped: 0, cleared: true })
  })

  it('stops one still young at boot once it ages, and is cleared only by the pass after', async () => {
    mac.processes = [daemon(BOOT - MINUTE)]
    expect(await pass(MINUTE)).toEqual({ stopped: 0, cleared: false })
    expect(signals).toEqual([])
    expect(await pass(20 * MINUTE)).toEqual({ stopped: 1, cleared: false })
    expect(signals).toEqual([[-4_194_310, 'SIGTERM']])
    expect(await pass(21 * MINUTE)).toEqual({ stopped: 0, cleared: true })
  })

  it('is not cleared while a group that refuses the signal remains', async () => {
    mac.processes = [daemon(BOOT - MINUTE)]
    refuse = true
    for (const at of [20, 21, 22]) expect((await pass(at * MINUTE)).cleared).toBe(false)
    expect(signals).toHaveLength(3)
    mac.processes = []
    expect((await pass(23 * MINUTE)).cleared).toBe(true)
  })

  it('waits for a browser from before boot whose parent still runs, which is stopped once orphaned', async () => {
    const browser: Listed = { ...daemon(BOOT - MINUTE), ppid: 4_194_311, command: '/x/chrome-headless-shell --headless' }
    mac.processes = [browser]
    expect(await pass(20 * MINUTE)).toEqual({ stopped: 0, cleared: false })
    browser.ppid = 1
    expect(await pass(21 * MINUTE)).toEqual({ stopped: 1, cleared: false })
    expect(await pass(22 * MINUTE)).toEqual({ stopped: 0, cleared: true })
  })

  it('is not cleared by a pass that could not read a possible leftover', async () => {
    mac.processes = [daemon(BOOT - MINUTE)]
    mac.unreadable.add(4_194_310)
    expect(await pass(20 * MINUTE)).toEqual({ stopped: 0, cleared: false })
    mac.unreadable.clear()
    expect(await pass(21 * MINUTE)).toEqual({ stopped: 1, cleared: false })
  })

  it('fails with its listing instead of being cleared', async () => {
    mac.fails = true
    await expect(pass(20 * MINUTE)).rejects.toThrow('ps failed')
  })

  it('waits for one started within the second before boot, whose age reads a second short', async () => {
    mac.processes = [daemon(BOOT - 300)]
    // Read at a whole second its age is cut from 1200.3 to 1200 s, so it looks started at boot.
    expect(await pass(20 * MINUTE)).toEqual({ stopped: 0, cleared: false })
    expect(await pass(20 * MINUTE + 800)).toEqual({ stopped: 1, cleared: false })
  })

  it('spares what started after boot, is registered or is no spike, and is cleared beside it', async () => {
    mac.processes = [
      daemon(BOOT + MINUTE, 4_194_310),
      { ...daemon(BOOT - MINUTE, 4_194_311), env: 'MANOR_VERIFY_ORIGIN=http://127.0.0.1:43180 MANOR_VERIFY_SPIKE=43180-a' },
      { ...daemon(BOOT - MINUTE, 4_194_312), command: 'tsx src/main.ts', env: 'MANOR_DRIVER=claude' },
    ]
    expect(await pass(40 * MINUTE)).toEqual({ stopped: 0, cleared: true })
    expect(signals).toEqual([])
  })
})

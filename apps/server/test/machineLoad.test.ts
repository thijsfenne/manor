import type { MachineLoad, ServerMessage } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CPU_WINDOW_MS, SAMPLE_MS, createMachineLoad, memoryUsedFromVmStat } from '../src/machineLoad.js'

const TOTAL = 16 * 1024 ** 3
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    20909.
Pages active:                                 260497.
Pages inactive:                               257407.
Pages wired down:                             152127.
Pages purgeable:                                1222.
"Translation faults":                    53824024055.
File-backed pages:                            284614.
Anonymous pages:                              235792.
Pages stored in compressor:                   710440.
Pages occupied by compressor:                 315776.
`

describe('the memory measure', () => {
  it('counts everything but free memory and the file cache', () => {
    expect(memoryUsedFromVmStat(VM_STAT, TOTAL)).toBe(TOTAL - (20909 + 284614 + 1222) * 16384)
  })

  it('says nothing rather than guess when a line is missing', () => {
    expect(memoryUsedFromVmStat(VM_STAT.replace('File-backed pages', 'File pages'), TOTAL)).toBeNull()
  })
})

describe('the machine load sampler', () => {
  let memory = 50
  let cpu = 0
  let ticks = { busy: 0, total: 0 }
  let reads = 0
  const sent: MachineLoad[] = []
  const send = (message: ServerMessage) => { if (message.type === 'machine_load') sent.push(message.load) }
  const latest = () => sent.at(-1)!
  const client = {}

  beforeEach(() => {
    vi.useFakeTimers()
    memory = 50
    cpu = 0
    ticks = { busy: 0, total: 0 }
    reads = 0
    sent.length = 0
  })
  afterEach(() => { vi.useRealTimers() })

  const sampler = () => createMachineLoad({
    readings: {
      memory: async () => { reads += 1; return { used: memory, total: 100 } },
      cpu: () => ({ ...ticks }),
      disk: async () => ({ used: 40, total: 100 }),
    },
  })
  /** Runs the clock with the cores this busy. */
  const run = async (ms: number, busy = cpu) => {
    for (let passed = 0; passed < ms; passed += SAMPLE_MS) {
      ticks = { busy: ticks.busy + busy, total: ticks.total + 100 }
      await vi.advanceTimersByTimeAsync(SAMPLE_MS)
    }
  }

  it('reads nothing until a client watches, and stops when the last one leaves', async () => {
    const load = sampler()
    const other = {}
    await run(60_000)
    expect(reads).toBe(0)

    load.watch(client, send)
    await vi.advanceTimersByTimeAsync(0)
    expect(latest()).toEqual({ memory: { used: 50, total: 100, percent: 50 }, cpu: null, disk: { used: 40, total: 100, percent: 40 }, high: false })
    // A second window gets the reading there is, at no cost.
    load.watch(other, send)
    expect([reads, sent.length]).toEqual([1, 2])

    load.unwatch(client)
    await run(SAMPLE_MS)
    expect(reads).toBe(2)
    load.unwatch(other)
    await run(60_000)
    expect(reads).toBe(2)
  })

  it('is high from 90 and lets go only below 85, so a value around the threshold does not flicker', async () => {
    const load = sampler()
    const highs: boolean[] = []
    load.watch(client, send)
    for (const percent of [89, 90, 89, 91, 85, 84, 89, 90]) {
      memory = percent
      await run(SAMPLE_MS)
      highs.push(latest().high)
    }
    expect(highs).toEqual([false, true, true, true, true, false, false, true])
  })

  it('takes CPU over half a minute: a short spike stays quiet, lasting work does not', async () => {
    const load = sampler()
    load.watch(client, send)
    // Busy from the first sample on, but not measured for a whole window yet.
    await run(CPU_WINDOW_MS - SAMPLE_MS, 100)
    expect(latest()).toMatchObject({ cpu: null, high: false })
    await run(60_000, 10)
    await run(15_000, 100)
    expect(latest()).toMatchObject({ cpu: 55, high: false })
    await run(CPU_WINDOW_MS, 95)
    expect(latest()).toMatchObject({ cpu: 95, high: true })
  })

  it('starts the CPU mean over after a pause', async () => {
    const load = sampler()
    load.watch(client, send)
    await run(CPU_WINDOW_MS + SAMPLE_MS, 100)
    expect(latest().cpu).toBe(100)
    load.unwatch(client)
    await run(10 * 60_000, 100)
    load.watch(client, send)
    await vi.advanceTimersByTimeAsync(0)
    expect(latest()).toMatchObject({ cpu: null, high: false })
  })

  it('leaves out a part it cannot read and goes on', async () => {
    const load = createMachineLoad({
      readings: { memory: () => Promise.reject(new Error('no vm_stat')), cpu: () => ticks, disk: async () => null },
    })
    load.watch(client, send)
    await run(2 * SAMPLE_MS)
    expect(sent).toHaveLength(3)
    expect(latest()).toEqual({ memory: null, cpu: null, disk: null, high: false })
  })
})

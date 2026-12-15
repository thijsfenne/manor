import type { Driver, ProviderUsage, ServerMessage, TurnHandle } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderUsageService, headroomNote } from '../src/providerUsage.js'

const never: Driver['startTurn'] = (): TurnHandle => {
  throw new Error('this driver exists to be probed, not to run turns')
}

const ok = (provider: ProviderUsage['provider'], usedPercent: number, fetchedAt: number): ProviderUsage => ({
  provider,
  status: 'ok',
  plan: 'max',
  fetchedAt,
  windows: [{ label: 'Weekly', usedPercent }],
})

const down = (provider: ProviderUsage['provider'], fetchedAt: number): ProviderUsage => ({
  provider,
  status: 'unavailable',
  fetchedAt,
  windows: [],
})

/** A driver whose probe returns whatever the test queues, and counts the calls. */
function stubDriver(replies: (() => Promise<ProviderUsage>)[]) {
  const state = { calls: 0 }
  const driver: Driver = {
    startTurn: never,
    readProviderUsage: async () => {
      const reply = replies[Math.min(state.calls, replies.length - 1)]
      state.calls += 1
      if (reply === undefined) throw new Error('no reply queued')
      return await reply()
    },
  }
  return { driver, state }
}

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

describe('ProviderUsageService', () => {
  it('reports nothing at all when no driver can answer', () => {
    const service = new ProviderUsageService({
      // The mock driver's shape: a runtime with no subscription behind it.
      drivers: { claude: { startTurn: never } },
      broadcast: () => undefined,
    })

    expect(service.enabled).toBe(false)
    expect(service.message().perProvider).toEqual([])
  })

  it('shows Antigravity only once there is an account, and again leaves it out after sign-out', async () => {
    const readings: (ProviderUsage | null)[] = [null, down('antigravity', 100), null]
    const service = new ProviderUsageService({
      drivers: { antigravity: { readProviderUsage: () => Promise.resolve(readings.shift() ?? null) } },
      broadcast: () => undefined,
      now: () => 100,
    })
    expect(service.message().perProvider).toEqual([])
    const read = async () => { service.refresh('antigravity'); await settle(); return service.message().perProvider }
    expect(await read()).toEqual([])
    expect(await read()).toEqual([down('antigravity', 100)])
    expect(await read()).toEqual([])
  })

  it('passes on what a provider says about the subscription, and nothing when it says nothing', async () => {
    const readings = [ok('grok', 40, 100), { ...down('grok', 100), subscription: 'ended' as const }, down('grok', 100), { ...ok('grok', 1, 100), subscription: 'active' as const }]
    const told: string[] = []
    const service = new ProviderUsageService({
      drivers: { grok: { readProviderUsage: () => Promise.resolve(readings.shift()!) } },
      broadcast: () => undefined,
      now: () => 100,
      onSubscription: (provider, subscription) => told.push(`${provider} ${subscription}`),
    })
    for (let round = 0; round < 4; round += 1) { service.refresh('grok'); await settle() }
    expect(told).toEqual(['grok ended', 'grok active'])
  })

  it('probes on the zero-to-one client edge and broadcasts the reading', async () => {
    const { driver, state } = stubDriver([async () => ok('codex', 41, 100)])
    const sent: ServerMessage[] = []
    const service = new ProviderUsageService({
      drivers: { codex: driver },
      broadcast: (message) => sent.push(message),
      now: () => 100,
    })

    // Before anything connects the panel still has an answer, and it is honest.
    expect(service.message().perProvider).toEqual([down('codex', 100)])

    service.setClientCount(1)
    await settle()

    expect(state.calls).toBe(1)
    expect(sent).toHaveLength(1)
    expect(service.message().perProvider).toEqual([ok('codex', 41, 100)])

    // A second client is not a new edge; the reading it gets is the one in hand.
    service.setClientCount(2)
    await settle()
    expect(state.calls).toBe(1)
  })

  it('starts Antigravity once when the app first opens, then only after a turn on it or when the user asks', async () => {
    const antigravity = stubDriver([async () => ok('antigravity', 10, 100)])
    const codex = stubDriver([async () => ok('codex', 10, 100)])
    let now = 100
    const service = new ProviderUsageService({
      drivers: { antigravity: antigravity.driver, codex: codex.driver },
      broadcast: () => undefined,
      now: () => now,
      refreshMs: 5,
    })
    service.start()
    service.setClientCount(1)
    await settle()
    for (let tick = 0; tick < 3; tick += 1) {
      now += 10 * 60_000
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(codex.state.calls).toBeGreaterThan(1)
    expect(antigravity.state.calls).toBe(1)
    // A window that closes and opens again is no new start of the app.
    service.setClientCount(0)
    service.setClientCount(1)
    await settle()
    expect(antigravity.state.calls).toBe(1)
    service.stop()

    service.noteTurnEnded('antigravity')
    await settle()
    expect(antigravity.state.calls).toBe(2)
    now += 60_000
    service.refreshNow()
    await settle()
    expect(antigravity.state.calls).toBe(3)
  })

  it('reads a provider again while its turn spends, at most every two minutes', async () => {
    const antigravity = stubDriver([async () => ok('antigravity', 10, 100), async () => ok('antigravity', 20, 100)])
    let now = 100
    const service = new ProviderUsageService({ drivers: { antigravity: antigravity.driver }, broadcast: () => undefined, now: () => now })
    service.noteSpending('antigravity')
    service.noteSpending('antigravity')
    await settle()
    expect(antigravity.state.calls).toBe(1)
    now += 60_000
    service.noteSpending('antigravity')
    await settle()
    expect(antigravity.state.calls).toBe(1)
    now += 61_000
    service.noteSpending('antigravity')
    await settle()
    expect(antigravity.state.calls).toBe(2)
    expect(service.message().perProvider).toEqual([ok('antigravity', 20, 100)])
  })

  it('debounces every terminal turn down to one probe per window', async () => {
    const { driver, state } = stubDriver([async () => ok('claude', 12, 0)])
    let clock = 0
    const service = new ProviderUsageService({
      drivers: { claude: driver },
      broadcast: () => undefined,
      now: () => clock,
      debounceMs: 1_000,
    })

    clock = 5_000
    service.noteTurnEnded('claude')
    await settle()
    expect(state.calls).toBe(1)

    // Three turns end inside the window. None of them may spawn a CLI.
    clock = 5_100
    service.noteTurnEnded('claude')
    service.noteTurnEnded('claude')
    clock = 5_500
    service.noteTurnEnded('claude')
    await settle()
    expect(state.calls).toBe(1)

    clock = 7_000
    service.noteTurnEnded('claude')
    await settle()
    expect(state.calls).toBe(2)
  })

  it('refreshes on request past the turn debounce, and still answers a request it skips', async () => {
    const { driver, state } = stubDriver([async () => ok('claude', 12, 0)])
    let clock = 0
    const sent: ServerMessage[] = []
    const service = new ProviderUsageService({
      drivers: { claude: driver },
      broadcast: (message) => sent.push(message),
      now: () => clock,
      debounceMs: 60_000,
    })

    clock = 5_000
    service.noteTurnEnded('claude')
    await settle()
    // Inside the turn debounce, but past the refresh floor: The user asked, so it probes.
    clock = 20_000
    service.refreshNow()
    await settle()
    expect(state.calls).toBe(2)

    // Moments later nothing is probed, yet the current reading goes out again.
    const before = sent.length
    clock = 21_000
    service.refreshNow()
    await settle()
    expect(state.calls).toBe(2)
    expect(sent.length).toBe(before + 1)
  })

  it('keeps the last good reading through a failure, and gives up after three', async () => {
    let clock = 1_000
    const { driver } = stubDriver([
      async () => ok('claude', 30, 1_000),
      async () => down('claude', 2_000),
      async () => down('claude', 3_000),
      async () => down('claude', 4_000),
    ])
    const service = new ProviderUsageService({
      drivers: { claude: driver },
      broadcast: () => undefined,
      now: () => clock,
      debounceMs: 0,
      failureLimit: 3,
    })

    service.noteTurnEnded('claude')
    await settle()
    expect(service.message().perProvider[0]).toEqual(ok('claude', 30, 1_000))

    // One and two: a blip. The number on screen is still true, still stamped with
    // the moment it was read, and better than blanking a working panel.
    clock = 2_000
    service.noteTurnEnded('claude')
    await settle()
    expect(service.message().perProvider[0]?.status).toBe('ok')

    clock = 3_000
    service.noteTurnEnded('claude')
    await settle()
    expect(service.message().perProvider[0]?.status).toBe('ok')

    // Three in a row is not a blip.
    clock = 4_000
    service.noteTurnEnded('claude')
    await settle()
    expect(service.message().perProvider[0]).toEqual(down('claude', 4_000))
  })

  it('shows unavailable straight away when there has never been a good reading', async () => {
    let clock = 0
    const { driver } = stubDriver([async () => down('codex', 500)])
    const service = new ProviderUsageService({
      drivers: { codex: driver },
      broadcast: () => undefined,
      now: () => clock,
      debounceMs: 0,
    })

    clock = 500
    service.noteTurnEnded('codex')
    await settle()

    expect(service.message().perProvider[0]?.status).toBe('unavailable')
  })

  it('survives a driver that breaks its contract and rejects', async () => {
    const driver: Driver = {
      startTurn: never,
      readProviderUsage: () => Promise.reject(new Error('boom')),
    }
    const sent: ServerMessage[] = []
    const service = new ProviderUsageService({
      drivers: { claude: driver },
      broadcast: (message) => sent.push(message),
      now: () => 10,
      debounceMs: 0,
    })

    service.noteTurnEnded('claude')
    await settle()

    expect(sent).toHaveLength(1)
    expect(service.message().perProvider[0]?.status).toBe('unavailable')
  })

  it('never runs two probes at once for one provider', async () => {
    let release: (usage: ProviderUsage) => void = () => undefined
    const { driver, state } = stubDriver([
      async () => await new Promise<ProviderUsage>((resolve) => (release = resolve)),
    ])
    let clock = 0
    const service = new ProviderUsageService({
      drivers: { claude: driver },
      broadcast: () => undefined,
      now: () => clock,
      debounceMs: 0,
    })

    service.noteTurnEnded('claude')
    await settle()
    clock = 60_000
    service.noteTurnEnded('claude')
    await settle()
    expect(state.calls).toBe(1)

    release(ok('claude', 5, 60_000))
    await settle()
    expect(service.message().perProvider[0]?.status).toBe('ok')
  })
})

describe('a provider whose read starts its whole program', () => {
  const minute = 60_000
  const hour = 60 * minute

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Antigravity's reading as taken now: one limit, with its reset this far ahead. */
  const reading = (usedPercent: number, resetsIn?: number): ProviderUsage => ({
    provider: 'antigravity',
    status: 'ok',
    fetchedAt: Date.now(),
    windows: [{ label: '5 hours', usedPercent, ...(resetsIn === undefined ? {} : { resetsAt: Date.now() + resetsIn }) }],
  })
  const house = (read: () => ProviderUsage | null) => {
    const state = { calls: 0 }
    const service = new ProviderUsageService({
      drivers: { antigravity: { readProviderUsage: async () => { state.calls += 1; return read() } } },
      broadcast: () => undefined,
    })
    return { service, state }
  }
  const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

  it('is read when a usage view opens on an old reading, and not at every opening', async () => {
    const { service, state } = house(() => reading(10))
    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(1)

    // Read ten minutes ago: a view that opens starts nothing.
    await pass(10 * minute)
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(1)

    // Older than one refresh: the view gets a fresh reading.
    await pass(6 * minute)
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(2)

    // Opening it again and again is not a run each time.
    service.refreshNow(true)
    await pass(minute)
    service.refreshNow(true)
    await pass(5 * minute)
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(2)

    // The button is the user asking, which still reads.
    service.refreshNow()
    await pass()
    expect(state.calls).toBe(3)
  })

  it('is not started by a view while there is no account here', async () => {
    const { service, state } = house(() => null)
    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(1)
    await pass(hour)
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(1)
  })

  it('is read once after a limit it showed has reset', async () => {
    const { service, state } = house(() => reading(97, 5 * hour))
    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(1)

    await pass(5 * hour - minute)
    expect(state.calls).toBe(1)
    // A little after the reset, so the provider's own clock has turned too.
    await pass(3 * minute)
    expect(state.calls).toBe(2)

    // The new reading names the next reset, and that is the next read.
    await pass(4 * hour)
    expect(state.calls).toBe(2)
    await pass(hour + 2 * minute)
    expect(state.calls).toBe(3)
  })

  it('does not come straight back when the read after a reset fails', async () => {
    let fails = false
    const { service, state } = house(() => (fails ? down('antigravity', Date.now()) : reading(97, 5 * hour)))
    service.setClientCount(1)
    await pass()
    fails = true

    await pass(5 * hour + 2 * minute)
    expect(state.calls).toBe(2)
    // One failure keeps the reading from before the reset, and nothing asks again by itself.
    expect(service.message().perProvider[0]).toMatchObject({ status: 'ok', windows: [{ usedPercent: 97 }] })
    await pass(10 * minute)
    expect(state.calls).toBe(2)

    // A view that opens soon after the failed read does not start it either.
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(2)

    // Later it does, once, and a second failure is again left alone.
    await pass(10 * minute)
    service.refreshNow(true)
    await pass()
    expect(state.calls).toBe(3)
    await pass(24 * hour)
    expect(state.calls).toBe(3)
  })

  it('reads nothing for a reset while nobody is connected, and once when somebody is back', async () => {
    const { service, state } = house(() => reading(97, 5 * hour))
    service.setClientCount(1)
    await pass()
    service.setClientCount(0)

    await pass(8 * hour)
    expect(state.calls).toBe(1)

    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(2)
    // A window that closes and opens again finds that reset already read.
    service.setClientCount(0)
    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(2)
  })

  it('finds a reset that passed while the Mac slept, at the next refresh', async () => {
    const { service, state } = house(() => reading(97, 5 * hour))
    service.start()
    service.setClientCount(1)
    await pass()
    expect(state.calls).toBe(1)

    // Asleep: the clock jumps and no timer has counted the hours.
    vi.setSystemTime(Date.now() + 9 * hour)
    await pass(minute)
    expect(state.calls).toBe(1)
    await pass(15 * minute)
    expect(state.calls).toBe(2)
    // Awake, every refresh looks again and finds nothing new to read.
    await pass(2 * hour)
    expect(state.calls).toBe(2)
    service.stop()
  })

  it('gives a turn that ends inside the debounce its reading when the window closes', async () => {
    const { service, state } = house(() => reading(10))
    service.noteSpending('antigravity')
    await pass()
    expect(state.calls).toBe(1)

    await pass(20_000)
    service.noteTurnEnded('antigravity')
    service.noteTurnEnded('antigravity')
    await pass()
    expect(state.calls).toBe(1)

    await pass(40_000)
    expect(state.calls).toBe(2)
    await pass(10 * minute)
    expect(state.calls).toBe(2)
  })
})

describe('headroomNote', () => {
  it('gives no number for a limit that has reset since it was read', () => {
    const hour = 60 * 60_000
    const usage: ProviderUsage = {
      provider: 'antigravity',
      status: 'ok',
      fetchedAt: 0,
      windows: [{ label: 'Weekly', usedPercent: 97, resetsAt: hour }, { label: '5 hours', usedPercent: 20, resetsAt: 30 * hour }],
    }
    const note = headroomNote([usage], 2 * hour)
    expect(note).toContain('Weekly reset since it was last read')
    expect(note).not.toContain('3% left')
    expect(note).toContain('5 hours 80% left')
  })
})


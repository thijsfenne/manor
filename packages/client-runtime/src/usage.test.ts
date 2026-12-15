import type { ProviderConnection, ProviderUsage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { byCardOrder, clockOf, displayPercent, elapsedShare, formatDuration, headerRings, heatOf, paceMarkPercent, paceOf, providerPeak, readNote, remainingPercent, resetLabel, resetSinceRead, resetsIn, subscriptionGraph } from './usage'

const claude: ProviderUsage = {
  provider: 'claude',
  status: 'ok',
  plan: 'max',
  fetchedAt: 1_000,
  windows: [
    { label: '5-hour limit', usedPercent: 63, severity: 'normal', binding: false },
    { label: 'Weekly', usedPercent: 74, severity: 'normal', binding: true },
    { label: 'Weekly Fable', usedPercent: 45, severity: 'normal', binding: false },
  ],
}

const codex: ProviderUsage = {
  provider: 'codex',
  status: 'ok',
  plan: 'plus',
  fetchedAt: 1_000,
  windows: [{ label: 'Weekly', usedPercent: 4, minutes: 10080 }],
}

describe('providerPeak', () => {
  it('takes the fullest window, full ones included, since that one stops work', () => {
    expect(providerPeak(claude, 1_000)?.usedPercent).toBe(74)
    expect(providerPeak({ ...claude, windows: [...claude.windows, { label: '5-hour limit', usedPercent: 100 }] }, 1_000)?.usedPercent).toBe(100)
  })

  it('is undefined for a provider that did not answer or reported nothing', () => {
    expect(providerPeak({ provider: 'grok', status: 'unavailable', fetchedAt: 1, windows: [] }, 1)).toBeUndefined()
    expect(providerPeak({ ...codex, windows: [] }, 1_000)).toBeUndefined()
  })

  it('leaves out a window that has reset since the reading, and has no peak once all have', () => {
    const read: ProviderUsage = {
      provider: 'antigravity', status: 'ok', fetchedAt: 1_000,
      windows: [{ label: 'Weekly', usedPercent: 97, resetsAt: 5_000 }, { label: '5 hours', usedPercent: 20, resetsAt: 9_000 }],
    }
    expect(providerPeak(read, 4_000)?.usedPercent).toBe(97)
    expect(providerPeak(read, 5_000)?.usedPercent).toBe(20)
    expect(providerPeak(read, 9_000)).toBeUndefined()
  })
})

describe('resetSinceRead', () => {
  it('is true only for a reset that lies between the reading and now', () => {
    const limit = { label: 'Weekly', usedPercent: 97, resetsAt: 5_000 }
    expect(resetSinceRead(limit, 1_000, 4_999)).toBe(false)
    expect(resetSinceRead(limit, 1_000, 5_000)).toBe(true)
    // A reading that itself names a reset in the past is the provider's word about now.
    expect(resetSinceRead(limit, 6_000, 7_000)).toBe(false)
    expect(resetSinceRead({ label: 'Weekly', usedPercent: 97 }, 1_000, 9_000)).toBe(false)
  })
})

describe('readNote', () => {
  const local = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime()
  const read = (fetchedAt: number, resetsAt?: number): ProviderUsage => ({
    provider: 'antigravity', status: 'ok', fetchedAt,
    windows: [{ label: 'Weekly', usedPercent: 97, ...(resetsAt === undefined ? {} : { resetsAt }) }],
  })

  it('says nothing about a recent reading, or about a provider that did not answer', () => {
    expect(readNote(read(local(15, 9, 30)), local(15, 9, 51))).toBeUndefined()
    expect(readNote({ provider: 'antigravity', status: 'unavailable', fetchedAt: local(14, 11, 50), windows: [] }, local(15, 9, 51))).toBeUndefined()
  })

  it('gives the time of an old reading, and the day when that was not today', () => {
    expect(readNote(read(local(15, 8, 5)), local(15, 9, 51))).toBe('Read at 08:05')
    expect(readNote(read(local(14, 11, 50)), local(15, 9, 51))).toBe('Read 14 Dec at 11:50')
  })

  it('also speaks up for a recent reading once one of its limits has reset', () => {
    expect(readNote(read(local(15, 9, 40), local(15, 9, 45)), local(15, 9, 51))).toBe('Read at 09:40')
  })
})

describe('displayPercent', () => {
  it('shows real sub-one usage without scaling the provider number', () => {
    expect(displayPercent(0)).toBe(0)
    expect(displayPercent(0.4285714285714286)).toBe(1)
    expect(displayPercent(1.678)).toBe(2)
  })
})

describe('heatOf', () => {
  it('takes the provider at its word over any threshold of ours', () => {
    // 96% would be critical on the fallback ladder. Claude says it is fine, and
    // Claude is the one that knows what this account is allowed to do.
    expect(heatOf({ label: 'x', usedPercent: 96, severity: 'normal' })).toBe('normal')
    expect(heatOf({ label: 'x', usedPercent: 3, severity: 'critical' })).toBe('critical')
  })

  it('falls back to a threshold where a provider reports no severity', () => {
    expect(heatOf({ label: 'x', usedPercent: 79 })).toBe('normal')
    expect(heatOf({ label: 'x', usedPercent: 80 })).toBe('warn')
    expect(heatOf({ label: 'x', usedPercent: 95 })).toBe('critical')
  })
})

describe('resetLabel', () => {
  const now = Date.parse('2026-08-13T12:00:00Z')

  it('counts down while that is the useful thing to say', () => {
    expect(resetLabel(now + 42 * 60_000, now)).toBe('resets in 42m')
    expect(resetLabel(now + 85 * 60_000, now)).toBe('resets in 1h 25m')
    expect(resetLabel(now + 120 * 60_000, now)).toBe('resets in 2h')
  })

  it('names the day once a countdown stops being arithmetic anyone wants to do', () => {
    const label = resetLabel(now + 58 * 60 * 60_000, now)
    expect(label.startsWith('resets ')).toBe(true)
    expect(label).not.toContain('resets in')
  })

  it('prints clock times on a 24 hour clock, in the same form as the rest of the app', () => {
    const local = (hour: number, minute: number) => new Date(2026, 7, 13, hour, minute).getTime()
    expect(clockOf(local(2, 37))).toBe('02:37')
    expect(clockOf(local(14, 5))).toBe('14:05')
    expect(resetLabel(local(23, 40), local(9, 0))).toBe('resets 23:40')
    expect(resetLabel(local(14, 5) + 24 * 60 * 60_000, local(9, 0))).toMatch(/^resets \w{3} 14:05$/)
  })

  it('says nothing at all when the provider gave no reset moment', () => {
    expect(resetLabel(undefined, now)).toBe('')
  })

  it('does not count backwards past the reset', () => {
    expect(resetLabel(now - 60_000, now)).toBe('resetting')
  })
})

describe('byCardOrder', () => {
  it('puts the multi-window providers first regardless of probe order', () => {
    const grok: ProviderUsage = { provider: 'grok', status: 'ok', fetchedAt: 1_000, windows: [] }
    const antigravity: ProviderUsage = { provider: 'antigravity', status: 'ok', fetchedAt: 1_000, windows: [] }
    const sorted = [antigravity, codex, grok, claude].sort(byCardOrder).map((usage) => usage.provider)
    expect(sorted).toEqual(['claude', 'grok', 'codex', 'antigravity'])
  })
})

describe('subscriptionGraph', () => {
  const minute = 60_000
  const sampleUsage = (): ProviderUsage => ({
    provider: 'codex', status: 'ok', fetchedAt: 60 * minute,
    windows: [{ label: '5-hour limit', minutes: 300, resetsAt: 300 * minute, usedPercent: 30,
      history: [{ at: 30 * minute, usedPercent: 10 }, { at: 45 * minute, usedPercent: 20 }, { at: 60 * minute, usedPercent: 30 }],
    }],
  })
  const graph = (usage = sampleUsage(), now = usage.fetchedAt) => subscriptionGraph(usage, usage.windows[0]!, now)

  it('uses observed growth, keeps the 100% limit and exposes uncapped estimated overflow', () => {
    const result = graph()
    expect(result.startsAt).toBe(0)
    expect(result.limitPercent).toBe(100)
    expect(result.points[0]).toEqual({ at: 30 * minute, usedPercent: 10 })
    expect(result.projection).toEqual({
      method: 'observed-rate', from: { at: 60 * minute, usedPercent: 30 },
      to: { at: 300 * minute, usedPercent: 190 }, reachesLimitAt: 165 * minute,
    })
  })

  it('refuses missing or sparse history, expired readings, unknown periods and decreasing usage', () => {
    const cases = [
      ['history-unavailable', (usage: ProviderUsage) => { delete usage.windows[0]!.history }],
      ['insufficient-history', (usage: ProviderUsage) => { usage.windows[0]!.history!.splice(0, 2) }],
      ['unknown-period', (usage: ProviderUsage) => { delete usage.windows[0]!.resetsAt }],
      ['unknown-period', (usage: ProviderUsage) => { delete usage.windows[0]!.minutes }],
      ['unavailable', (usage: ProviderUsage) => { usage.status = 'unavailable' }],
      ['usage-decreased', (usage: ProviderUsage) => { usage.windows[0]!.history![1]!.usedPercent = 35 }],
    ] as const
    for (const [reason, change] of cases) {
      const usage = sampleUsage()
      change(usage)
      expect(graph(usage).projectionUnavailableReason).toBe(reason)
      expect(graph(usage).projection).toBeNull()
    }
    expect(graph(sampleUsage(), 90 * minute).projectionUnavailableReason).toBe('stale')
    expect(graph(sampleUsage(), 300 * minute).projectionUnavailableReason).toBe('reset-pending')
  })

  it('keeps offline gaps visible while using the observed cumulative change for pacing', () => {
    const usage = sampleUsage()
    usage.windows[0]!.history![0]!.at = 0
    const result = graph(usage)
    expect(result.segments.map((segment) => segment.length)).toEqual([1, 2])
    expect(result.projection?.to.usedPercent).toBe(110)
  })

  it('uses exact provider period boundaries and excludes points outside them', () => {
    const usage = sampleUsage()
    usage.windows[0]!.startsAt = 10 * minute + 123
    usage.windows[0]!.history!.unshift({ at: 0, usedPercent: 0 })
    usage.windows[0]!.history!.push({ at: 300 * minute, usedPercent: 1 })
    const result = graph(usage)
    expect(result.startsAt).toBe(10 * minute + 123)
    expect(result.points).toHaveLength(3)
    expect(result.points[0]?.at).toBe(30 * minute)
  })

  it('does not infer weekly pacing from a short burst and supports a measured flat rate', () => {
    const weekly = sampleUsage()
    weekly.windows[0]!.minutes = 10080
    weekly.windows[0]!.resetsAt = 10080 * minute
    expect(graph(weekly).projectionUnavailableReason).toBe('insufficient-history')
    const flat = sampleUsage()
    flat.windows[0]!.history!.forEach((point) => { point.usedPercent = 30 })
    expect(graph(flat).projection?.to.usedPercent).toBe(30)
    expect(graph(flat).projection?.reachesLimitAt).toBeNull()
  })
})

describe('limit pace', () => {
  const hour = 3_600_000
  // A 5-hour window that opened two hours ago: 40% of it has elapsed.
  const at = (usedPercent: number) => ({ label: '5-hour limit', usedPercent, resetsAt: 3 * hour, minutes: 300 })

  it('measures elapsed time from the start, or from reset minus length', () => {
    expect(elapsedShare(at(0), 0)).toBeCloseTo(0.4)
    expect(elapsedShare({ ...at(0), startsAt: -hour, minutes: undefined }, 0)).toBeCloseTo(0.25)
    expect(elapsedShare({ label: 'x', usedPercent: 0, minutes: 300 }, 0)).toBeNull()
  })

  it('reads ahead, on and under pace with five points of slack', () => {
    expect(paceOf(at(46), 0)).toBe('ahead')
    expect(paceOf(at(44), 0)).toBe('on')
    expect(paceOf(at(30), 0)).toBe('under')
  })

  it('shows what is left and when it resets', () => {
    expect(remainingPercent(at(62.4))).toBe(38)
    expect(remainingPercent(at(130))).toBe(0)
    expect(resetsIn(at(0), 0)).toBe('resets in 3h 0m')
    expect(resetsIn(at(0), 4 * hour)).toBe('resets now')
    expect(formatDuration(3 * 24 * hour + 4 * hour + 59_000)).toBe('3d 4h')
    expect(formatDuration(12 * 60_000)).toBe('12m')
  })
})

describe('headerRings', () => {
  const grok: ProviderUsage = { provider: 'grok', status: 'ok', fetchedAt: 1_000, windows: [{ label: 'Weekly', usedPercent: 8 }] }
  const antigravity: ProviderUsage = { provider: 'antigravity', status: 'ok', fetchedAt: 1_000, windows: [{ label: 'Weekly', usedPercent: 9 }] }
  const row = (provider: ProviderConnection['provider'], state: ProviderConnection['state']): ProviderConnection =>
    ({ provider, state, installed: true, version: null, signedIn: state === 'ready', canSignIn: true, canInstall: false })

  it('names Claude, then Codex, and folds every other provider into the count', () => {
    const { rings, more } = headerRings([grok, codex, antigravity, claude], [], 1_000)
    expect(rings.map((ring) => ring.provider)).toEqual(['claude', 'codex'])
    expect(rings[0]?.left).toBe(26)
    expect(more).toBe(2)
  })

  it('leaves out a signed-out provider and one without a window', () => {
    const { rings, more } = headerRings(
      [claude, codex, grok, { ...antigravity, status: 'unavailable', windows: [] }],
      [row('codex', 'sign_in'), row('claude', 'ready')],
      1_000,
    )
    expect(rings.map((ring) => ring.provider)).toEqual(['claude'])
    expect(more).toBe(1)
  })

  it('does not count a provider whose plan ended, though a limit at 100% still counts', () => {
    const spent: ProviderUsage = { ...grok, windows: [{ label: 'Weekly', usedPercent: 100 }] }
    expect(headerRings([claude, spent], [{ ...row('grok', 'restricted'), signedIn: true, planEnded: true }], 1_000).more).toBe(0)
    expect(headerRings([claude, spent], [row('grok', 'ready')], 1_000).more).toBe(1)
    expect(headerRings([claude, spent], [row('grok', 'limit')], 1_000).more).toBe(1)
  })

  it('gives the ring to another provider when neither Claude nor Codex reports', () => {
    expect(headerRings([antigravity, grok], [], 1_000)).toEqual({ rings: [{ provider: 'grok', left: 92, heat: 'normal' }], more: 1 })
    expect(headerRings([], [], 1_000)).toEqual({ rings: [], more: 0 })
  })
})

describe('paceMarkPercent', () => {
  it('puts the mark at the share of the window still to run', () => {
    const hour = 60 * 60_000
    expect(paceMarkPercent({ label: 'x', usedPercent: 10, resetsAt: 3 * hour, minutes: 300 }, 0)).toBe(60)
    expect(paceMarkPercent({ label: 'x', usedPercent: 10, minutes: 300 }, 0)).toBeNull()
  })
})

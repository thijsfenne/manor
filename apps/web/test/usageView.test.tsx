import type { ProviderConnection, ProviderUsage, UsageDay, UsageReport } from '@manor/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { READ_NOTE_HOLD_MS } from '@manor/client-runtime/usage'
import { UsageLimits } from '../src/components/usage/UsageLimits'
import { UsageView } from '../src/components/usage/UsageView'
import { usagePreferencesStore, type UsageTab } from '../src/components/usage/usagePreferences'

const minute = 60_000

const row = (patch: Partial<UsageDay>): UsageDay => ({
  day: '2026-10-07',
  provider: 'claude',
  model: 'claude-opus-5-5',
  responses: 1,
  inputTokens: 0,
  outputTokens: 0,
  observedInputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  uncachedInputTokens: 0,
  costUsd: 0,
  providerReportedResponses: 0,
  modelPricedResponses: 0,
  unpricedResponses: 0,
  unpricedTokens: 0,
  cacheSavingsUsd: 0,
  ...patch,
})

const report: UsageReport = {
  windowDays: 7,
  timeZone: 'Europe/Amsterdam',
  since: '2026-10-02',
  until: '2026-10-08',
  sessions: 3,
  prices: 'current',
  rows: [
    row({
      responses: 4,
      inputTokens: 900_000,
      outputTokens: 100_000,
      observedInputTokens: 900_000,
      cachedInputTokens: 800_000,
      cacheWriteTokens: 50_000,
      uncachedInputTokens: 50_000,
      costUsd: 85,
      providerReportedResponses: 4,
      cacheSavingsUsd: 12,
    }),
    row({ provider: 'codex', model: 'gpt-5.6-sol', inputTokens: 200_000, outputTokens: 10_000, costUsd: 15, modelPricedResponses: 1 }),
    row({ provider: 'codex', model: 'gpt-mystery', inputTokens: 5_000, outputTokens: 1_000, unpricedResponses: 1, unpricedTokens: 6_000 }),
  ],
}

const limits: ProviderUsage = {
  provider: 'claude',
  status: 'ok',
  plan: 'max',
  fetchedAt: 100 * minute,
  windows: [{ label: 'Session', usedPercent: 70, startsAt: 0, resetsAt: 200 * minute, minutes: 200 }],
}

const render = ({
  tab = 'limits',
  value = null,
  providerUsage = [],
  connections = [],
  status = 'live',
}: {
  tab?: UsageTab
  value?: UsageReport | null
  providerUsage?: readonly ProviderUsage[]
  connections?: readonly ProviderConnection[]
  status?: 'connecting' | 'live' | 'offline'
}) => {
  usagePreferencesStore.set({ tab, windowDays: 7 })
  return renderToStaticMarkup(
    <UsageView
      title="Usage"
      report={value}
      providerUsage={providerUsage}
      connections={connections}
      status={status}
      onLoadReport={() => true}
      onRefreshLimits={() => true}
      now={() => 100 * minute}
    />,
  )
}

describe('UsageView limits', () => {
  it('shows what is left, when it resets and the pace against the clock', () => {
    const html = render({ providerUsage: [limits] })
    expect(html).toContain('30%')
    expect(html).toContain('resets in 1h 40m')
    // 70% spent with half the window gone is ahead of pace.
    expect(html).toContain('aria-label="Using quota faster than time passes. This window may run out before it resets."')
    expect(html).toContain('Session: 30% left, 50% of the window left, resets in 1h 40m')
  })

  it('leaves out a provider that is signed out or whose plan ended, whatever it last reported', () => {
    const grok: ProviderUsage = { ...limits, provider: 'grok' }
    const row = (state: ProviderConnection['state']): ProviderConnection =>
      ({ provider: 'grok', installed: true, version: '1', signedIn: state !== 'sign_in', state, canSignIn: true, canInstall: false })
    for (const state of ['sign_in', 'restricted', 'install'] as const) {
      const html = render({ providerUsage: [limits, grok], connections: [row(state)] })
      expect(html).toContain('Claude')
      expect(html).not.toContain('Grok')
    }
    for (const state of ['ready', 'limit', 'attention'] as const) {
      expect(render({ providerUsage: [limits, grok], connections: [row(state)] })).toContain('Grok')
    }
  })

  it('says a provider is unavailable rather than drawing an empty bar', () => {
    const html = render({ providerUsage: [{ ...limits, status: 'unavailable', windows: [] }] })
    expect(html).toContain('Subscription usage unavailable.')
  })

  it('says so when no provider reports limits', () => {
    // The first reading may still be on its way, so nothing is called empty before it had its moment.
    expect(render({})).toContain('Reading limits…')
    const html = renderToStaticMarkup(<UsageLimits providerUsage={[]} now={100 * minute} settled />)
    expect(html).toContain('No limits yet')
    expect(html).toContain('Open Providers')
  })
})

describe('UsageView cost', () => {
  it('leads with the raw token cost and says it is not a bill', () => {
    const html = render({ tab: 'cost', value: report })
    expect(html).toContain('API-rate equivalent')
    expect(html).toContain('$100.00')
    expect(html).toContain('Not what you were billed.')
    expect(html).toContain('85.0% of cost, 1M tokens')
    expect(html).toContain('Oct 2 to Oct 8')
  })

  it('keeps the past turns of a provider that signed out', () => {
    const signedOut: ProviderConnection = { provider: 'codex', installed: true, version: '1', signedIn: false, state: 'sign_in', canSignIn: true, canInstall: false }
    expect(render({ tab: 'cost', value: report, connections: [signedOut] })).toBe(render({ tab: 'cost', value: report }))
  })

  it('drops the cost share when one provider holds it all', () => {
    const html = render({ tab: 'cost', value: { ...report, rows: [report.rows[0]!] } })
    expect(html).not.toContain('of cost,')
    expect(html).toMatch(/[\d.]+[KM]? tokens</)
    // A wholly unpriced provider beside it leaves the priced one holding all the cost too.
    const mixed = render({ tab: 'cost', value: { ...report, rows: [report.rows[0]!, report.rows[2]!] } })
    expect(mixed).not.toContain('of cost,')
    expect(mixed).toContain('none priced')
  })

  it('shows the five totals with their context', () => {
    const html = render({ tab: 'cost', value: report })
    for (const text of ['Processed tokens', 'daily average', '88.9% of observed input', '50K cache writes', 'includes reasoning', '3 sessions']) {
      expect(html).toContain(text)
    }
  })

  it('marks a model nobody could price as unpriced, never as $0', () => {
    const html = render({ tab: 'cost', value: report })
    expect(html).toMatch(/gpt-mystery<\/span>.*?<td[^>]*><span class="text-dim">Unpriced<\/span>/)
    expect(html).not.toContain('$0.00')
    expect(html).toContain('Cost quality')
    expect(html).toContain('Cache savings')
  })

  it('says Unpriced in the headline when no response could be priced, and keeps $0.00 for a real zero', () => {
    const unpriced = render({ tab: 'cost', value: { ...report, rows: [report.rows[2]!] } })
    expect(unpriced).toMatch(/API-rate equivalent<\/h2><p[^>]*><span class="text-dim">Unpriced<\/span><\/p>/)
    expect(unpriced).not.toContain('$0.00')
    expect(render({ tab: 'cost', value: { ...report, rows: [row({ outputTokens: 10, providerReportedResponses: 1 })] } })).toMatch(/API-rate equivalent<\/h2><p[^>]*>\$0\.00<\/p>/)
  })

  it('shows a window without a turn as one empty state, not as tables of nothing', () => {
    const html = render({ tab: 'cost', value: { ...report, rows: [] } })
    expect(html.match(/No activity in this window/g)).toHaveLength(1)
    expect(html).not.toContain('Cost quality')
  })

  it('drops the old processed-volume sections', () => {
    const html = render({ tab: 'cost', value: report })
    for (const gone of ['Why it climbs', 'Heaviest turns', 'Per persona', 'Per chat']) expect(html).not.toContain(gone)
  })

  it('says it is reading before the first report lands, and does not claim to when offline', () => {
    expect(render({ tab: 'cost' })).toContain('Reading usage…')
    const offline = render({ tab: 'cost', status: 'offline' })
    expect(offline).toContain('Not connected')
    expect(offline).not.toContain('Reading usage…')
  })
})

describe('UsageView refresh', () => {
  const mount = (tab: UsageTab, status: 'live' | 'offline') => {
    usagePreferencesStore.set({ tab, windowDays: 7 })
    const onRefreshLimits = vi.fn((_opened?: boolean) => true)
    let tree: ReactTestRenderer | undefined
    act(() => {
      tree = create(
        <UsageView title="Usage" report={null} providerUsage={[]} connections={[]} status={status}
          onLoadReport={() => true} onRefreshLimits={onRefreshLimits} now={() => 100 * minute} />,
      )
    })
    act(() => tree?.unmount())
    return onRefreshLimits
  }

  it('asks for fresh limits when Limits opens, and only then', () => {
    // As a view that opened, not as the user pressing refresh: that is what keeps a
    // provider whose read starts its whole program from running at every visit.
    expect(mount('limits', 'live').mock.calls).toEqual([[true]])
    expect(mount('cost', 'live')).not.toHaveBeenCalled()
    expect(mount('limits', 'offline')).not.toHaveBeenCalled()
  })

  it('says how old a reading is below its limits, once a fresh one had its moment', () => {
    vi.useFakeTimers()
    try {
      usagePreferencesStore.set({ tab: 'limits', windowDays: 7 })
      let tree: ReactTestRenderer | undefined
      act(() => {
        tree = create(
          <UsageView title="Usage" report={null} providerUsage={[limits]} connections={[]} status="offline"
            onLoadReport={() => true} onRefreshLimits={() => true} now={() => limits.fetchedAt + 26 * 60 * minute} />,
        )
      })
      const shown = () => JSON.stringify(tree?.toJSON())
      expect(shown()).not.toMatch(/Read [^"]* at \d\d:\d\d/)
      act(() => {
        vi.advanceTimersByTime(READ_NOTE_HOLD_MS)
      })
      // Below the limits, never in the heading beside the plan.
      expect(shown()).toMatch(/reset since last read.*"Read [^"]* at \d\d:\d\d"/)
      act(() => tree?.unmount())
    } finally {
      vi.useRealTimers()
    }
  })
})

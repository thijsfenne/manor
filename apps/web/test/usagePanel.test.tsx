import type { ProviderConnection, ProviderUsage } from '@manor/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UsageDialogContent, UsagePanel } from '../src/components/UsagePanel'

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

const row = (provider: ProviderConnection['provider'], state: ProviderConnection['state']): ProviderConnection => ({
  provider,
  installed: state !== 'install',
  version: state === 'install' ? null : '1.0.0',
  signedIn: state === 'ready' ? true : state === 'sign_in' ? false : null,
  state,
  canSignIn: true,
  canInstall: false,
})
const grok: ProviderUsage = { provider: 'grok', status: 'ok', fetchedAt: 1_000, windows: [{ label: 'Weekly', usedPercent: 12 }] }

// The pure reading behind this panel (providerPeak, displayPercent, heatOf,
// resetLabel, card order) is shared with the mobile app and tested in
// `packages/client-runtime/src/usage.test.ts`.

describe('the usage rings', () => {
  const closed = (perProvider: ProviderUsage[]) =>
    renderToStaticMarkup(<UsagePanel perProvider={perProvider} connections={[]} now={() => 1_000} onOpenDetails={() => {}} onOpened={() => {}} />)

  it('draws one ring per provider, in card order, filled to what is left of its fullest window', () => {
    const html = closed([codex, claude])

    expect(html).toContain('aria-label="Usage, Claude 26% left, Codex 96% left"')
    expect(html.indexOf('data-usage-ring="claude"')).toBeLessThan(html.indexOf('data-usage-ring="codex"'))
    // The cards live in a dialog; nothing inside it is rendered until it is opened.
    expect(html).not.toContain('Weekly Fable')
  })

  it('leaves out a provider that is not available', () => {
    const html = closed([claude, { provider: 'grok', status: 'unavailable', fetchedAt: 1_000, windows: [] }])

    expect(html).toContain('data-usage-ring="claude"')
    expect(html).not.toContain('data-usage-ring="grok"')
    expect(html).not.toContain('Grok')
  })

  it('heats a ring from the provider\'s own alarm level', () => {
    const spent: ProviderUsage = {
      ...claude,
      windows: [{ label: 'Weekly', usedPercent: 100, severity: 'critical', binding: true }],
    }
    const html = closed([spent, codex])

    expect(html).toContain('Claude 0% left')
    expect(html).not.toContain('stroke-danger')
    expect(html).toContain('stroke-muted')
  })

  it('drops the ring of a provider that signed out or lost its plan, though its last reading is still there, and draws it again after', () => {
    const rail = (state: ProviderConnection['state']) =>
      renderToStaticMarkup(<UsagePanel perProvider={[claude, grok]} connections={[row('claude', 'ready'), row('grok', state)]} now={() => 1_000} onOpenDetails={() => {}} onOpened={() => {}} />)
    for (const state of ['sign_in', 'install', 'restricted'] as const) {
      expect(rail(state)).toContain('aria-label="Usage, Claude 26% left"')
      expect(rail(state)).not.toContain('data-usage-ring="grok"')
    }
    for (const state of ['ready', 'limit', 'attention'] as const) expect(rail(state)).toContain('data-usage-ring="grok"')
    expect(rail('ready')).toContain('Grok Build 88% left')
  })

  it('holds the place with the gauge mark before the first reading lands', () => {
    for (const html of [closed([]), closed([{ provider: 'codex', status: 'unavailable', fetchedAt: 1_000, windows: [] }])]) {
      expect(html).toContain('aria-label="Usage"')
      expect(html).not.toContain('data-usage-ring')
      expect(html).not.toContain('%')
    }
  })
})

describe('the usage dialog', () => {
  const noop = () => {}

  it('renders every provider as a card with its plan and its windows', () => {
    const html = renderToStaticMarkup(<UsageDialogContent connections={[]} perProvider={[claude, codex]} now={1_000} settled onOpenDetails={noop} />)

    expect(html).toContain('>Claude<')
    expect(html).toContain('max')
    expect(html).toContain('Weekly Fable')
    expect(html).toContain('>Codex<')
    expect(html).toContain('plus')
    // The bar and its number are what is left, so a nearly fresh plan reads as a full bar.
    expect(html).toContain('96% left')
    expect(html).toContain('width:96%')
  })

  it('says unavailable rather than drawing an empty meter', () => {
    const down: ProviderUsage = { provider: 'grok', status: 'unavailable', fetchedAt: 1_000, windows: [] }
    const html = renderToStaticMarkup(<UsageDialogContent connections={[]} perProvider={[down]} now={1_000} settled onOpenDetails={noop} />)

    expect(html).toContain('Unavailable')
    expect(html).not.toContain('%')
  })

  it('says so when no provider is reporting at all', () => {
    const html = renderToStaticMarkup(<UsageDialogContent connections={[]} perProvider={[]} now={1_000} settled onOpenDetails={noop} />)

    expect(html).toContain('No connected provider is reporting usage.')
  })

  it('keeps the way into the history below the cards', () => {
    const html = renderToStaticMarkup(<UsageDialogContent connections={[]} perProvider={[claude]} now={1_000} settled onOpenDetails={noop} />)

    expect(html).toContain('Usage details')
  })

  it('keeps the house card order regardless of probe order', () => {
    const grok: ProviderUsage = { provider: 'grok', status: 'ok', fetchedAt: 1_000, windows: [{ label: 'Weekly', usedPercent: 12 }] }
    const antigravity: ProviderUsage = { provider: 'antigravity', status: 'ok', fetchedAt: 1_000, windows: [{ label: 'Weekly', usedPercent: 1 }] }
    const html = renderToStaticMarkup(
      <UsageDialogContent connections={[]} perProvider={[antigravity, codex, grok, claude]} now={1_000} settled onOpenDetails={noop} />,
    )

    const at = (name: string) => html.indexOf(`>${name}<`)
    expect(at('Claude')).toBeGreaterThanOrEqual(0)
    expect(at('Claude')).toBeLessThan(at('Grok Build'))
    expect(at('Grok Build')).toBeLessThan(at('Codex'))
    expect(at('Codex')).toBeLessThan(at('Antigravity'))
  })

  it('leaves out a provider that is not signed in or not installed', () => {
    const html = renderToStaticMarkup(
      <UsageDialogContent
        perProvider={[claude, codex, grok]}
        connections={[row('claude', 'ready'), row('codex', 'sign_in'), row('grok', 'install')]}
        now={1_000}
        settled
        onOpenDetails={noop}
      />,
    )

    expect(html).toContain('>Claude<')
    expect(html).not.toContain('>Codex<')
    expect(html).not.toContain('>Grok Build<')
  })

  it('keeps a provider whose sign-in is unknown or not yet checked', () => {
    const html = renderToStaticMarkup(
      <UsageDialogContent perProvider={[claude, codex]} connections={[row('claude', 'attention')]} now={1_000} settled onOpenDetails={noop} />,
    )

    expect(html).toContain('>Claude<')
    expect(html).toContain('>Codex<')
  })

  it('says so in one line when no provider is connected', () => {
    const html = renderToStaticMarkup(
      <UsageDialogContent
        perProvider={[claude, codex]}
        connections={[row('claude', 'sign_in'), row('codex', 'install')]}
        now={1_000}
        settled
        onOpenDetails={noop}
      />,
    )

    expect(html).toContain('No connected provider is reporting usage.')
    expect(html).not.toContain('% left')
  })
})

describe('a reading that is not from now', () => {
  const local = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute).getTime()
  const antigravity: ProviderUsage = {
    provider: 'antigravity',
    status: 'ok',
    plan: 'Google AI Pro',
    fetchedAt: local(14, 11, 50),
    windows: [
      { label: 'Gemini Models Weekly', usedPercent: 97, resetsAt: local(14, 18, 0) },
      { label: 'Gemini Models 5 hours', usedPercent: 40, resetsAt: local(20, 12, 0) },
    ],
  }
  const card = (usage: ProviderUsage, now: number, settled = true) =>
    renderToStaticMarkup(<UsageDialogContent perProvider={[usage]} connections={[]} now={now} settled={settled} onOpenDetails={() => {}} />)

  it('keeps the plan alone at the top right and says below the limits when it was read, with the day', () => {
    const html = card(antigravity, local(15, 9, 51))

    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'))
    expect(header).toContain('>Google AI Pro<')
    expect(header).not.toContain('11:50')
    expect(html).toContain('>Read 14 Dec at 11:50<')
    expect(html.indexOf('Google AI Pro')).toBeLessThan(html.indexOf('Gemini Models Weekly'))
    expect(html.indexOf('Gemini Models 5 hours')).toBeLessThan(html.indexOf('Read 14 Dec'))
  })

  it('gives no number and no bar for a limit that has reset since, and keeps the others', () => {
    const html = card(antigravity, local(15, 9, 51))

    expect(html).toContain('reset since last read')
    expect(html).not.toContain('3% left')
    expect(html).not.toContain('width:3%')
    expect(html).toContain('60% left')
    // The rail's ring follows: the limit that reset no longer counts as the fullest.
    const rail = renderToStaticMarkup(
      <UsagePanel perProvider={[antigravity]} connections={[]} now={() => local(15, 9, 51)} onOpenDetails={() => {}} onOpened={() => {}} />,
    )
    expect(rail).toContain('aria-label="Usage, Antigravity 60% left"')
  })

  it('does not call a reading old in the first moments after opening, while a fresh one can still land', () => {
    const html = card(antigravity, local(15, 9, 51), false)

    expect(html).not.toContain('Read 14 Dec')
    // What is known to be over is never shown as current, also in those moments.
    expect(html).toContain('reset since last read')
  })

  it('has no note on a reading that is recent', () => {
    expect(card(antigravity, local(14, 12, 0))).not.toContain('Read ')
  })
})

describe('the pace mark on a dialog bar', () => {
  const hour = 3_600_000
  const timed: ProviderUsage = {
    provider: 'claude',
    status: 'ok',
    fetchedAt: 0,
    // A 5-hour window that opened 4 hours ago: 20% of its time is left.
    windows: [{ label: '5-hour limit', usedPercent: 39, minutes: 300, resetsAt: hour }],
  }

  it('sits where even spending would put the fill', () => {
    const html = renderToStaticMarkup(<UsageDialogContent perProvider={[timed]} connections={[]} now={0} settled onOpenDetails={() => {}} />)

    expect(html).toMatch(/data-pace-mark="true"[^>]*style="left:20%"/)
  })

  it('is left off a bar without window timing', () => {
    const html = renderToStaticMarkup(<UsageDialogContent perProvider={[claude]} connections={[]} now={0} settled onOpenDetails={() => {}} />)

    expect(html).not.toContain('data-pace-mark')
  })
})

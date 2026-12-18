import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CATALOG_DRIVERS, DEFAULT_HOUSE_SETTINGS, MODELS, type Effort, type HouseSettings, type ProviderConnection } from '@manor/contracts'
import { Switch } from '../ui/Switch'
import { ModelsPage } from './ModelsPage'

// The shared picker needs a browser; the page is tested through the props it hands it.
const menu = vi.hoisted(() => ({ props: null as null | { model: string; effort: string; defaults?: unknown; onChange: (model: string, effort: Effort) => void } }))
vi.mock('../SideRuntimeMenu', () => ({
  SideRuntimeMenu: (props: NonNullable<typeof menu.props>) => {
    menu.props = props
    return null
  },
}))

const page = (disabledModels: string[], connections: ProviderConnection[] = []) => renderToStaticMarkup(
  <ModelsPage
    settings={{ ...DEFAULT_HOUSE_SETTINGS, disabledModels }}
    connections={connections}
    notice={null}
    onCheck={() => {}}
    onSave={() => true}
    onDismissNotice={() => {}}
  />,
)

describe('Settings, Models', () => {
  it('keeps a provider that is not signed in, muted with the reason', () => {
    const grok: ProviderConnection = { provider: 'grok', installed: true, version: '1', signedIn: false, state: 'sign_in', canSignIn: true, canInstall: false }
    const html = page([], [grok])
    expect(html).toContain('Not signed in')
    expect(html).toContain('Grok 4.7')
  })

  it('will not turn the last model off', () => {
    const all = CATALOG_DRIVERS.flatMap((driver) => MODELS[driver].map((option) => option.value))
    const html = page(all.filter((model) => model !== 'grok-4.7'))
    expect(html).toContain('The last model on stays on.')
    expect(html).toMatch(/aria-label="Grok 4.7"[^>]*disabled/)
  })
})

describe('Settings, Models, session titles', () => {
  let view: ReactTestRenderer
  let saved: HouseSettings[]
  const element = (settings: HouseSettings) => (
    <ModelsPage
      settings={settings}
      connections={[]}
      notice={null}
      onCheck={noop}
      onSave={(next) => {
        saved.push(next)
        return true
      }}
      onDismissNotice={noop}
    />
  )
  const noop = () => undefined
  const show = (settings: HouseSettings) => act(() => { view = create(element(settings)) })
  const echo = (settings: HouseSettings) => act(() => view.update(element(settings)))
  const choice = ({ chatTitleModel, chatTitleEffort }: HouseSettings) => [chatTitleModel, chatTitleEffort]

  beforeEach(() => {
    saved = []
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })
  afterEach(() => {
    act(() => view.unmount())
    vi.unstubAllGlobals()
  })

  it('shows Sonnet 5.5 at medium until one is picked, and saves a pick', () => {
    show(DEFAULT_HOUSE_SETTINGS)
    expect(menu.props).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium', defaults: { model: 'claude-sonnet-5-5', effort: 'medium' } })
    act(() => menu.props!.onChange('gpt-6-luna', 'high'))
    expect(saved.map(choice)).toEqual([['gpt-6-luna', 'high']])
    expect(menu.props).toMatchObject({ model: 'gpt-6-luna', effort: 'high' })
  })

  it('saves null for both when the pick is the default again', () => {
    show({ ...DEFAULT_HOUSE_SETTINGS, chatTitleModel: 'gpt-6-luna', chatTitleEffort: 'high' })
    act(() => menu.props!.onChange('claude-sonnet-5-5', 'medium'))
    expect(saved.map(choice)).toEqual([[null, null]])
  })

  it('keeps a pick and a switch made before either save came back', () => {
    show(DEFAULT_HOUSE_SETTINGS)
    act(() => menu.props!.onChange('gpt-6-luna', 'high'))
    act(() => view.root.findAllByType(Switch).find((node) => node.props.label === 'Grok 4.7')!.props.onChange(false))
    expect(saved[1]).toMatchObject({ chatTitleModel: 'gpt-6-luna', chatTitleEffort: 'high', disabledModels: ['grok-4.7'] })
    echo(saved[0]!)
    echo(saved[1]!)
    expect(menu.props).toMatchObject({ model: 'gpt-6-luna', effort: 'high' })
    expect(view.root.findAllByType(Switch).find((node) => node.props.label === 'Grok 4.7')!.props.checked).toBe(false)
  })

  it('says so when the model on this job is turned off', () => {
    show({ ...DEFAULT_HOUSE_SETTINGS, disabledModels: ['claude-sonnet-5-5'] })
    expect(JSON.stringify(view.toJSON())).toContain('This model is off')
  })
})

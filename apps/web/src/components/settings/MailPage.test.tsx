import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_HOUSE_SETTINGS, MAIL_WATCH_DESCRIPTION_DEFAULT, type BotConfig, type Effort, type HouseSettings } from '@manor/contracts'
import type { RequestEvents } from '../../useRequest'
import { MailPage } from './MailPage'

// The shared picker needs a browser; the page is tested through the props it hands it.
const menu = vi.hoisted(() => ({ props: null as null | { model: string; effort: string; disabled: boolean; defaults?: unknown; onChange: (model: string, effort: Effort) => void } }))
vi.mock('../SideRuntimeMenu', () => ({
  SideRuntimeMenu: (props: NonNullable<typeof menu.props>) => {
    menu.props = props
    return null
  },
}))

vi.mock('../ui/Select', () => ({ Select: () => null }))

const cos = { id: 'chief', name: 'Avery', driver: 'claude', model: 'claude-opus-5-5', effort: 'high', isCos: true } as unknown as BotConfig

let view: ReactTestRenderer
let saved: HouseSettings[]
const show = (settings: HouseSettings, bots: BotConfig[] = [cos]) =>
  act(() => { view = create(
  <MailPage
    settings={settings}
    bots={bots}
    notice={null}
    requestEvents={{ subscribe: () => () => undefined }}
    onSave={(next) => {
      saved.push(next)
      return true
    }}
    onDismissNotice={() => undefined}
    onDirtyChange={() => undefined}
  />,
) })

beforeEach(() => {
  saved = []
  menu.props = null
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  act(() => view.unmount())
  vi.unstubAllGlobals()
})

describe('Settings, Mail', () => {
  it('shows the default bot\'s own model until one is picked, and saves a pick', () => {
    show(DEFAULT_HOUSE_SETTINGS)
    expect(menu.props).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', disabled: false, defaults: { model: 'claude-opus-5-5', effort: 'high' } })
    act(() => menu.props!.onChange('claude-sonnet-5-5', 'low'))
    expect(saved.map(({ mailDraftModel, mailDraftEffort }) => [mailDraftModel, mailDraftEffort])).toEqual([['claude-sonnet-5-5', 'low']])
  })

  it('saves null for both when the pick is the default bot\'s own again', () => {
    show({ ...DEFAULT_HOUSE_SETTINGS, mailDraftModel: 'claude-sonnet-5-5', mailDraftEffort: 'low' })
    expect(menu.props).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' })
    act(() => menu.props!.onChange('claude-opus-5-5', 'high'))
    expect(saved.map(({ mailDraftModel, mailDraftEffort }) => [mailDraftModel, mailDraftEffort])).toEqual([[null, null]])
  })

  it('disables the control without a default bot', () => {
    show(DEFAULT_HOUSE_SETTINGS, [])
    expect(menu.props!.disabled).toBe(true)
  })

  it('opens the mail watch with "What is important" prefilled above the sender lists, and saves an edit', () => {
    show(DEFAULT_HOUSE_SETTINGS)
    const fields = view.root.findAllByType('textarea')
    expect(fields[0]!.props.value).toBe(MAIL_WATCH_DESCRIPTION_DEFAULT)
    expect(fields).toHaveLength(3)
    act(() => fields[0]!.props.onChange({ target: { value: 'Only mail from my daughter\'s school.' } }))
    act(() => fields[2]!.props.onChange({ target: { value: 'deals@shop.example\n\n' } }))
    const save = view.root.findAll((node) => node.type === 'button' && node.props.children === 'Save')[0]!
    act(() => save.props.onClick())
    expect(saved.map(({ mailWatch }) => [mailWatch.on, mailWatch.description, mailWatch.blocked])).toEqual([[false, 'Only mail from my daughter\'s school.', ['deals@shop.example']]])
  })

  it('keeps what a bot changed meanwhile, and what is typed while the save is out', () => {
    let answer: Parameters<RequestEvents['subscribe']>[0] = () => {}
    let requestId = ''
    const events = { subscribe: (listener: typeof answer) => { answer = listener; return () => undefined } }
    const page = (settings: HouseSettings) => (
      <MailPage settings={settings} bots={[cos]} notice={null} requestEvents={events}
        onSave={(next, id) => { saved.push(next); requestId = id!; return true }} onDismissNotice={() => undefined} onDirtyChange={() => undefined} />
    )
    act(() => { view = create(page(DEFAULT_HOUSE_SETTINGS)) })
    const field = (index: number) => view.root.findAllByType('textarea')[index]!
    act(() => field(2).props.onChange({ target: { value: 'deals@shop.example' } }))
    const rewritten = { ...DEFAULT_HOUSE_SETTINGS, mailWatch: { ...DEFAULT_HOUSE_SETTINGS.mailWatch, description: 'Rewritten by the bot.' } }
    act(() => view.update(page(rewritten)))
    expect(field(0).props.value).toBe('Rewritten by the bot.')
    act(() => view.root.findAll((node) => node.type === 'button' && node.props.children === 'Save')[0]!.props.onClick())
    expect(saved[0]!.mailWatch).toMatchObject({ description: 'Rewritten by the bot.', blocked: ['deals@shop.example'] })
    act(() => field(0).props.onChange({ target: { value: 'Typed meanwhile.' } }))
    act(() => { answer({ type: 'ack', requestId }) })
    expect(field(0).props.value).toBe('Typed meanwhile.')
  })
})

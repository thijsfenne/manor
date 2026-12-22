import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, onTestFinished } from 'vitest'
import { useState } from 'react'
import { applyListedModels } from '@manor/client-runtime/runtime-choices'
import { CardStack } from '../src/components/CardStack'
import { SessionList } from '../src/components/SessionList'
import type { SessionListEntry, StackFront, WorkHandoffRow } from '../src/state'

const cardsOf = (...keys: string[]) => keys.map((key) => ({ key }) as WorkHandoffRow)

function Stack({ cards }: { cards: readonly WorkHandoffRow[] }) {
  const [open, setOpen] = useState(false)
  const [front, setFront] = useState<StackFront>()
  return <CardStack row={{ kind: 'card_stack', key: 'cards:u1', cards }} open={open} front={front} onOpen={setOpen} onFront={setFront} renderCard={(card) => <i>{card.key}</i>} />
}

describe('the cards of a project thread that wait on the user', () => {
  const render = (cards: readonly WorkHandoffRow[]) => {
    let view!: ReactTestRenderer
    act(() => { view = create(<Stack cards={cards} />) })
    onTestFinished(() => { act(() => view.unmount()) })
    return {
      show: (next: readonly WorkHandoffRow[]) => act(() => view.update(<Stack cards={next} />)),
      drawn: () => view.root.findAllByType('i').map((node) => node.children.join('')),
      button: (label: string) => view.root.findAll((node) => node.type === 'button' && (node.props['aria-label'] === label || node.children.includes(label)))[0],
      press(label: string) { act(() => { this.button(label)!.props.onClick() }) },
    }
  }

  it('leaves one card as it is, without a way to browse', () => {
    const stack = render(cardsOf('a'))
    expect(stack.drawn()).toEqual(['a'])
    expect(stack.button('Show all')).toBeUndefined()
    expect(stack.button('Next card')).toBeUndefined()
  })

  it('browses several one by one, opens them all, and shows the next once one is decided', () => {
    const stack = render(cardsOf('a', 'b', 'c'))
    expect(stack.drawn()).toEqual(['a'])
    expect(stack.button('Previous card')!.props.disabled).toBe(true)
    stack.press('Next card')
    expect(stack.drawn()).toEqual(['b'])
    stack.show(cardsOf('a', 'c'))
    expect(stack.drawn()).toEqual(['c'])
    expect(stack.button('Next card')!.props.disabled).toBe(true)
    stack.press('Show all')
    expect(stack.drawn()).toEqual(['a', 'c'])
    stack.press('Show less')
    expect(stack.drawn()).toEqual(['c'])
  })
})

describe('the Sessions of a stretch', () => {
  const entry = (chatId: string): SessionListEntry => ({ chatId, title: chatId, mark: 'done', at: 1, cardKeys: [] })
  const markup = (...sessions: SessionListEntry[]) =>
    renderToStaticMarkup(<SessionList row={{ kind: 'session_list', key: 'sessions:u1', sessions }} open={false} onShowAll={() => undefined} />)

  it('stand under a title with a line to each only when there are several', () => {
    expect(markup(entry('a'))).not.toContain('>Sessions<')
    expect(markup(entry('a'), entry('b'))).toContain('>Sessions<')
    expect(markup(entry('a'), entry('b'))).toContain('d="M7 0V56M7 12q0 7 7 7H18M7 56q0 7 7 7H18"')
    // The line reaches the fold too.
    expect(markup(entry('a'), entry('b'), entry('c'), entry('d'))).toContain('M7 136q0 7 7 7H18')
  })

  it('show the provider, model and effort under the title, and the title alone without a model', () => {
    const known = markup({ ...entry('a'), runtime: { driver: 'codex', model: 'gpt-6.1-sol', effort: 'high' } })
    expect(known).toContain('>GPT-6.1 Sol, High</span>')
    expect(known).toContain('aria-label="a, Done" aria-description="GPT-6.1 Sol, High"')
    expect(known.match(/<svg[^>]*width="12"/g)).toHaveLength(1)
    const unknown = markup(entry('a'))
    expect(unknown).not.toContain('width="12"')
    expect(unknown).not.toContain('aria-description')
  })

  it('redraw when the model changes, and when an account names its model later', () => {
    const model = 'grok:muse-wonder-1.0'
    const row = (runtime: SessionListEntry['runtime']) => (
      <SessionList row={{ kind: 'session_list', key: 'sessions:u1', sessions: [{ ...entry('a'), ...(runtime === undefined ? {} : { runtime }) }] }} open={false} onShowAll={() => undefined} />
    )
    let view!: ReactTestRenderer
    act(() => { view = create(row({ driver: 'claude', model: 'claude-opus-5-6', effort: 'high' })) })
    onTestFinished(() => { act(() => { view.unmount(); applyListedModels('grok', []) }) })
    const described = () => view.root.findByType('button').props['aria-description'] as string
    expect(described()).toBe('Opus 5.6, High')
    act(() => view.update(row({ driver: 'grok', model, effort: 'high' })))
    expect(described()).not.toContain('Muse Wonder')
    act(() => applyListedModels('grok', [{ value: model, label: 'Muse Wonder', efforts: ['high'], contextTokens: 400_000 }]))
    expect(described()).toBe('Muse Wonder, High')
  })

  const rejected = (id: string): SessionListEntry =>
    ({ chatId: null, title: id, mark: 'rejected', at: 1, cardKeys: [`work:${id}`] })

  it('strike a rejected proposal through, say so in words, and fold it without calling it done', () => {
    const alone = markup(rejected('a'))
    expect(alone).toContain('>Rejected</span>')
    expect(alone).toContain('line-through')
    expect(markup(entry('a'))).not.toContain('line-through')
    expect(markup(entry('a'), entry('b'), entry('c'), rejected('d'))).toContain('>1 more rejected</button>')
  })

  it('leave a rejected proposal with nothing to press', () => {
    expect(markup(entry('a'))).toContain('<button')
    expect(markup(rejected('a'))).not.toContain('<button')
  })
})

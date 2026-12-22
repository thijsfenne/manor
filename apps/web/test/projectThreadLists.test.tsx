import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, onTestFinished } from 'vitest'
import { useState } from 'react'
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
    expect(markup(entry('a'), entry('b'))).toContain('d="M7 0V40M7 8q0 7 7 7H18M7 40q0 7 7 7H18"')
    // The line reaches the fold too.
    expect(markup(entry('a'), entry('b'), entry('c'), entry('d'))).toContain('M7 100q0 7 7 7H18')
  })
})

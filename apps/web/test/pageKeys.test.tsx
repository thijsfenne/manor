// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type UserInputAnswers, type UserInputQuestion } from '@manor/contracts'
import { AskCard, AskDock } from '../src/components/AskCard'
import { askProgress } from '../src/askFlow'
import { useDismiss } from '../src/components/ui/useDismiss'
import { useRightPanel } from '../src/useRightPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const QUESTIONS: UserInputQuestion[] = [
  { id: 'dir', question: 'Which way?', options: [{ label: 'Left' }, { label: 'Right' }] },
  { id: 'pace', question: 'How fast?', options: [{ label: 'Now' }, { label: 'Later' }] },
]
const ONE = [QUESTIONS[0]!]

let host: HTMLDivElement
let root: Root
const show = (node: React.ReactNode) => act(() => root.render(node))
const press = (key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

beforeEach(() => {
  vi.useFakeTimers()
  askProgress.clear()
  // jsdom lays nothing out; an element counts as shown unless it says it is hidden.
  Element.prototype.checkVisibility = function (this: Element) { return this.closest('[hidden]') === null }
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const answer = () => vi.fn((_answers: UserInputAnswers) => true)
const pickAndSend = (target?: EventTarget) => {
  press('1', target)
  act(() => { vi.advanceTimersByTime(1000) })
  press('Enter', target)
}

describe('a key pressed on the page and the question cards', () => {
  it('answers the one card on screen', () => {
    const submit = answer()
    show(<AskCard questions={ONE} accent="#000" onSubmit={submit} />)
    pickAndSend()
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('answers nothing behind a dialog or on a card that is hidden', () => {
    const submit = answer()
    show(<><AskCard questions={ONE} accent="#000" onSubmit={submit} /><div role="dialog" aria-modal="true" /></>)
    pickAndSend()
    show(<div hidden><AskCard questions={ONE} accent="#000" onSubmit={submit} /></div>)
    pickAndSend()
    expect(submit).not.toHaveBeenCalled()
  })

  it('answers only the card with the focus when two stand side by side', () => {
    const left = answer()
    const right = answer()
    show(<><div id="l"><AskCard questions={ONE} accent="#000" onSubmit={left} /></div><div id="r"><AskCard questions={ONE} accent="#000" onSubmit={right} /></div></>)
    pickAndSend()
    expect(left).not.toHaveBeenCalled()
    expect(right).not.toHaveBeenCalled()
    pickAndSend(host.querySelector('#r [data-ask-card]')!)
    expect(left).not.toHaveBeenCalled()
    expect(right).toHaveBeenCalledTimes(1)
  })
})

describe('a question that leaves the screen half answered', () => {
  it('comes back on the step it was on, with the answer given', () => {
    const submit = answer()
    const card = <AskCard requestId="req_1" questions={QUESTIONS} accent="#000" onSubmit={submit} />
    show(card)
    press('2')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(host.textContent).toContain('How fast?')
    show(null)
    show(card)
    expect(host.textContent).toContain('How fast?')
    press('1')
    act(() => { vi.advanceTimersByTime(1000) })
    press('Enter')
    expect(submit).toHaveBeenCalledWith({ dir: 'Right', pace: 'Now' })
    expect(askProgress.size).toBe(0)
  })

  it('keeps its place when a question that ranks higher comes in', () => {
    const subagent = { childChatId: 'chat_c', requestId: 'req_c', title: 'Helper', questions: QUESTIONS, more: 0 } as never
    const session = { sessionChatId: 'chat_s', requestId: 'req_s', botId: 'x', title: 'Session', questions: [{ ...ONE[0]!, question: 'Ship it?' }], more: 0 } as never
    const dock = (thread: never | null) => <AskDock rows={[]} bots={[]} subagentQuestion={subagent} threadQuestion={thread} onAnswerThread={() => true} />
    show(dock(null))
    expect(host.textContent).toContain('Which way?')
    show(dock(session))
    expect(host.textContent).toContain('Which way?')
    expect(host.textContent).not.toContain('Ship it?')
  })
})

describe('⌘B', () => {
  it('leaves the panels alone while a dialog or a full-screen editor is open', () => {
    let panel!: ReturnType<typeof useRightPanel>
    function Probe() { panel = useRightPanel('chat', false); return null }
    show(<><Probe /><div aria-modal="true" /></>)
    const before = panel.layout
    expect(press('b', window, { metaKey: true }).defaultPrevented).toBe(false)
    expect(panel.layout).toEqual(before)
    show(<Probe />)
    expect(press('b', window, { metaKey: true }).defaultPrevented).toBe(true)
    expect(panel.layout).not.toEqual(before)
  })
})

describe('an open menu and scrolling', () => {
  it('stays open while something else scrolls, and closes when its anchor moves', () => {
    const close = vi.fn()
    function Menu() {
      const anchor = useRef<HTMLButtonElement>(null)
      useDismiss(true, close, { layoutMoved: true, anchor })
      return <><div id="chat" /><div id="list"><button ref={anchor} type="button">Open</button></div></>
    }
    show(<Menu />)
    host.querySelector('#chat')!.dispatchEvent(new Event('scroll'))
    expect(close).not.toHaveBeenCalled()
    host.querySelector('#list')!.dispatchEvent(new Event('scroll'))
    expect(close).toHaveBeenCalledTimes(1)
    // An anchor that left the page cannot hold its menu.
    host.querySelector('#list button')!.remove()
    host.querySelector('#chat')!.dispatchEvent(new Event('scroll'))
    expect(close).toHaveBeenCalledTimes(2)
  })
})

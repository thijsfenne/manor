// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MessageFooter } from '../src/components/MessageFooter'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<MessageFooter text="Answer" trace={{ reads: [], summary: { status: 'not_read', derivation: 'none' } }} />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const mark = () => host.querySelector<HTMLButtonElement>('[aria-expanded]')!
const open = () => mark().getAttribute('aria-expanded') === 'true'
/** A mouse press: the browser focuses the button first and then clicks it. */
const pressMark = (keyboard: boolean) => {
  const matches = mark().matches.bind(mark())
  mark().matches = ((selector: string) => selector === ':focus-visible' ? keyboard : matches(selector)) as typeof matches
  act(() => mark().focus())
}

it('opens on a press, though the press focuses the mark first', () => {
  pressMark(false)
  act(() => mark().click())
  expect(open()).toBe(true)
})

it('opens when the keyboard reaches it, and stays open while the card itself scrolls', () => {
  pressMark(true)
  expect(open()).toBe(true)
  const card = document.querySelector('[role="tooltip"]')!
  act(() => { card.dispatchEvent(new Event('scroll')) })
  expect(open()).toBe(true)
  act(() => { document.dispatchEvent(new Event('scroll')) })
  expect(open()).toBe(false)
})

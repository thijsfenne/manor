// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExternalLink, ExternalLinkProvider } from './ExternalLink'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const rightClick = (target: Element) => {
  let claimed = false
  act(() => { claimed = !target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })) })
  return claimed
}

describe('ExternalLink', () => {
  it('scopes the root menu to the chat around the link and keeps the row menu out of it', () => {
    const targets = vi.fn((chatId?: string) => chatId === undefined ? ['system', 'full'] as const : ['system', 'full', 'chat'] as const)
    const openIn = vi.fn()
    const rowMenu = vi.fn()
    act(() => root.render(
      <ExternalLinkProvider open={() => true} route={{ targets, openIn }}>
        <ExternalLinkProvider open={() => true} chatId="chat-1">
          <div onContextMenu={rowMenu}><ExternalLink href="https://example.com/">site</ExternalLink></div>
        </ExternalLinkProvider>
      </ExternalLinkProvider>,
    ))

    expect(rightClick(host.querySelector('a')!)).toBe(true)
    expect(rowMenu).not.toHaveBeenCalled()
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map((item) => item.textContent)).toEqual(['Open in default browser', 'Open in Manor browser', 'Open in chat browser', 'Copy link'])
    act(() => items[2]!.click())
    expect(openIn).toHaveBeenCalledWith('https://example.com/', 'chat', 'chat-1')
  })

  it('copies the real address, whatever the link shows', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    act(() => root.render(
      <ExternalLinkProvider open={() => true} route={{ targets: () => ['system', 'full'], openIn: vi.fn() }}>
        <ExternalLink href="https://www.uwv.nl/particulieren/?a=1">Mijn UWV</ExternalLink>
      </ExternalLinkProvider>,
    ))
    expect(rightClick(host.querySelector('a')!)).toBe(true)
    const copy = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === 'Copy link')!
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledWith('https://www.uwv.nl/particulieren/?a=1')
  })

  it('keeps the native right click where Manor has no Browser of its own, and for mailto', () => {
    act(() => root.render(
      <ExternalLinkProvider open={() => false} route={{ targets: () => [], openIn: vi.fn() }}>
        <ExternalLink href="https://example.com/">site</ExternalLink>
      </ExternalLinkProvider>,
    ))
    expect(rightClick(host.querySelector('a')!)).toBe(false)

    act(() => root.render(
      <ExternalLinkProvider open={() => true} route={{ targets: () => ['system', 'full'], openIn: vi.fn() }}>
        <ExternalLink href="mailto:a@example.com">mail</ExternalLink>
      </ExternalLinkProvider>,
    ))
    expect(rightClick(host.querySelector('a')!)).toBe(false)
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposerEditor } from '../src/components/ComposerEditor'
import { acceptsPrompt, indexPrompts } from '../src/promptHistory'

const sent = (text: string, ts = 1) => ({ type: 'user_message' as const, id: String(ts), ts, text, mentions: [] })

it('matches only at the start, preserving typed case and skipping exact matches', () => {
  const suggest = indexPrompts([sent('Check this'), sent('Check the list', 2), sent('Check the', 3)])
  for (const short of ['', ' ', 'Check t', 'Check t   ']) expect(suggest(short)).toBe('')
  expect(suggest('the list')).toBe('')
  expect('cHeCk th' + suggest('cHeCk th')).toBe('cHeCk the')
  expect(suggest('Check the')).toBe(' list')
  expect(suggest('Check thi')).toBe('s')
  expect(suggest('Check this')).toBe('')
})

it('never borrows from another conversation, even for an almost complete prompt', () => {
  const other = sent('Oke laten we de cv doen dan nu')
  const prefix = other.text.slice(0, -2)
  expect(indexPrompts([other])(prefix)).toBe('nu')
  expect(indexPrompts([])(prefix)).toBe('')
  const here = indexPrompts([sent('Oke laten we de invoer testen'), { ...other, source: 'work_handoff' }])
  expect(here(prefix)).toBe('')
  expect(here('Oke laten we de ')).toBe('invoer testen')
})

it('leaves navigation, menu keys, modified keys and IME alone', () => {
  for (const key of ['End', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft'])
    expect(acceptsPrompt(new KeyboardEvent('keydown', { key }))).toBe(false)
  for (const key of ['ArrowRight', 'Tab']) {
    expect(acceptsPrompt(new KeyboardEvent('keydown', { key }))).toBe(true)
    for (const flag of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey', 'isComposing'])
      expect(acceptsPrompt(new KeyboardEvent('keydown', { key, [flag]: true }))).toBe(false)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('only accepts visible text at a collapsed end caret', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Range.prototype.getBoundingClientRect = () => new DOMRect(30, 4, 0, 18)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 30))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const render = (prompt?: string) => act(async () => root.render(
    <ComposerEditor historyEvents={prompt ? [sent(prompt)] : undefined} value="Write this" caret={10} agents={[]} skills={[]}
      allowBrowser allowComputer allowWork placeholder="Message" autoFocus={false} dense={false}
      onChange={() => {}} onCommand={() => false} onPaste={() => {}} />,
  ))
  try {
    await render('Write this down')
    const field = host.querySelector<HTMLElement>('[data-composer-editor]')!
    field.style.paddingRight = '4px'
    const text = field.querySelector('[data-lexical-text]')!.firstChild!
    const select = (from: number, to = from) => act(async () => {
      field.focus()
      document.getSelection()!.setBaseAndExtent(text, from, text, to)
      document.dispatchEvent(new Event('selectionchange'))
    })
    const visible = () => host.querySelector<HTMLElement>('span[aria-hidden="true"]')?.style.visibility === 'visible'
    const press = (key: string, ctrlKey = false) => act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }))
    })
    await select(10)
    expect(visible()).toBe(true)
    await render('Another conversation')
    expect(visible()).toBe(false)
    await press('ArrowRight')
    expect(field.textContent).toBe('Write this')
    await render('Write this down')
    await select(2)
    expect(visible()).toBe(false)
    await select(1, 10)
    expect(visible()).toBe(false)
    await press('ArrowRight')
    expect(field.textContent).toBe('Write this')
    for (const key of ['ArrowRight', 'Tab']) {
      await select(10)
      expect(visible()).toBe(true)
      await press('End')
      expect(field.textContent).toBe('Write this')
      await press(key)
      expect(field.textContent).toBe('Write this down')
      await press('z', true)
      expect(field.textContent).toBe('Write this')
    }
    await act(async () => { field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    expect(visible()).toBe(false)
    await render()
    expect(visible()).toBe(false)
  } finally {
    act(() => root.unmount())
  }
})

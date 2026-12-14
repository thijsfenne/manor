// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposerEditor } from '../src/components/ComposerEditor'
import { acceptsPrompt, indexPrompts, PromptHistory, rememberPrompt } from '../src/promptHistory'

it('matches only at the start, preserving typed case and skipping exact matches', () => {
  const history = rememberPrompt(['Check the list', 'Check', 'check this', 'Check'], 'Check')
  expect(history).toEqual(['Check', 'Check the list', 'check this'])
  const suggest = indexPrompts(history)
  expect(suggest('')).toBe('')
  expect(suggest(' ')).toBe('')
  expect(suggest('the')).toBe('')
  expect(suggest('c')).toBe('heck')
  expect(suggest('ch')).toBe('eck')
  expect(suggest('CHE')).toBe('ck')
  expect('cHeCk' + suggest('cHeCk')).toBe('cHeCk the list')
  expect(suggest('Check thi')).toBe('s')
  expect(suggest('Check this')).toBe('')
})

it('leaves navigation, menu keys, modified keys and IME alone', () => {
  for (const key of ['Tab', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft'])
    expect(acceptsPrompt(new KeyboardEvent('keydown', { key }))).toBe(false)
  for (const key of ['ArrowRight', 'End']) {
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
  const render = (enabled: boolean) => act(async () => root.render(
    <PromptHistory.Provider value={indexPrompts(['Write this'])}>
      <ComposerEditor suggestHistory={enabled} value="Write" caret={5} agents={[]} skills={[]}
        allowBrowser allowComputer allowWork placeholder="Message" autoFocus={false} dense={false}
        onChange={() => {}} onCommand={() => false} onPaste={() => {}} />
    </PromptHistory.Provider>,
  ))
  try {
    await render(true)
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
    await select(2)
    expect(visible()).toBe(false)
    await select(1, 5)
    expect(visible()).toBe(false)
    await press('ArrowRight')
    expect(field.textContent).toBe('Write')
    for (const key of ['ArrowRight', 'End']) {
      await select(5)
      expect(visible()).toBe(true)
      await press(key)
      expect(field.textContent).toBe('Write this')
      await press('z', true)
      expect(field.textContent).toBe('Write')
    }
    await act(async () => { field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    expect(visible()).toBe(false)
    await render(false)
    expect(visible()).toBe(false)
  } finally {
    act(() => root.unmount())
  }
})

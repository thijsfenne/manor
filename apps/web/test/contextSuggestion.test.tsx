// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ComposerEditor } from '../src/components/ComposerEditor'
import { acceptsPrompt, PredictionContext, useContextSuggestion, type RequestPrediction } from '../src/useContextSuggestion'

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
  const request: RequestPrediction = (_chatId, turnId, receive) => {
    receive(turnId)
    return () => {}
  }
  const render = (prompt?: string, value = 'Write this') => act(async () => root.render(
    <PredictionContext.Provider value={request}>
    <ComposerEditor prediction={prompt ? { chatId: 'room', turnId: prompt } : undefined} value={value} caret={value.length} agents={[]} skills={[]}
      allowBrowser allowComputer allowWork placeholder="Message" autoFocus={false} dense={false}
      onChange={() => {}} onCommand={() => false} onPaste={() => {}} />
    </PredictionContext.Provider>,
  ))
  try {
    await render('Write this down', '')
    const field = host.querySelector<HTMLElement>('[data-composer-editor]')!
    await act(async () => field.focus())
    await render('Write this down')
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
    await render()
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

it('matches only the current answer without requesting again for typing or exposing a draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pending = new Map<string, (text: string | null) => void>()
  const request = vi.fn<RequestPrediction>((chat, turn, receive) => {
    pending.set(chat + turn, receive)
    return () => { pending.delete(chat + turn) }
  })
  function Probe({ chat, turn, draft }: { chat: string; turn: string; draft: string }) {
    return useContextSuggestion({ chatId: chat, turnId: turn }, draft)
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (draft: string, chat = 'a', turn = '1') => act(async () => root.render(
    <PredictionContext.Provider value={request}>
      <Probe chat={chat} turn={turn} draft={draft} />
    </PredictionContext.Provider>,
  ))
  try {
    await render('')
    const prediction = 'Ja is goed. Zet de drie punten in één Session.'
    await act(async () => pending.get('a1')!(prediction))
    expect(host.textContent).toBe(prediction)
    for (const prefix of ['j', 'JA', 'ja is goed.', 'Ja is goed. ']) {
      await render(prefix)
      expect(host.textContent).toBe(prediction.slice(prefix.length))
    }
    for (const mismatch of ['Ja is goed. Vraag me', 'de drie', prediction]) {
      await render(mismatch)
      expect(host.textContent).toBe('')
    }
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('a', '1', expect.any(Function))
    await render('', 'b')
    expect(host.textContent).toBe('')
    expect(pending.has('a1')).toBe(false)
    await render('Restored', 'b', '2')
    expect(pending.size).toBe(0)
    await render('', 'b', '2')
    await render('Begin', 'b', '2')
    expect(pending.has('b1')).toBe(false)
    await act(async () => pending.get('b2')!('Begin met de meting.'))
    expect(host.textContent).toBe(' met de meting.')
    await render('', 'b', '3')
    await act(async () => pending.get('b3')!(null))
    expect(host.textContent).toBe('')
  } finally {
    act(() => root.unmount())
  }
})

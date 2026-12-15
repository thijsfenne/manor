// @vitest-environment jsdom
import { ComposerEditor } from '../src/components/ComposerEditor'
import type { ThreadEvent } from '@manor/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { canSuggest, recentMessages, suggestionSuffix, useContextSuggestion } from '../src/useContextSuggestion'

const user = (text: string): ThreadEvent => ({ id: 'm', ts: 1, type: 'user_message', text, mentions: [] })
const reply = (text: string): ThreadEvent => ({ id: 'r', ts: 2, type: 'agent_message', agentId: 'sage', turnId: 't', text })
const events = [user('Compare the two layouts'), reply('Which layout do you prefer?')]
const messages = recentMessages(events)

it('offers a neutral follow-up after a question and completes from the first word', () => {
  expect(canSuggest(messages, '')).toBe(true)
  expect(canSuggest(messages, 'Which')).toBe(true)
  expect(canSuggest(recentMessages([reply('Done.')]), '')).toBe(false)
  expect(canSuggest(recentMessages([reply('Zal ik dit versturen?')]), '')).toBe(false)
  expect(canSuggest(recentMessages([reply('Do you want me to proceed?')]), '')).toBe(false)
  expect(canSuggest(recentMessages([reply('What is your password?')]), 'My')).toBe(false)
  expect(canSuggest(recentMessages([reply('Done.'), user('Which?')]), '')).toBe(false)
  expect(canSuggest([], 'Which')).toBe(false)
  for (const draft of [' ', '/go', '@sage', 'line one\nline two', 'a'.repeat(201)]) expect(canSuggest(messages, draft)).toBe(false)
})

it('limits local context and never revives a question behind skipped messages', () => {
  const long = recentMessages([...events, ...Array.from({ length: 7 }, () => reply('a'.repeat(900)))])
  expect(long).toHaveLength(6)
  expect(long[0]?.text).toHaveLength(600)
  const generated = { type: 'user_message', id: 'm', ts: 1, mentions: [], text: 'hidden' } as const
  for (const extra of [{ source: 'routine' as const }, { sender: { name: 'Guest', guest: true as const } }]) {
    expect(recentMessages([...events, { ...generated, mentions: [], ...extra }])).toEqual([])
  }
})

it('keeps the typed casing and refuses rewrites, echoes, commands and assumed consent', () => {
  const input = { messages, draft: '' }
  expect(suggestionSuffix(input, 'What would you recommend?')).toBe('What would you recommend?')
  for (const answer of ['Yes, please?', 'Ja, doe maar.', 'Which layout do you prefer?', '/go?', '@someone?', 'a\nb?', null])
    expect(suggestionSuffix(input, answer)).toBe('')
  expect(suggestionSuffix({ messages, draft: 'which ' }, 'Which one is clearer?')).toBe('one is clearer?')
  expect(suggestionSuffix({ messages, draft: 'No' }, 'Yes')).toBe('')
})

afterEach(() => {
  delete window.manorSuggestions
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('debounces typing and discards late answers across drafts and chats', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const pending: ((text: string) => void)[] = []
  const suggest = vi.fn(() => new Promise<string>(resolve => pending.push(resolve)))
  window.manorSuggestions = { suggest }
  function Probe({ draft, thread }: { draft: string; thread: ThreadEvent[] }) {
    return useContextSuggestion(thread, draft)
  }
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (draft: string, thread = events) => act(() => root.render(<Probe draft={draft} thread={thread} />))
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })
  try {
    render('')
    await tick()
    render('W')
    render('What')
    await tick()
    expect(suggest).toHaveBeenCalledTimes(2)
    await act(async () => pending[0]!('What about space?'))
    expect(host.textContent).toBe('')
    await act(async () => pending[1]!('What are the tradeoffs?'))
    expect(host.textContent).toBe(' are the tradeoffs?')
    render('What', [])
    expect(host.textContent).toBe('')
  } finally {
    act(() => root.unmount())
  }
})

it('only predicts in the focused idle editor and keeps history during a turn', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('scrollBy', vi.fn())
  Range.prototype.getBoundingClientRect = () => new DOMRect(30, 4, 0, 18)
  const suggest = vi.fn(async () => null)
  window.manorSuggestions = { suggest }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const render = (running: boolean, value = '') => act(async () => root.render(
    <ComposerEditor historyEvents={events} running={running} value={value} caret={value.length}
      agents={[]} skills={[]} allowBrowser allowComputer allowWork placeholder="Message"
      autoFocus={false} dense={false} onChange={() => {}} onCommand={() => false} onPaste={() => {}} />,
  ))
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })
  try {
    await render(false)
    await tick()
    expect(suggest).not.toHaveBeenCalled()
    const field = host.querySelector<HTMLElement>('[data-composer-editor]')!
    await act(async () => field.focus())
    await tick()
    expect(suggest).toHaveBeenCalledWith({ messages, draft: '' })
    await render(true, 'What')
    await tick()
    expect(suggest).toHaveBeenCalledTimes(1)
    await render(true, 'Compare the')
    expect(host.querySelector('span[aria-hidden="true"]')?.textContent).toBe(' two layouts')
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

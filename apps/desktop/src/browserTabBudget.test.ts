import { describe, expect, it } from 'vitest'
import { pickDiscard, type LiveTab } from './browserTabBudget'

const tab = (tabId: string, seenAt: number, extra: Partial<LiveTab> = {}): LiveTab =>
  ({ chatId: 'chat', tabId, seenAt, onScreen: false, kept: false, ...extra })

describe('pickDiscard', () => {
  it('takes the least recently seen tab over the cap, never one on screen or kept', () => {
    const tabs = [tab('on-screen', 0, { onScreen: true }), tab('kept', 1, { kept: true }), tab('newer', 30), tab('older', 20)]
    expect(pickDiscard(tabs, 'cap')?.tabId).toBe('older')
    expect(pickDiscard([tab('on-screen', 0, { onScreen: true }), tab('kept', 1, { kept: true })], 'cap')).toBeUndefined()
  })

  it('takes the heaviest of the older half under pressure, splitting a shared process', () => {
    const tabs = [tab('a', 10, { pid: 1 }), tab('b', 20, { pid: 2 }), tab('c', 30, { pid: 3 }), tab('d', 40, { pid: 4 }), tab('e', 50, { pid: 2 })]
    // b and e share process 2, so each weighs 300; the newest tab d is the heaviest but too recent.
    const memory = new Map([[1, 200], [2, 600], [3, 250], [4, 900]])
    expect(pickDiscard(tabs, 'pressure', memory)?.tabId).toBe('b')
    expect(pickDiscard(tabs, 'pressure', new Map([[1, 200], [2, 300], [3, 250], [4, 900]]))?.tabId).toBe('c')
  })

  it('falls back to the least recently seen tab when no memory figures are available', () => {
    expect(pickDiscard([tab('newer', 30, { pid: 1 }), tab('older', 20, { pid: 2 })], 'pressure', new Map())?.tabId).toBe('older')
  })
})

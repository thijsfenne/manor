import { deliveredViewerFile, dmFileReadsAs } from '@manor/client-runtime/dm-files'
import { afterEach, describe, expect, it } from 'vitest'

import {
  allowsPageNavigation,
  clearKeptPageSizes,
  createPageBudget,
  keepPageSize,
  keptPageSize,
  pageSizeKey,
  readPageMessage,
} from './deliveredPage'

/** A page in the budget that records every change it hears. */
function page(budget: ReturnType<typeof createPageBudget>) {
  const heard: boolean[] = []
  const seat = budget.join((next) => heard.push(next))
  const live = heard.shift()
  return { live, heard, ...seat }
}

describe('createPageBudget', () => {
  it('gives every page a slot while there are slots left', () => {
    const budget = createPageBudget(2)
    const a = page(budget)
    const b = page(budget)
    expect([a.live, b.live]).toEqual([true, true])
    expect([a.heard, b.heard]).toEqual([[], []])
  })

  it('gives the newest page a slot and makes the longest mounted live page wait', () => {
    const budget = createPageBudget(2)
    const a = page(budget)
    const b = page(budget)
    const c = page(budget)
    expect(c.live).toBe(true)
    expect(a.heard).toEqual([false])
    expect(b.heard).toEqual([])
  })

  it('hands a freed slot to the newest waiting page', () => {
    const budget = createPageBudget(2)
    const a = page(budget)
    const b = page(budget)
    const c = page(budget)
    const d = page(budget)
    expect(a.heard).toEqual([false])
    expect(b.heard).toEqual([false])
    d.leave()
    expect(b.heard).toEqual([false, true])
    expect(a.heard).toEqual([false])
    expect(c.heard).toEqual([])
  })

  it('changes nothing when a waiting page leaves, or a page leaves twice', () => {
    const budget = createPageBudget(1)
    const a = page(budget)
    const b = page(budget)
    a.leave()
    b.leave()
    b.leave()
    expect(a.heard).toEqual([false])
    expect(b.heard).toEqual([])
  })

  it('puts a page on screen ahead of every page that is not, however late those joined', () => {
    const budget = createPageBudget(1)
    const seen = page(budget)
    seen.setInView(true)
    const later = page(budget)
    expect([seen.live, later.live]).toEqual([true, false])
    expect(seen.heard).toEqual([])
  })

  it('moves the slot to the page that scrolls onto the screen', () => {
    const budget = createPageBudget(1)
    const a = page(budget)
    const b = page(budget)
    a.setInView(true)
    expect(a.heard).toEqual([false, true])
    expect(b.heard).toEqual([false])
  })

  it('keeps the page seen last drawn once nothing is on screen', () => {
    const budget = createPageBudget(1)
    const a = page(budget)
    const b = page(budget)
    a.setInView(true)
    a.setInView(false)
    expect(a.heard).toEqual([false, true])
    expect(b.heard).toEqual([false])
  })

  it('hears nothing from a page that left', () => {
    const budget = createPageBudget(1)
    const a = page(budget)
    const b = page(budget)
    b.leave()
    b.setInView(true)
    expect(a.heard).toEqual([false, true])
    expect(b.heard).toEqual([])
  })
})

describe('kept page sizes', () => {
  afterEach(clearKeptPageSizes)

  it('keys a size by file, rounded column width and theme', () => {
    expect(pageSizeKey('f1', 361.4, 'dark')).toBe('f1|361|dark')
    expect(pageSizeKey('f1', 361.4, 'dark')).not.toBe(pageSizeKey('f1', 361.4, 'light'))
    expect(pageSizeKey('f1', 361, 'dark')).not.toBe(pageSizeKey('f1', 400, 'dark'))
  })

  it('returns the last size kept under a key', () => {
    const key = pageSizeKey('f1', 360, 'light')
    expect(keptPageSize(key)).toBeUndefined()
    keepPageSize(key, { height: 300 })
    keepPageSize(key, { height: 420, fixedWidth: 800 })
    expect(keptPageSize(key)).toEqual({ height: 420, fixedWidth: 800 })
    expect(keptPageSize(pageSizeKey('f1', 360, 'dark'))).toBeUndefined()
  })

  it('drops the size drawn longest ago once the cache is full', () => {
    for (let index = 0; index <= 200; index += 1) keepPageSize(`k${index}`, { height: index + 1 })
    expect(keptPageSize('k0')).toBeUndefined()
    expect(keptPageSize('k1')).toEqual({ height: 2 })
    expect(keptPageSize('k200')).toEqual({ height: 201 })
  })
})

describe('readPageMessage', () => {
  it('ignores what is not JSON text', () => {
    expect(readPageMessage('{nope')).toBeUndefined()
    expect(readPageMessage('')).toBeUndefined()
    expect(readPageMessage(undefined)).toBeUndefined()
    expect(readPageMessage(42)).toBeUndefined()
    expect(readPageMessage('null')).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: `https://example.com/${'a'.repeat(9000)}` }))).toBeUndefined()
  })

  it('reads a size report and rounds it up', () => {
    expect(readPageMessage(JSON.stringify({ type: 'manor:size', height: 300.2, width: 390, viewport: 390 })))
      .toEqual({ kind: 'size', size: { height: 301, width: 390, viewport: 390 } })
  })

  it('refuses a size report of the wrong shape', () => {
    expect(readPageMessage(JSON.stringify({ type: 'manor:size', height: '300', width: 390, viewport: 390 }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:size', height: -1, width: 390, viewport: 390 }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:size', height: 900_000, width: 390, viewport: 390 }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:size', height: 300, width: 390 }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify([300, 390, 390]))).toBeUndefined()
  })

  it('reads an http, https or mailto link and nothing else', () => {
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: 'https://example.com/a b' })))
      .toEqual({ kind: 'link', url: 'https://example.com/a%20b' })
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: 'mailto:someone@example.com' })))
      .toEqual({ kind: 'link', url: 'mailto:someone@example.com' })
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: 'javascript:alert(1)' }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: 'tel:123' }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: '/relative' }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:open', url: 42 }))).toBeUndefined()
    expect(readPageMessage(JSON.stringify({ type: 'manor:key', key: 'Escape' }))).toBeUndefined()
  })
})

describe('allowsPageNavigation', () => {
  const wrapper = 'http://192.168.1.2:43179/media/c/e/f0/sig?view=1&theme=dark&embed=1'

  it('lets the top frame load the exact wrapper only', () => {
    expect(allowsPageNavigation({ url: wrapper, isTopFrame: true }, wrapper)).toBe(true)
    expect(allowsPageNavigation({ url: wrapper.replace('dark', 'light'), isTopFrame: true }, wrapper)).toBe(false)
    expect(allowsPageNavigation({ url: 'https://example.com/', isTopFrame: true }, wrapper)).toBe(false)
    expect(allowsPageNavigation({ url: 'about:srcdoc', isTopFrame: true }, wrapper)).toBe(false)
  })

  it('treats a request without the top frame flag as the top frame', () => {
    expect(allowsPageNavigation({ url: wrapper }, wrapper)).toBe(true)
    expect(allowsPageNavigation({ url: 'about:srcdoc' }, wrapper)).toBe(false)
  })

  it('accepts the wrapper written back in its normal form', () => {
    expect(allowsPageNavigation({ url: 'HTTP://192.168.1.2:43179/media/c/e/f0/sig?view=1&theme=dark&embed=1', isTopFrame: true }, wrapper)).toBe(true)
  })

  it('lets a sub frame hold the page document and nothing else', () => {
    expect(allowsPageNavigation({ url: 'about:srcdoc', isTopFrame: false }, wrapper)).toBe(true)
    expect(allowsPageNavigation({ url: 'about:blank', isTopFrame: false }, wrapper)).toBe(true)
    expect(allowsPageNavigation({ url: 'https://example.com/', isTopFrame: false }, wrapper)).toBe(false)
    expect(allowsPageNavigation({ url: wrapper, isTopFrame: false }, wrapper)).toBe(false)
    expect(allowsPageNavigation({ url: 'data:text/html,hi', isTopFrame: false }, wrapper)).toBe(false)
  })
})

describe('a delivered page in the viewer', () => {
  it('reaches the viewer as a page, which it draws rather than reads', () => {
    const page = deliveredViewerFile({ id: 'p', name: 'answer.html', mime: 'text/html', size: 900, src: '/media/p', viewport: 'phone' })
    expect(page).toMatchObject({ id: 'p', page: true, src: '/media/p' })
    expect(dmFileReadsAs(page)).toBeNull()
  })

  it('keeps a page whose bytes are gone, and every other file, as before', () => {
    expect(deliveredViewerFile({ id: 'g', name: 'gone.html', mime: 'text/html', size: 900 })).not.toHaveProperty('page')
    expect(deliveredViewerFile({ id: 'n', name: 'notes.md', mime: 'text/markdown', size: 9, src: '/media/n' })).not.toHaveProperty('page')
  })
})

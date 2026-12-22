import { describe, expect, it } from 'vitest'
import { HISTORY_PAGE_SIZE, historyAround, historyEnd, historyStart, newerHistoryKey, olderHistoryKey, pageStart } from './historyWindow'

const rows = Array.from({ length: 100 }, (_, index) => ({ key: `row-${index}` }))

describe('transcript history pages', () => {
  it('opens at the latest page and exposes all older rows in order', () => {
    let start = historyStart(rows, undefined)
    expect(rows.slice(start)).toHaveLength(HISTORY_PAGE_SIZE)
    expect(rows[start]?.key).toBe('row-70')
    start = historyStart(rows, olderHistoryKey(rows, start))
    expect(start).toBe(40)
    start = historyStart(rows, olderHistoryKey(rows, start))
    expect(start).toBe(10)
    start = historyStart(rows, olderHistoryKey(rows, start))
    expect(start).toBe(0)
    // A caller that adds a few rows at a time names the count.
    expect(historyStart(rows, olderHistoryKey(rows, 70, 4))).toBe(66)
    expect(historyStart(rows, olderHistoryKey(rows, 2, 4))).toBe(0)
  })

  it('does not evict the reading anchor when replies arrive or rows are inserted', () => {
    const first = rows[historyStart(rows, undefined)]!.key
    const updated = [{ key: 'earlier-marker' }, ...rows, { key: 'new-reply' }]
    expect(updated[historyStart(updated, first)]?.key).toBe(first)
    expect(updated.slice(historyStart(updated, first))).toHaveLength(31)
  })

  it('handles an empty snapshot, short chats, and an anchor removed by a replacement snapshot', () => {
    expect(historyStart([], undefined)).toBe(0)
    expect(olderHistoryKey([], 0)).toBeUndefined()
    expect(historyStart(rows.slice(0, 4), undefined)).toBe(0)
    expect(historyStart(rows, 'removed')).toBe(70)
  })

  it('opens a page around an old row without the rows between it and the newest page', () => {
    const many = Array.from({ length: 1000 }, (_, index) => ({ key: `row-${index}` }))
    const { firstKey, lastKey } = historyAround(many, 100)
    const start = historyStart(many, firstKey)
    const end = historyEnd(many, lastKey)
    expect([start, end]).toEqual([70, 131])
    expect(many.slice(start, end).map((row) => row.key)).toContain('row-100')
    // Scrolling down pages towards the newest row, then follows the thread again.
    let next = newerHistoryKey(many, end)
    expect(historyEnd(many, next)).toBe(161)
    next = newerHistoryKey(many, 980)
    expect(next).toBeUndefined()
    expect(historyEnd(many, next)).toBe(1000)
  })

  it('follows the thread when the old row is within a page of the end, or the end row has gone', () => {
    expect(historyAround(rows, 80)).toEqual({ firstKey: 'row-50', lastKey: undefined })
    expect(historyAround(rows, 0).firstKey).toBe('row-0')
    expect(historyEnd(rows, undefined)).toBe(100)
    expect(historyEnd(rows, 'removed')).toBe(100)
  })

  it('opens on the fewest newest rows that fill the screen, and on the named row once the page has one', () => {
    // Each of these turns is at least 128 px tall, so eleven of them pass the 1400 px a screen needs.
    const rich = Array.from({ length: 80 }, (_, index) => ({
      key: `turn-${index}`,
      kind: 'turn',
      answer: [{ text: 'Detailed engineering reply with multiple paragraphs.\nSecond line of context.\nThird line of findings.' }],
      activities: [{ name: 'read_file' }],
    }))
    expect(rich.length - pageStart(rich, undefined)).toBe(11)
    expect(pageStart(rich.slice(0, 4), undefined)).toBe(0)
    expect(pageStart(rich, 'turn-20')).toBe(20)
    // Rows too slight to fill a screen stop at a whole page.
    expect(pageStart(rows, undefined)).toBe(100 - HISTORY_PAGE_SIZE)
  })

  it('keeps a page pinned to a short newest stretch at least a first frame long once older rows fill in', () => {
    const rich = Array.from({ length: 80 }, (_, index) => ({
      key: `turn-${index}`,
      kind: 'turn',
      answer: [{ text: 'Detailed engineering reply with multiple paragraphs.\nSecond line of context.\nThird line of findings.' }],
    }))
    // The thread opened on its newest three rows, so the page is pinned to the first of them.
    expect(pageStart(rich.slice(77), undefined)).toBe(0)
    // The rest of the thread arrived above them: the page reaches back as far as a first frame would.
    expect(pageStart(rich, 'turn-77')).toBe(pageStart(rich, undefined))
    expect(pageStart(rich, undefined)).toBeLessThan(77)
  })
})

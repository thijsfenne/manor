import { describe, expect, it } from 'vitest'
import { HISTORY_PAGE_SIZE, historyAround, historyEnd, historyStart, newerHistoryKey, olderHistoryKey } from './historyWindow'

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
})

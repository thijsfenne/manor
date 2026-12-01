/** Page whole transcript rows so a turn's messages, tools and actions stay together. */
export const HISTORY_PAGE_SIZE = 30

export function historyStart(rows: readonly { key: string }[], firstKey: string | undefined): number {
  const index = firstKey === undefined ? -1 : rows.findIndex((row) => row.key === firstKey)
  return index < 0 ? Math.max(0, rows.length - HISTORY_PAGE_SIZE) : index
}

export function olderHistoryKey(rows: readonly { key: string }[], start: number): string | undefined {
  return rows[Math.max(0, start - HISTORY_PAGE_SIZE)]?.key
}

/**
 * Where the rendered page ends: just after `lastKey`, or at the newest row when there is
 * no `lastKey` (the page follows the thread) or its row has gone.
 */
export function historyEnd(rows: readonly { key: string }[], lastKey: string | undefined): number {
  const index = lastKey === undefined ? -1 : rows.findIndex((row) => row.key === lastKey)
  return index < 0 ? rows.length : index + 1
}

/** The next page down from a page that ends at `end`; undefined once that page reaches the newest row. */
export function newerHistoryKey(rows: readonly { key: string }[], end: number): string | undefined {
  const next = end + HISTORY_PAGE_SIZE
  return next >= rows.length ? undefined : rows[next - 1]?.key
}

/**
 * A page around row `index`, for a jump to an old row: a page before it and a page after
 * it, so it can centre and neither edge loads more at once, and nothing in between the
 * row and the newest page is rendered. `lastKey` is undefined when the page reaches the end.
 */
export function historyAround(rows: readonly { key: string }[], index: number): { firstKey: string | undefined; lastKey: string | undefined } {
  return {
    firstKey: rows[Math.max(0, index - HISTORY_PAGE_SIZE)]?.key,
    lastKey: index + HISTORY_PAGE_SIZE + 1 >= rows.length ? undefined : rows[index + HISTORY_PAGE_SIZE]?.key,
  }
}

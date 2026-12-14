/** Which rows of a `FlatList` are on screen, for the rows themselves to read. */
export interface RowsInView {
  has: (index: number) => boolean
  subscribe: (changed: () => void) => () => void
  /** Goes to the list as it is, and never changes, which the list requires. */
  onViewableItemsChanged: (info: { viewableItems: readonly { index: number | null }[] }) => void
}

/**
 * Kept outside the list's own state, so scrolling redraws only a row that comes or goes.
 * Rows count by their place: a reorder that leaves the same places on screen need not be
 * reported for a row that moved into one of them to know it is there.
 */
export function createRowsInView(): RowsInView {
  let shown: ReadonlySet<number> = new Set()
  const listeners = new Set<() => void>()
  return {
    has: (index) => shown.has(index),
    subscribe: (changed) => {
      listeners.add(changed)
      return () => void listeners.delete(changed)
    },
    onViewableItemsChanged: ({ viewableItems }) => {
      shown = new Set(viewableItems.flatMap(({ index }) => (index === null ? [] : [index])))
      for (const changed of listeners) changed()
    },
  }
}

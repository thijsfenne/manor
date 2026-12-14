import { describe, expect, it, vi } from 'vitest'

import { createRowsInView } from './rowsInView'

const at = (...indices: (number | null)[]) => ({ viewableItems: indices.map((index) => ({ index })) })

describe('createRowsInView', () => {
  it('has no row on screen until the list says so', () => {
    expect(createRowsInView().has(0)).toBe(false)
  })

  it('follows what the list reports', () => {
    const rows = createRowsInView()
    rows.onViewableItemsChanged(at(0, 1, null))
    expect([0, 1, 2].map(rows.has)).toEqual([true, true, false])
    rows.onViewableItemsChanged(at(1, 2))
    expect([0, 1, 2].map(rows.has)).toEqual([false, true, true])
  })

  it('tells its rows, until they leave', () => {
    const rows = createRowsInView()
    const changed = vi.fn()
    const leave = rows.subscribe(changed)
    rows.onViewableItemsChanged(at(0))
    expect(changed).toHaveBeenCalledOnce()
    leave()
    rows.onViewableItemsChanged(at(1))
    expect(changed).toHaveBeenCalledOnce()
  })
})

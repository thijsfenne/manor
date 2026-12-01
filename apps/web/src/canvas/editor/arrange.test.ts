import { describe, expect, it } from 'vitest'
import { alignBoxes, distributeBoxes } from './arrange'

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height })

describe('align', () => {
  const boxes = [box(10, 0, 20, 10), box(50, 30, 40, 20)]

  it('lines several boxes up on the box around them', () => {
    expect(alignBoxes(boxes, 'left')).toEqual([{ dx: 0, dy: 0 }, { dx: -40, dy: 0 }])
    expect(alignBoxes(boxes, 'right')).toEqual([{ dx: 60, dy: 0 }, { dx: 0, dy: 0 }])
    expect(alignBoxes(boxes, 'hcenter')).toEqual([{ dx: 30, dy: 0 }, { dx: -20, dy: 0 }])
    expect(alignBoxes(boxes, 'top')).toEqual([{ dx: 0, dy: 0 }, { dx: 0, dy: -30 }])
    expect(alignBoxes(boxes, 'bottom')).toEqual([{ dx: 0, dy: 40 }, { dx: 0, dy: 0 }])
    expect(alignBoxes(boxes, 'vcenter')).toEqual([{ dx: 0, dy: 20 }, { dx: 0, dy: -15 }])
  })

  it('lines one box up in its parent', () => {
    const parent = box(0, 0, 200, 100)
    expect(alignBoxes([box(10, 10, 40, 20)], 'right', parent)).toEqual([{ dx: 150, dy: 0 }])
    expect(alignBoxes([box(10, 10, 40, 20)], 'vcenter', parent)).toEqual([{ dx: 0, dy: 30 }])
    expect(alignBoxes([box(10, 10, 40, 20)], 'left', parent)).toEqual([{ dx: -10, dy: 0 }])
  })
})

describe('distribute', () => {
  it('shares the space out evenly and keeps the outer boxes where they are', () => {
    // Spans 0 to 100 with 60 of boxes: 20 between each.
    const moves = distributeBoxes([box(80, 0, 20, 10), box(0, 0, 20, 10), box(30, 0, 20, 10)], 'horizontal')
    expect(moves).toEqual([{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }, { dx: 10, dy: 0 }])
  })

  it('works down the page too, and leaves fewer than three boxes alone', () => {
    expect(distributeBoxes([box(0, 0, 10, 10), box(0, 15, 10, 30), box(0, 90, 10, 10)], 'vertical')[1]).toEqual({ dx: 0, dy: 20 })
    expect(distributeBoxes([box(0, 0, 10, 10), box(50, 0, 10, 10)], 'horizontal')).toEqual([{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }])
  })
})

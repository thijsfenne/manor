import { describe, expect, it } from 'vitest'
import { SNAP_THRESHOLD, gapsAround, snapMove, snapResize, type Rect } from './snap'

const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height })

describe('snapping a move', () => {
  const target = box(100, 100, 50, 40)

  it('snaps an edge to the nearest edge and draws a guide over both rects', () => {
    const result = snapMove(box(104, 200, 8, 20), [target])
    expect(result).toEqual({ dx: -4, dy: 0, guides: [{ axis: 'x', at: 100, from: 100, to: 220 }] })
  })

  it('snaps centre to centre', () => {
    const result = snapMove(box(112, 300, 30, 10), [target])
    expect(result.dx).toBe(-2)
    expect(result.guides).toEqual([{ axis: 'x', at: 125, from: 100, to: 310 }])
  })

  it('leaves a rect alone beyond the threshold, which may be given', () => {
    const moving = box(100 + SNAP_THRESHOLD + 1, 300, 8, 20)
    expect(snapMove(moving, [target])).toEqual({ dx: 0, dy: 0, guides: [] })
    expect(snapMove(moving, [target], SNAP_THRESHOLD + 1).dx).toBe(-7)
  })

  it('snaps both axes at once', () => {
    const result = snapMove(box(153, 137, 20, 20), [target])
    expect(result).toMatchObject({ dx: -3, dy: 3 })
    expect(result.guides).toEqual([
      { axis: 'x', at: 150, from: 100, to: 160 },
      { axis: 'y', at: 140, from: 100, to: 170 },
    ])
  })

  it('merges the guides of targets that share a line', () => {
    const result = snapMove(box(102, 200, 20, 20), [target, box(100, 400, 70, 10)])
    expect(result.guides).toEqual([{ axis: 'x', at: 100, from: 100, to: 410 }])
  })
})

describe('snapping a resize', () => {
  const target = box(100, 100, 50, 40)

  it('snaps only the dragged edge and draws only its guide', () => {
    // The left edge is near the target's left too, but only the right edge is dragged.
    const result = snapResize(box(103, 300, 44, 20), { x: 'right', y: null }, [target])
    expect(result).toEqual({ rect: box(103, 300, 47, 20), guides: [{ axis: 'x', at: 150, from: 100, to: 320 }] })
  })

  it('keeps the opposite edge when the near edge is dragged', () => {
    const result = snapResize(box(300, 143, 20, 60), { x: null, y: 'top' }, [target])
    expect(result.rect).toEqual(box(300, 140, 20, 63))
    expect(result.guides).toEqual([{ axis: 'y', at: 140, from: 100, to: 320 }])
  })

  it('keeps each side at least one pixel', () => {
    expect(snapResize(box(103, 103, 2, 2), { x: 'right', y: 'bottom' }, [target]).rect).toEqual(box(103, 103, 1, 1))
    expect(snapResize(box(95, 95, 2, 2), { x: 'left', y: 'top' }, [target]).rect).toEqual(box(96, 96, 1, 1))
  })
})

describe('the gaps around a rect', () => {
  const moving = box(100, 100, 40, 40)
  const container = box(0, 0, 400, 300)

  it('measures to the nearest neighbour that overlaps, else to the container', () => {
    const targets = [box(20, 120, 30, 100), box(0, 100, 10, 40), box(180, 90, 20, 30), box(300, 200, 10, 10)]
    expect(gapsAround(moving, targets, container, 1)).toEqual([
      { axis: 'x', from: 50, to: 100, at: 130, value: 50 },
      { axis: 'x', from: 140, to: 180, at: 110, value: 40 },
      { axis: 'y', from: 0, to: 100, at: 120, value: 100 },
      { axis: 'y', from: 140, to: 300, at: 120, value: 160 },
    ])
  })

  it('draws no gap to a touching neighbour or an edge, and none to a container that does not hold the rect', () => {
    expect(gapsAround(box(0, 0, 40, 40), [box(40, 0, 10, 40)], box(0, 0, 400, 40), 1)).toEqual([])
    expect(gapsAround(moving, [], box(120, 0, 400, 300), 1)).toEqual([])
    expect(gapsAround(moving, [], null, 1)).toEqual([])
  })

  it('gives the value in design pixels', () => {
    expect(gapsAround(moving, [box(160, 100, 10, 40)], null, 1.5)).toEqual([{ axis: 'x', from: 140, to: 160, at: 120, value: 13 }])
  })
})

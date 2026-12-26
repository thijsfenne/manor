/**
 * Align and distribute, as the top of the inspector runs them (the Alt keys only align), on
 * plain boxes so tests can check the sums. Each returns how far every box moves, in the
 * boxes' own units.
 */

type Rect = { left: number; top: number; width: number; height: number }

export type AlignTo = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

const HORIZONTAL = new Set<AlignTo>(['left', 'hcenter', 'right'])

/**
 * How far each box moves to line up on one side or centre: of `container` when given, as one
 * layer aligns to its parent, else of the box around all of them, as several align to each other.
 */
export function alignBoxes(boxes: readonly Rect[], to: AlignTo, container?: Rect) {
  const horizontal = HORIZONTAL.has(to)
  const start = (box: Rect) => (horizontal ? box.left : box.top)
  const size = (box: Rect) => (horizontal ? box.width : box.height)
  const from = container === undefined ? Math.min(...boxes.map(start)) : start(container)
  const until = container === undefined ? Math.max(...boxes.map((box) => start(box) + size(box))) : start(container) + size(container)
  return boxes.map((box) => {
    const target = to === 'left' || to === 'top' ? from : to === 'right' || to === 'bottom' ? until - size(box) : (from + until - size(box)) / 2
    const by = target - start(box)
    return horizontal ? { dx: by, dy: 0 } : { dx: 0, dy: by }
  })
}

/**
 * How far each box moves so the spaces between neighbours are equal along one axis. The first
 * and the last box stay where they are; the others keep their order by where they start.
 * Fewer than three boxes have nothing to share out.
 */
export function distributeBoxes(boxes: readonly Rect[], axis: 'horizontal' | 'vertical') {
  const horizontal = axis === 'horizontal'
  const start = (box: Rect) => (horizontal ? box.left : box.top)
  const size = (box: Rect) => (horizontal ? box.width : box.height)
  const moves = boxes.map(() => ({ dx: 0, dy: 0 }))
  if (boxes.length < 3) return moves
  const order = boxes.map((box, index) => ({ box, index })).sort((a, b) => start(a.box) - start(b.box) || a.index - b.index)
  const first = order[0]!.box
  const last = order.at(-1)!.box
  const filled = order.reduce((sum, { box }) => sum + size(box), 0)
  const space = (start(last) + size(last) - start(first) - filled) / (order.length - 1)
  let at = start(first)
  for (const { box, index } of order) {
    const by = at - start(box)
    moves[index] = horizontal ? { dx: by, dy: 0 } : { dx: 0, dy: by }
    at += size(box) + space
  }
  return moves
}

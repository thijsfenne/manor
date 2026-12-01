/** Snapping and distance marks for the editor's stage. Every value is in viewport screen pixels unless it says otherwise. */

export type Rect = { left: number; top: number; width: number; height: number }

/** axis 'x': vertical line at x = at from y = from to y = to; 'y': horizontal line at y = at from x = from to x = to. */
export type Guide = { axis: 'x' | 'y'; at: number; from: number; to: number }

/** axis 'x' measures horizontally from x = from to x = to, drawn at y = at; value in design pixels. */
export type Gap = { axis: 'x' | 'y'; from: number; to: number; at: number; value: number }

/** How near a line comes to another before it snaps to it. */
export const SNAP_THRESHOLD = 6

/** Lines closer than this are drawn as one. */
const SAME_LINE = 0.5

type Axis = Guide['axis']

const startOf = (rect: Rect, axis: Axis) => (axis === 'x' ? rect.left : rect.top)
const sizeOf = (rect: Rect, axis: Axis) => (axis === 'x' ? rect.width : rect.height)
const endOf = (rect: Rect, axis: Axis) => startOf(rect, axis) + sizeOf(rect, axis)
const across = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x')

/** The start, centre and end of a rect along one axis. */
const linesOf = (rect: Rect, axis: Axis) => [startOf(rect, axis), startOf(rect, axis) + sizeOf(rect, axis) / 2, endOf(rect, axis)]

/** The shortest way from one of `lines` to a target's line within the threshold, 0 when none is that near. */
function correction(lines: readonly number[], targets: readonly Rect[], axis: Axis, threshold: number) {
  let best: number | null = null
  for (const target of targets) {
    for (const targetLine of linesOf(target, axis)) {
      for (const line of lines) {
        const diff = targetLine - line
        if (Math.abs(diff) <= threshold && (best === null || Math.abs(diff) < Math.abs(best))) best = diff
      }
    }
  }
  return best ?? 0
}

/** One guide for each target line that one of `lines` lies on, spanning the moving rect and the targets that share it. */
function guidesOn(axis: Axis, lines: readonly number[], moving: Rect, targets: readonly Rect[]) {
  const guides: Guide[] = []
  const other = across(axis)
  for (const target of targets) {
    for (const at of linesOf(target, axis)) {
      if (!lines.some((line) => Math.abs(line - at) < SAME_LINE)) continue
      const from = Math.min(startOf(moving, other), startOf(target, other))
      const to = Math.max(endOf(moving, other), endOf(target, other))
      const held = guides.find((guide) => Math.abs(guide.at - at) < SAME_LINE)
      if (held === undefined) guides.push({ axis, at, from, to })
      else {
        held.from = Math.min(held.from, from)
        held.to = Math.max(held.to, to)
      }
    }
  }
  return guides
}

/** How far to shift a dragged rect so its edges or centre line up with a target's, and the lines to draw once shifted. */
export function snapMove(moving: Rect, targets: readonly Rect[], threshold = SNAP_THRESHOLD) {
  const dx = correction(linesOf(moving, 'x'), targets, 'x', threshold)
  const dy = correction(linesOf(moving, 'y'), targets, 'y', threshold)
  const snapped = { ...moving, left: moving.left + dx, top: moving.top + dy }
  const guides = [...guidesOn('x', linesOf(snapped, 'x'), snapped, targets), ...guidesOn('y', linesOf(snapped, 'y'), snapped, targets)]
  return { dx, dy, guides }
}

/** One axis of a resize: the dragged edge snaps, the opposite one stays, and the side keeps at least one pixel. */
function resizeSide(moving: Rect, axis: Axis, atStart: boolean, targets: readonly Rect[], threshold: number) {
  const start = startOf(moving, axis)
  const end = endOf(moving, axis)
  const diff = correction([atStart ? start : end], targets, axis, threshold)
  if (!atStart) return { start, size: Math.max(1, end + diff - start) }
  const size = Math.max(1, end - start - diff)
  return { start: end - size, size }
}

/**
 * The rect of a resize with its dragged edges snapped to a target's edges or centre. `edges`
 * names the edge being dragged on each axis, null for an axis the drag leaves alone.
 */
export function snapResize(moving: Rect, edges: { x: 'left' | 'right' | null; y: 'top' | 'bottom' | null }, targets: readonly Rect[], threshold = SNAP_THRESHOLD) {
  const horizontal = edges.x === null ? null : resizeSide(moving, 'x', edges.x === 'left', targets, threshold)
  const vertical = edges.y === null ? null : resizeSide(moving, 'y', edges.y === 'top', targets, threshold)
  const rect: Rect = {
    left: horizontal?.start ?? moving.left,
    top: vertical?.start ?? moving.top,
    width: horizontal?.size ?? moving.width,
    height: vertical?.size ?? moving.height,
  }
  const guides = [
    ...(edges.x === null ? [] : guidesOn('x', [edges.x === 'left' ? rect.left : rect.left + rect.width], rect, targets)),
    ...(edges.y === null ? [] : guidesOn('y', [edges.y === 'top' ? rect.top : rect.top + rect.height], rect, targets)),
  ]
  return { rect, guides }
}

/** The gap on one side: to the nearest target there that overlaps on the other axis, else to the container's edge. */
function gapBeside(moving: Rect, axis: Axis, before: boolean, targets: readonly Rect[], container: Rect | null) {
  const other = across(axis)
  const edge = before ? startOf(moving, axis) : endOf(moving, axis)
  const facing = (target: Rect) => (before ? endOf(target, axis) : startOf(target, axis))
  let nearest: { line: number; at: number } | null = null
  for (const target of targets) {
    const line = facing(target)
    if (before ? line > edge : line < edge) continue
    const from = Math.max(startOf(moving, other), startOf(target, other))
    const to = Math.min(endOf(moving, other), endOf(target, other))
    if (to <= from) continue
    if (nearest === null || Math.abs(edge - line) < Math.abs(edge - nearest.line)) nearest = { line, at: (from + to) / 2 }
  }
  if (nearest === null) {
    const holds = container !== null && (['x', 'y'] as const).every((side) => startOf(container, side) <= startOf(moving, side) && endOf(container, side) >= endOf(moving, side))
    if (!holds) return null
    nearest = { line: before ? startOf(container, axis) : endOf(container, axis), at: startOf(moving, other) + sizeOf(moving, other) / 2 }
  }
  return before ? { axis, from: nearest.line, to: edge, at: nearest.at } : { axis, from: edge, to: nearest.line, at: nearest.at }
}

/**
 * The distances from a rect to what is around it, in the order left, right, top, bottom.
 * `container` is the inner edge of what holds the rect and `scale` the screen pixels in one design pixel.
 */
export function gapsAround(moving: Rect, targets: readonly Rect[], container: Rect | null, scale: number) {
  const gaps: Gap[] = []
  for (const axis of ['x', 'y'] as const) {
    for (const before of [true, false]) {
      const gap = gapBeside(moving, axis, before, targets, container)
      if (gap !== null && gap.to > gap.from) gaps.push({ ...gap, value: Math.round((gap.to - gap.from) / scale) })
    }
  }
  return gaps
}

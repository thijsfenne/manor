import { along, type Head, type HeadPart, type Pair } from '@manor/client-runtime/busy-face'
import type { GesturePlan, Pair as Point } from '@manor/client-runtime/face-gesture'

/**
 * How a face stands on something drawn under it, such as the name's pill in a DM's header.
 *
 * No two heads end alike: a capsule stops twenty units above a round head, a heart ends in
 * a point, a star on two legs, and the foot of an organic head moves nine units with the
 * name it is seeded from. So the place to stand is measured off the outline that is drawn,
 * and nothing has to be kept per shape.
 *
 * Everything here is in the face's own units, a hundred to its slot.
 */

/** Half the strip under the middle of the face that is judged. */
const STRIP = 22
/** The depth a face lies over the edge on average across that strip, so a point goes deeper than a flat base. */
const COVER = 4.4
/** The deepest a foot goes at rest. */
const DEEPEST = 7.5
/** While she moves, the lowest point of her stays at least this far over the edge and at most that far. */
const LEAST = 2
const MOST = 9

/** Where a face stands, and how far its lowest point may leave that place while it moves. */
export interface Foot {
  /** The height in the slot that belongs on the edge. */
  seam: number
  up: number
  down: number
}

/** The lowest point of a set of closed outlines at `x`; nothing where no outline passes. */
function lowestAt(outlines: readonly (readonly Pair[])[], x: number) {
  let low = -Infinity
  for (const points of outlines) {
    points.forEach(([x0, y0], index) => {
      const [x1, y1] = points[(index + 1) % points.length]!
      if (Math.min(x0, x1) > x || Math.max(x0, x1) < x) return
      low = Math.max(low, x0 === x1 ? Math.max(y0, y1) : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0))
    })
  }
  return low
}

/** Where a head made of `parts` stands. Nothing for a head with no outline. */
export function footOf(parts: readonly HeadPart[]): Foot | undefined {
  const outlines = parts.map((part) => along(part, 180))
  const low = Math.max(...outlines.flat().map(([, y]) => y))
  if (!Number.isFinite(low)) return undefined
  const strip = Array.from({ length: 2 * STRIP + 1 }, (_, index) => lowestAt(outlines, 50 - STRIP + index))
  const cover = (depth: number) => strip.reduce((sum, y) => sum + Math.max(0, y - (low - depth)), 0) / strip.length
  // The cover only grows with the depth, so halving finds the depth that gives it.
  let [shallow, depth] = [0, DEEPEST]
  if (cover(depth) > COVER) {
    for (let i = 0; i < 20; i += 1) {
      const middle = (shallow + depth) / 2
      if (cover(middle) > COVER) depth = middle
      else shallow = middle
    }
  }
  return { seam: low - depth, up: depth - LEAST, down: MOST - depth }
}

/** How far a foot that wants to move `by` goes: the same at first, and ever less toward the end of its room. */
export function within(by: number, up: number, down: number) {
  'worklet'
  return by > 0 ? down * Math.tanh(by / down) : up * Math.tanh(by / up)
}

/** The points of a working head that can be its lowest, four numbers each: at the front view and at the top view, from the middle of the slot. */
export function soleOf(head: Head): number[] {
  const points = [
    ...head.core.map((from, index) => [from, head.ball[index]!] as const),
    ...head.extras.flatMap((extra) => extra.from.map((from, index) => [from, extra.to[index]!] as const)),
  ].map(([from, to]) => [from[0] - 50, from[1] - 50, to[0] - 50, to[1] - 50])
  const kept = new Set<number[]>()
  for (const top of [0, 0.5, 1]) {
    for (let lean = -60; lean <= 60; lean += 3) {
      const [cos, sin] = [Math.cos((lean * Math.PI) / 180), Math.sin((lean * Math.PI) / 180)]
      const height = ([x0, y0, x1, y1]: number[]) => (x0! + (x1! - x0!) * top) * sin + (y0! + (y1! - y0!) * top) * cos
      kept.add(points.reduce((low, point) => (height(point) > height(low) ? point : low)))
    }
  }
  return [...kept].flat()
}

/** The lowest point of a sole, from the middle of the slot, as a view places it: `y` in face units, `lean` in degrees. */
export function lowestOf(sole: readonly number[], top: number, y: number, lean: number, scale: number) {
  'worklet'
  const turn = (lean * Math.PI) / 180
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
  let low = -Infinity
  for (let at = 0; at < sole.length; at += 4) {
    const x = sole[at]! + (sole[at + 2]! - sole[at]!) * top
    const down = sole[at + 1]! + (sole[at + 3]! - sole[at + 1]!) * top
    low = Math.max(low, x * sin + down * cos)
  }
  return y + low * scale
}

/**
 * A body gesture for a face that stands: it turns and draws in about its foot instead of
 * its middle, which would lift it, and its hops stay within the foot's room.
 */
export function standing(plan: GesturePlan, sole: Point, foot: Foot): GesturePlan {
  return { ...plan, foot: sole, middle: sole, fig: plan.fig.map((key) => ({ ...key, y: within(key.y, foot.up, foot.down) })) }
}

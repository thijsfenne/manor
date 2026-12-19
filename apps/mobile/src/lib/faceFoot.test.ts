import { blobatar } from '@manor/blobatar'
import { BLOB_FACE_TRAITS, BLOB_SHAPES } from '@manor/client-runtime/blob-shapes'
import { MOVE_IDS, figure, measure, moveInfo, poseAt, type HeadPart, type Pair } from '@manor/client-runtime/busy-face'
import { frameOf, plan, type GestureId } from '@manor/client-runtime/face-gesture'
import { describe, expect, it } from 'vitest'

import { footOf, lowestOf, soleOf, standing, within } from './faceFoot'

/** A face's slot in the DM's header, in points a box unit. */
const UNIT = 0.8
/** The words on the pill start at least this far under its edge, in points, accents aside. */
const WORDS = 7.2

const NAMES = ['Manor', 'Smith', 'Jeeves', 'Wren', 'Marlow', 'Sage', 'Argus', 'Max']

/** The head's own shapes and eyes, out of the library's markup. */
function partsOf(name: string, shape: string) {
  const markup = blobatar(name, { traits: BLOB_FACE_TRAITS, shape })
  const [head = '', eyes = ''] = [...markup.matchAll(/<g fill="[^"]+">(.*?)<\/g>/g)].map((group) => group[1] ?? '')
  const parts: HeadPart[] = [...head.matchAll(/<(?:path d="([^"]+)"|circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.-]+)")/g)].map(
    (match) => match[1] ?? { cx: Number(match[2]), cy: Number(match[3]), r: Number(match[4]) },
  )
  return { parts, eyes: [...eyes.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]!) }
}

const pointsOf = (parts: readonly HeadPart[]) => {
  const head = measure(parts, partsOf('Manor', 'round').eyes)!
  return [...head.core, ...head.extras.flatMap((extra) => extra.from)]
}

describe('a face standing on the name pill', () => {
  it('lies a few points over the edge and clear of the words, for every shape and name', () => {
    for (const { id } of BLOB_SHAPES) {
      for (const name of NAMES) {
        const { parts } = partsOf(name, id)
        const foot = footOf(parts)
        const low = Math.max(...pointsOf(parts).map(([, y]) => y))
        const over = (low - (foot?.seam ?? Number.NaN)) * UNIT

        expect(over, `${id} on ${name}`).toBeGreaterThan(3)
        expect(over, `${id} on ${name}`).toBeLessThanOrEqual(6.1)
      }
    }
  })

  it('sends a point deeper than a flat base, so both look as far over the edge', () => {
    const over = (parts: readonly HeadPart[], low: number) => low - footOf(parts)!.seam
    const box = over(['M20 20L80 20L80 80L20 80Z'], 80)
    const round = over([{ cx: 50, cy: 50, r: 40 }], 90)
    const point = over(['M20 20L80 20L50 90Z'], 90)

    expect(box).toBeLessThan(round)
    expect(round).toBeLessThan(point)
  })

  it('has nowhere to stand without an outline', () => {
    expect(footOf([])).toBeUndefined()
  })

  it('never lifts off the pill nor reaches the words in any move of the loop', () => {
    for (const { id } of BLOB_SHAPES) {
      const { parts, eyes } = partsOf('Manor', id)
      const head = measure(parts, eyes)!
      const foot = footOf(parts)!
      const sole = soleOf(head)
      const rest = lowestOf(sole, 0, 0, 0, 1)
      for (const move of MOVE_IDS) {
        for (let t = 0; t <= moveInfo(move).seconds; t += 1 / 15) {
          const { fit, y, lean, scale, top } = figure(head, poseAt(move, t))
          // The body's place as `placeAt` gives it to the view.
          const [dx, dy] = [head.c[0] - 50, head.c[1] - 50]
          const turn = (lean * Math.PI) / 180
          const [cos, sin] = [Math.cos(turn) * fit * scale, Math.sin(turn) * fit * scale]
          const down = fit * (dy + y) - (dx * sin + dy * cos)
          const by = lowestOf(sole, top, down, lean, fit * scale) - rest
          const moved = down + within(by, foot.up, foot.down) - by
          // Read off the whole outline, not off the sole that the correction itself uses.
          const drawn = (from: Pair, to: Pair) => (from[0] + (to[0] - from[0]) * top - 50) * sin + (from[1] + (to[1] - from[1]) * top - 50) * cos
          const low = Math.max(
            ...head.core.map((from, index) => drawn(from, head.ball[index]!)),
            ...head.extras.flatMap((extra) => extra.from.map((from, index) => drawn(from, extra.to[index]!))),
          )
          const over = (50 + moved + low - foot.seam) * UNIT

          expect(over, `${id}, ${move} at ${t.toFixed(2)}`).toBeGreaterThan(1)
          expect(over, `${id}, ${move} at ${t.toFixed(2)}`).toBeLessThanOrEqual(WORDS + 0.2)
        }
      }
    }
  })

  it('keeps its foot in place through the gestures of waiting and asking', () => {
    for (const { id } of BLOB_SHAPES) {
      const { parts } = partsOf('Manor', id)
      const frame = frameOf(pointsOf(parts))
      const foot = footOf(parts)!
      for (const gesture of ['sink', 'bounce'] satisfies GestureId[]) {
        const stands = standing(plan(gesture, frame), frame.foot, foot)

        expect(stands.foot).toEqual(stands.middle)
        for (const key of stands.fig) {
          const over = (frame.foot[1] + key.y - foot.seam) * UNIT
          expect(over, `${id}, ${gesture}`).toBeGreaterThan(1)
          expect(over, `${id}, ${gesture}`).toBeLessThanOrEqual(WORDS)
        }
      }
    }
  })
})

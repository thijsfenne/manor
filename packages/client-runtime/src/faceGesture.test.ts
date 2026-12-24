import { blobatar, edgePath, finishOf, tonesOf, depthOf, type Edge } from '@manor/blobatar'
import { describe, expect, it } from 'vitest'
import { MOVE_IDS, figure, measure, moveInfo, poseAt } from './busyFace'
import { BLOB_FACE_TRAITS, BLOB_SHAPES } from './blobShapes'
import { GESTURES, fit, frameOf, margin, outlinePoints, plan, type Gesture, type GestureId } from './faceGesture'

/** The head's parts out of the library's own markup, the way a client finds them. */
function frame(name: string, shape: string) {
  const markup = blobatar(name, { traits: BLOB_FACE_TRAITS, shape })
  const head = markup.slice(markup.indexOf('<g fill='), markup.lastIndexOf('<g fill='))
  const paths = [...head.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]!)
  const circles = [...head.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.-]+)"/g)].map((match) => ({ cx: Number(match[1]), cy: Number(match[2]), r: Number(match[3]) }))
  return frameOf(outlinePoints(paths, circles))
}

const ids = Object.keys(GESTURES) as GestureId[]
const names = Array.from({ length: 8 }, (_, index) => `persona ${index}`)
const allFaces = BLOB_SHAPES.flatMap(({ id: shape }) => names.map((name) => ({ shape, face: frame(name, shape) })))

// The sweeps over every silhouette take seconds, and several times that on a busy machine.
const SWEEP_TIMEOUT_MS = 30_000

describe('a body gesture', () => {
  it('keeps every silhouette inside its slot, at or near full size', () => {
    for (const { shape, face } of allFaces) {
      expect(face.pts.length).toBeGreaterThan(8)
      for (const id of ids) {
        const gesture: Gesture = GESTURES[id]
        const fitted = fit(face, gesture)
        expect(margin(face, gesture, fitted), `${id} on ${shape}`).toBeGreaterThanOrEqual(1)
        // Room is found by drawing in first. Only a jump on the largest bodies plays smaller.
        expect(fitted.amount, `${id} on ${shape}`).toBeGreaterThanOrEqual(id === 'bounce' ? 0.6 : 1)
        expect(fitted.drawIn).toBeGreaterThanOrEqual(0.8)
      }
    }
  }, SWEEP_TIMEOUT_MS)

  it('keeps every hair of a fluffy face inside its slot, in a gesture and in the working loop', () => {
    const head = '#4a7bd0'
    for (const { id: shape } of BLOB_SHAPES) {
      const [drawn = '', eyes = ''] = [...blobatar('Wren', { traits: BLOB_FACE_TRAITS, shape }).matchAll(/<g fill="[^"]+">(.*?)<\/g>/g)].map((group) => group[1] ?? '')
      const parts = [...drawn.matchAll(/<(?:path d="([^"]+)"|circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.-]+)")/g)]
        .map((match) => match[1] ?? { cx: Number(match[2]), cy: Number(match[3]), r: Number(match[4]) })
      const outline = outlinePoints(parts.filter((part) => typeof part === 'string'), parts.filter((part) => typeof part !== 'string'))
      for (const size of [20, 36, 96]) {
        const { under, reach } = finishOf('fluffy', tonesOf('fluffy', head), depthOf(head), size)
        const hairs = outlinePoints(under.map(({ draw }) => edgePath(draw as Edge, parts)), [])
        const face = frameOf(outline, reach)
        for (const id of ids) expect(margin({ ...face, pts: hairs }, GESTURES[id], fit(face, GESTURES[id])), `${id} on ${shape} at ${size}`).toBeGreaterThanOrEqual(0)

        const working = measure(parts, [...eyes.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]!), reach)!
        const [cx, cy] = working.c
        let least = Infinity
        for (const id of MOVE_IDS) for (let t = 0; t < moveInfo(id).seconds; t += 0.1) {
          const pose = poseAt(id, t)
          // The top view has an outline of its own, and hairs that are drawn for it.
          if (pose.top > 0) continue
          const drawn = figure(working, pose)
          const [cos, sin] = [Math.cos, Math.sin].map((of) => of((drawn.lean * Math.PI) / 180) * drawn.scale) as [number, number]
          for (const [x, y] of hairs) {
            const across = drawn.fit * (cx + drawn.x - 50 + (x - cx) * cos - (y - cy) * sin)
            const down = drawn.fit * (cy + drawn.y - 50 + (x - cx) * sin + (y - cy) * cos)
            least = Math.min(least, 50 - Math.abs(across), 50 - Math.abs(down))
          }
        }
        expect(least, `work on ${shape} at ${size}`).toBeGreaterThanOrEqual(0)
      }
    }
  }, SWEEP_TIMEOUT_MS)

  it('would clip a tight body that did not draw in', () => {
    const tight = allFaces.map(({ face }) => face).filter((face) => fit(face, GESTURES.bounce).drawIn < 1)
    expect(tight.length).toBeGreaterThan(0)
    for (const face of tight) expect(margin(face, GESTURES.bounce, { amount: 1, drawIn: 1 })).toBeLessThan(1)
  })

  it('starts and ends each loop on the same key, so it repeats without a jump', () => {
    for (const id of ids) {
      const gesture: Gesture = GESTURES[id]
      if (gesture.fig) expect(gesture.fig.at(-1)![1], id).toEqual(gesture.fig[0]![1])
      // A full turn reads the same as none.
      if (gesture.rot) expect((gesture.rot.at(-1)![1] - gesture.rot[0]![1]) % 360, id).toBe(0)
    }
  })

  it('hands a client keys it can play as they are', () => {
    const face = frame('Wren', 'triangle')
    const shake = plan('shake', face)
    expect(shake.rot.map((key) => key.degrees)).toEqual([0, 4, -4, 3, -3, 1.5, 0, 0])
    expect(shake.fig.map((key) => key.offset)).toEqual(shake.rot.map((key) => key.offset))
    // A gesture that never turns still hands over a level turn, so a client plays every track.
    expect(plan('nod', face).rot.every((key) => key.degrees === 0)).toBe(true)
  })
})

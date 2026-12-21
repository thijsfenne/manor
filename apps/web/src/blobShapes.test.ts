import { _layout, blobatar } from '@manor/blobatar'
import { inside } from '@manor/client-runtime/busy-face'
import { outlinePoints } from '@manor/client-runtime/face-gesture'
import { describe, expect, it } from 'vitest'
import { BLOB_FACE_TRAITS, BLOB_SHAPES, WORKING_GAZE, blobShapeOf } from './blobShapes'

/** What the library actually built at this trait position. */
const shapeAt = (trait: number) => _layout('any name', { traits: { shape: trait } }).shape

const banded = BLOB_SHAPES.filter((shape) => shape.from !== undefined)

describe('blobatar shapes', () => {
  it('rests the eyes as a level, matched pair of upright pills on the middle of every silhouette', () => {
    for (const shape of BLOB_SHAPES) {
      for (const name of ['Jeeves', 'Smith', 'Wren']) {
        const { face, eyes: [left, right] } = _layout(name, { traits: BLOB_FACE_TRAITS, shape: shape.id })
        const at = `${shape.id} on ${name}`

        expect(((left?.cx ?? 0) + (right?.cx ?? 0)) / 2, at).toBeCloseTo(face.cx)
        expect(right?.cy, at).toBe(left?.cy)
        expect(right?.rx, at).toBeCloseTo(left?.rx ?? 0)
        expect(right?.ry, at).toBeCloseTo(left?.ry ?? 0)
        expect([left?.rot, right?.rot], at).toEqual([0, 0])
        expect((left?.ry ?? 0) / (left?.rx ?? 1), at).toBeCloseTo(2.05)
        // As much room between them as makes them read as two.
        expect(((right?.cx ?? 0) - (left?.cx ?? 0)) / (left?.rx ?? 1), at).toBeCloseTo(3.7)
      }
    }
  })

  it('gives two faces of one silhouette the same eyes, whatever their names', () => {
    const names = Array.from({ length: 40 }, (_, index) => `agent${index}`)
    for (const shape of BLOB_SHAPES) {
      for (const still of [{}, WORKING_GAZE]) {
        const eyes = names.map((name) => {
          const { body, eyes } = _layout(name, { traits: { ...BLOB_FACE_TRAITS, ...still }, shape: shape.id })
          // The head may still stand a little to one side, and its eyes with it.
          return eyes.map(({ cx, ...eye }) => ({ ...eye, along: Number((cx - body.cx).toFixed(6)) }))
        })
        for (const pair of eyes) expect(pair, shape.id).toEqual(eyes[0])
      }
    }
    // The height itself, on the commonest head: a fifth of its radius above its middle.
    const { body, eyes: [eye] } = _layout('Smith', { traits: BLOB_FACE_TRAITS, shape: 'round' })
    expect((body.cy - (eye?.cy ?? 0)) / body.rx).toBeCloseTo(0.2, 2)
  })

  it('sizes every silhouette to look as big as the others', () => {
    // A circle fills more of its box than a triangle, so equal widths do not look equal.
    // The measure weighs the ink's area against its bounding box, three to two. The droplet
    // is the one left smaller: its point already comes as close to the edge of the slot as a
    // turn and a bob allow.
    const looks = BLOB_SHAPES.filter((shape) => shape.id !== 'droplet').map((shape) => {
      const head = blobatar('Smith', { traits: BLOB_FACE_TRAITS, shape: shape.id }).split('<g fill=')[1] ?? ''
      const outlines = [...head.matchAll(/<path d="([^"]+)"/g)].map(([, d]) => outlinePoints([d ?? ''], []))
      const circles = [...head.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map((match) => match.slice(1).map(Number))
      let [area, left, right, top, bottom] = [0, 100, 0, 100, 0]
      for (let y = 0.25; y < 100; y += 0.5) {
        for (let x = 0.25; x < 100; x += 0.5) {
          const ink = outlines.some((outline) => inside(outline, [x, y])) || circles.some(([cx = 0, cy = 0, r = 0]) => Math.hypot(x - cx, y - cy) <= r)
          if (!ink) continue
          area += 0.25
          ;[left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)]
        }
      }
      return Math.sqrt(area) ** 0.6 * Math.sqrt((right - left) * (bottom - top)) ** 0.4
    })
    expect(Math.max(...looks) / Math.min(...looks)).toBeLessThan(1.06)
  })

  it('draws every eye with straight sides and fully round ends', () => {
    for (const shape of BLOB_SHAPES) {
      const options = { traits: BLOB_FACE_TRAITS, shape: shape.id }
      const eyes = _layout('Smith', options).eyes
      const drawn = [...(blobatar('Smith', options).split('<g fill=').at(-1) ?? '').matchAll(/<path d="([^"]+)"/g)]
      expect(drawn, shape.id).toHaveLength(2)
      drawn.forEach(([, d], index) => {
        const { cx, cy, rx, ry } = eyes[index]!
        for (const [x, y] of outlinePoints([d ?? ''], [])) {
          // Every point lies one radius from the line between the middles of the two ends.
          const past = Math.max(Math.abs(y - cy) - (ry - rx), 0)
          expect(Math.abs(Math.hypot(x - cx, past) - rx), `${shape.id} at ${x} ${y}`).toBeLessThan(0.03)
        }
      })
    }
  })

  it('draws the round head as a true circle, with and without the shared proportions', () => {
    for (const name of ['Jeeves', 'Smith', 'Wren']) {
      for (const traits of [BLOB_FACE_TRAITS, undefined]) {
        const options = { shape: 'round', ...(traits === undefined ? {} : { traits }) }
        const { cx, cy } = _layout(name, options).body
        const outline = outlinePoints([blobatar(name, options).match(/<path d="([^"]+)"/)?.[1] ?? ''], [])
        const radii = outline.map(([x, y]) => Math.hypot(x - cx, y - cy))

        expect(outline.length).toBeGreaterThan(8)
        expect(Math.max(...radii) - Math.min(...radii), name).toBeLessThan(0.05)
      }
    }
  })

  it('seats the eyes of a triangle on its axis, a little above its middle', () => {
    for (const name of ['Jeeves', 'Smith', 'Wren']) {
      const { body, eyes: [left, right] } = _layout(name, { traits: BLOB_FACE_TRAITS, shape: 'triangle' })
      // Where the drawn outline starts and ends, measured off its path.
      const ys = outlinePoints([blobatar(name, { traits: BLOB_FACE_TRAITS, shape: 'triangle' }).match(/<path d="([^"]+)"/)?.[1] ?? ''], []).map(([, y]) => y)
      const [top, bottom] = [Math.min(...ys), Math.max(...ys)]

      expect(((left?.cx ?? 0) + (right?.cx ?? 0)) / 2).toBeCloseTo(body.cx)
      expect(((left?.cy ?? 0) - top) / (bottom - top)).toBeCloseTo(0.44, 2)

      // Still and working, the pair glances aside from that seat without leaving its height.
      const glance = _layout(name, { traits: { ...BLOB_FACE_TRAITS, ...WORKING_GAZE }, shape: 'triangle' }).eyes
      expect(((glance[0]?.cx ?? 0) + (glance[1]?.cx ?? 0)) / 2).toBeLessThan(body.cx - 1)
      expect(glance[0]?.cy).toBeCloseTo(left?.cy ?? 0)
    }
  })

  it('names every silhouette a name can come out as, and no more', () => {
    const built = new Set(Array.from({ length: 1001 }, (_, step) => shapeAt(step / 1000)))

    expect(new Set(banded.map((shape) => shape.id))).toEqual(built)
  })

  it('draws every silhouette by name, the chosen-only ones included', () => {
    for (const shape of BLOB_SHAPES) expect(_layout('any name', { shape: shape.id }).shape).toBe(shape.id)
    // A name this build does not know draws the seeded shape.
    expect(_layout('Smith', { shape: 'rhombus' }).shape).toBe(_layout('Smith', {}).shape)
  })

  // The bands are the whole contract with the library: a retuned one moves a persona
  // to a neighbouring silhouette without anything failing to compile.
  it('starts every band where the library starts it', () => {
    for (const [index, shape] of banded.entries()) {
      const from = shape.from ?? 0
      expect(shapeAt(from)).toBe(shape.id)
      if (index > 0) expect(shapeAt(from - 0.001)).not.toBe(shape.id)
    }
  })

  // Read off the library's own hash rather than by rendering, so this is the pair
  // that has to be held together.
  it('reads the same silhouette off a name as the library draws', () => {
    for (let seed = 0; seed < 200; seed += 1) {
      const name = `Agent ${seed}`
      expect(blobShapeOf(name)?.id).toBe(_layout(name, {}).shape)
    }
  })

  // A working face clips its moving eyes to the core path alone, so eyes outside it
  // would be cut off mid-loop while the head around them still shows.
  it('keeps the eyes inside the core path of every silhouette', () => {
    for (const shape of BLOB_SHAPES) {
      for (const name of ['Jeeves', 'Smith', 'Wren']) {
        const markup = blobatar(name, { traits: BLOB_FACE_TRAITS, shape: shape.id })
        const [head = '', eyes = ''] = [...markup.matchAll(/<g fill="[^"]+">(.*?)<\/g>/g)].map((group) => group[1] ?? '')
        const paths = (group: string) => [...group.matchAll(/<path d="([^"]+)"/g)].map((path) => path[1] ?? '')
        const outline = outlinePoints(paths(head).slice(-1), [])
        const eyePoints = outlinePoints(paths(eyes), [])
        expect(eyePoints.length).toBeGreaterThan(0)
        for (const point of eyePoints) expect(inside(outline, point), `${shape.id} on ${name}`).toBe(true)
      }
    }
  })

  it('lets a chosen silhouette win over the seeded one', () => {
    expect(blobShapeOf('Smith', 'triangle')?.id).toBe('triangle')
    expect(blobShapeOf('Smith')?.id).toBe(_layout('Smith', {}).shape)
    // A shape saved by a build that knew more shapes than this one.
    expect(blobShapeOf('Smith', 'rhombus')?.id).toBe(_layout('Smith', {}).shape)
  })

  // The triangle is drawn centred now, so no silhouette needs to drop down to a name.
  it('draws every silhouette centred, so none needs a lift', () => {
    expect(BLOB_SHAPES.filter((shape) => shape.lift !== undefined)).toEqual([])
  })
})

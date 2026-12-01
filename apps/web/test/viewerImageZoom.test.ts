import { describe, expect, it } from 'vitest'
import { clampView, doubleClickScale, FIT, panBy, zoomTo, type ZoomMeasure } from '../src/components/agents/imageZoom'

/** A 4000×2000 picture fitted into a 1000×800 stage, so its own size is 4× fit. */
const large: ZoomMeasure = { stage: { width: 1000, height: 800 }, picture: { width: 1000, height: 500 }, natural: { width: 4000, height: 2000 } }
/** A picture smaller than the stage, shown at its own size. */
const small: ZoomMeasure = { stage: { width: 1000, height: 800 }, picture: { width: 300, height: 200 }, natural: { width: 300, height: 200 } }

describe('zoomTo', () => {
  it('keeps the spot under the pointer in place', () => {
    const point = { x: 200, y: 100 }
    const first = zoomTo(FIT, 2, point, large)
    // The picture spot under the pointer, in fit pixels from the picture's centre.
    const spot = (view: typeof first) => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale })
    expect(spot(first)).toEqual(spot(FIT))
    expect(spot(zoomTo(first, 3.5, point, large))).toEqual(spot(FIT))
  })

  it('stops at fit going out and at eight times the picture going in', () => {
    expect(zoomTo(zoomTo(FIT, 3, { x: 300, y: 0 }, large), 0.2, { x: -100, y: 50 }, large)).toEqual(FIT)
    expect(zoomTo(FIT, 1_000, { x: 0, y: 0 }, large).scale).toBe(32)
    expect(zoomTo(FIT, 1_000, { x: 0, y: 0 }, small).scale).toBe(8)
  })

  it('snaps a rounding leftover back to fit', () => {
    expect(zoomTo(zoomTo(FIT, 1.25, { x: 0, y: 0 }, large), 1.25 * (1 / 1.25) + 1e-9, { x: 40, y: 0 }, large)).toEqual(FIT)
  })
})

describe('clampView', () => {
  it('never pulls a picture edge inside the stage, and centres an axis that fits', () => {
    // At 1.5× the picture is 1500×750: 250 of room sideways, none up or down.
    expect(clampView({ scale: 1.5, x: 900, y: 300 }, large)).toEqual({ scale: 1.5, x: 250, y: 0 })
    expect(clampView({ scale: 1.5, x: -900, y: -300 }, large)).toEqual({ scale: 1.5, x: -250, y: 0 })
  })

  it('pulls the picture back when the stage grows', () => {
    const wider: ZoomMeasure = { ...large, stage: { width: 1400, height: 800 } }
    expect(clampView({ scale: 1.5, x: 250, y: 0 }, wider).x).toBe(50)
  })
})

describe('panBy', () => {
  it('moves a zoomed picture within its room', () => {
    expect(panBy({ scale: 2, x: 0, y: 0 }, -120, 60, large)).toEqual({ scale: 2, x: -120, y: 60 })
    expect(panBy({ scale: 2, x: 0, y: 0 }, -9_000, 9_000, large)).toEqual({ scale: 2, x: -500, y: 100 })
  })

  it('hands back the same view when nothing can move, as at fit', () => {
    expect(panBy(FIT, 80, 80, large)).toBe(FIT)
  })
})

describe('doubleClickScale', () => {
  it('goes to the picture’s own size, or twice it when fit already shows that', () => {
    expect(doubleClickScale(large)).toBe(4)
    expect(doubleClickScale(small)).toBe(2)
    const barelyShrunk: ZoomMeasure = { ...large, picture: { width: 992, height: 496 }, natural: { width: 1000, height: 500 } }
    expect(zoomTo(FIT, doubleClickScale(barelyShrunk), { x: 0, y: 0 }, barelyShrunk).scale).toBeCloseTo(1000 / 992)
  })
})

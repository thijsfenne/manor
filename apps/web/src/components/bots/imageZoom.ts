/** The maths of zooming and panning a picture on the viewer's stage. All sizes and points are CSS pixels. */

export interface Size {
  width: number
  height: number
}

/** `scale` is relative to fit (1 is fit). `x` and `y` move the picture's centre away from the stage's centre. */
export interface ZoomView {
  scale: number
  x: number
  y: number
}

export interface ZoomMeasure {
  /** The area the picture is clipped to. */
  stage: Size
  /** The picture as drawn at fit. */
  picture: Size
  /** The picture's own pixel size. */
  natural: Size
}

export const FIT: ZoomView = { scale: 1, x: 0, y: 0 }

/** The furthest zoom, as a multiple of the picture's own size. */
const MAX_NATURAL_SCALE = 8
/** A scale this close to fit is fit, so repeated steps out do not stop a hair above it. */
const FIT_SNAP = 1.001

/** The scale, relative to fit, at which one picture pixel takes one CSS pixel. */
export function naturalScale({ picture, natural }: ZoomMeasure): number {
  return natural.width / picture.width
}

function maxScale(measure: ZoomMeasure): number {
  return MAX_NATURAL_SCALE * naturalScale(measure)
}

/**
 * Keeps the scale in range and the picture on the stage: an axis smaller than the stage
 * stays centred, a larger one never pulls its edge inside the stage's edge.
 */
export function clampView(view: ZoomView, measure: ZoomMeasure): ZoomView {
  const scale = Math.min(maxScale(measure), view.scale)
  if (scale < FIT_SNAP) return FIT
  const bound = (value: number, picture: number, stage: number) => {
    const room = Math.max(0, (picture * scale - stage) / 2)
    return room === 0 ? 0 : Math.min(room, Math.max(-room, value))
  }
  return {
    scale,
    x: bound(view.x, measure.picture.width, measure.stage.width),
    y: bound(view.y, measure.picture.height, measure.stage.height),
  }
}

/** Zooms to `scale` while the spot under `point` (from the stage's centre) stays where it is. */
export function zoomTo(view: ZoomView, scale: number, point: { x: number; y: number }, measure: ZoomMeasure): ZoomView {
  const next = Math.min(maxScale(measure), Math.max(1, scale))
  const ratio = next / view.scale
  return clampView({ scale: next, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }, measure)
}

/** Moves the picture by `dx`, `dy`. Returns the same view when it cannot move. */
export function panBy(view: ZoomView, dx: number, dy: number, measure: ZoomMeasure): ZoomView {
  const next = clampView({ ...view, x: view.x + dx, y: view.y + dy }, measure)
  return next.x === view.x && next.y === view.y && next.scale === view.scale ? view : next
}

/** Where a double click on a fitted picture goes: its own size, or twice that when fit already shows it so. */
export function doubleClickScale(measure: ZoomMeasure): number {
  const own = naturalScale(measure)
  return own >= FIT_SNAP ? own : 2 * own
}

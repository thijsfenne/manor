import type { CanvasLayerTree } from './model'
import { parseLayerTree } from './parseLayerTree'

/**
 * A design is one file on an endless canvas that holds one or more frames, each a screen
 * with its own place, size, style and layer tree. Layer ids are unique within a frame; a
 * frame id is unique within the design.
 */
export const CANVAS_DESIGN_LIMITS = {
  frames: 40,
  /** How far from the origin a frame may sit, either way, in canvas pixels. */
  reach: 100_000,
  maxSide: 8000,
  titleChars: 80,
  /** One stored design as JSON text. */
  designBytes: 8 * 1024 * 1024,
  /** A frame's own style may hold an inline picture, which the layer style limit does not count. */
  frameStyleChars: 1024 * 1024,
  /** The room a new frame leaves beside the ones already there. */
  gap: 80,
} as const

/** Where a frame sits on its design's canvas and what it is called, without its layers. */
export type CanvasFramePlace = { id: string; title: string; x: number; y: number; width: number; height: number }

export type CanvasDesignFrame = CanvasFramePlace & { style: string; tree: CanvasLayerTree }

/** A design's canvas colour behind its frames, `#rrggbb`; a design without one shows the app's own canvas. */
export const DESIGN_BACKGROUND = /^#[0-9a-f]{6}$/i

/** The canvas colour Add canvas colour starts on: a light grey that sets white frames apart. */
export const NEW_DESIGN_BACKGROUND = '#f5f5f5'

export type CanvasDesignBody = { frames: readonly CanvasDesignFrame[]; background?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** Checks one frame's place; throws with the reason. */
export function parseFramePlace(value: unknown, at = 'A frame'): CanvasFramePlace {
  if (!isRecord(value)) throw new Error(`${at} is not an object.`)
  const { id, title, x, y, width, height } = value
  if (typeof id !== 'string' || id === '' || id.length > 200) throw new Error(`${at} has no id.`)
  if (typeof title !== 'string' || title.length > CANVAS_DESIGN_LIMITS.titleChars) throw new Error(`Frame ${id} has no title of at most ${CANVAS_DESIGN_LIMITS.titleChars} characters.`)
  const { reach, maxSide } = CANVAS_DESIGN_LIMITS
  if (!whole(x, -reach, reach) || !whole(y, -reach, reach)) throw new Error(`Frame ${id} sits outside the canvas.`)
  if (!whole(width, 1, maxSide) || !whole(height, 1, maxSide)) throw new Error(`Frame ${id} is not between 1 and ${maxSide} pixels on each side.`)
  return { id, title, x, y, width, height }
}

/**
 * Checks a design body that did not come from this module, such as a stored revision or a
 * hand edit, and returns a copy with only the known fields. Throws with the reason when a
 * frame does not read, two frames share an id, or the design passes its limits.
 */
export function parseDesignBody(value: unknown): CanvasDesignBody {
  if (!isRecord(value) || !Array.isArray(value.frames)) throw new Error('The design holds no list of frames.')
  if (value.frames.length === 0) throw new Error('A design holds at least one frame.')
  if (value.frames.length > CANVAS_DESIGN_LIMITS.frames) throw new Error(`A design holds at most ${CANVAS_DESIGN_LIMITS.frames} frames.`)
  const ids = new Set<string>()
  const frames = value.frames.map((raw: unknown, index) => {
    const place = parseFramePlace(raw, `Frame ${index + 1}`)
    if (ids.has(place.id)) throw new Error(`Two frames share the id ${place.id}.`)
    ids.add(place.id)
    const { style, tree } = raw as Record<string, unknown>
    if (typeof style !== 'string' || style.length > CANVAS_DESIGN_LIMITS.frameStyleChars) throw new Error(`Frame ${place.id} has no style.`)
    return { ...place, style, tree: parseLayerTree(tree) }
  })
  const { background } = value
  if (background != null && (typeof background !== 'string' || !DESIGN_BACKGROUND.test(background))) throw new Error('The design background is not a #rrggbb colour.')
  const body: CanvasDesignBody = typeof background === 'string' ? { frames, background: background.toLowerCase() } : { frames }
  if (new TextEncoder().encode(JSON.stringify(body)).length > CANVAS_DESIGN_LIMITS.designBytes) throw new Error(`The design is larger than ${CANVAS_DESIGN_LIMITS.designBytes} bytes.`)
  return body
}

/** The places of a design's frames, which the lists carry without the layers. */
export const framePlaces = (body: CanvasDesignBody): CanvasFramePlace[] =>
  body.frames.map(({ id, title, x, y, width, height }) => ({ id, title, x, y, width, height }))

/** The box around every frame, or null for none. */
export function designBounds(frames: readonly Pick<CanvasFramePlace, 'x' | 'y' | 'width' | 'height'>[]) {
  if (frames.length === 0) return null
  const left = Math.min(...frames.map((frame) => frame.x))
  const top = Math.min(...frames.map((frame) => frame.y))
  const right = Math.max(...frames.map((frame) => frame.x + frame.width))
  const bottom = Math.max(...frames.map((frame) => frame.y + frame.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Where a new frame goes when nothing names its place: to the right of the others, level with the top one. */
export function nextFramePlace(frames: readonly Pick<CanvasFramePlace, 'x' | 'y' | 'width' | 'height'>[]) {
  const bounds = designBounds(frames)
  if (bounds === null) return { x: 0, y: 0 }
  return { x: Math.min(CANVAS_DESIGN_LIMITS.reach - 1, bounds.x + bounds.width + CANVAS_DESIGN_LIMITS.gap), y: bounds.y }
}

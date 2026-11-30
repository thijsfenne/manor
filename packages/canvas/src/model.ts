/**
 * The stored form of a design frame. An agent sends HTML once; from then on a frame is
 * this forest of layers, each with an id that stays the same for the life of the layer.
 * Edits, selection and comments address a layer by that id, and the renderer builds the
 * page from these layers alone, so no HTML string is ever parsed in the app's own page.
 */
export const CANVAS_LIMITS = {
  layers: 3000,
  depth: 64,
  sourceBytes: 256 * 1024,
  textChars: 20_000,
  styleChars: 8000,
  /** One stored tree as JSON text. */
  treeBytes: 1024 * 1024,
} as const

export type CanvasElementLayer = {
  id: string
  kind: 'element'
  /** Lower case for HTML; SVG tags keep their own case. Always on the allowlist. */
  tag: string
  /** Already sanitized: only allowlisted names, `style` as checked declarations. */
  attrs: Readonly<Record<string, string>>
  children: readonly string[]
}

export type CanvasTextLayer = { id: string; kind: 'text'; text: string }

export type CanvasLayer = CanvasElementLayer | CanvasTextLayer

export type CanvasLayerTree = {
  roots: readonly string[]
  layers: Readonly<Record<string, CanvasLayer>>
}

export type CanvasFrame = {
  id: string
  title: string
  width: number
  height: number
  /** Sanitized declarations of the frame itself, taken from the document's body. */
  style: string
  tree: CanvasLayerTree
}

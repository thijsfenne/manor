import { CANVAS_LIMITS, type CanvasLayer, type CanvasLayerTree } from './model'
import { layerTagKind, styleLength } from './sanitize'

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function parseLayer(key: string, value: unknown): CanvasLayer {
  if (!isRecord(value)) throw new Error(`Layer ${key} is not an object.`)
  if (value.id !== key) throw new Error(`Layer ${key} has a different id.`)
  if (value.kind === 'text') {
    if (typeof value.text !== 'string') throw new Error(`Layer ${key} has no text.`)
    if (value.text.length > CANVAS_LIMITS.textChars) throw new Error(`The text of layer ${key} is longer than ${CANVAS_LIMITS.textChars} characters.`)
    return { id: key, kind: 'text', text: value.text }
  }
  if (value.kind !== 'element') throw new Error(`Layer ${key} is neither an element nor a text.`)
  if (typeof value.tag !== 'string' || layerTagKind(value.tag) === null) throw new Error(`Layer ${key} has a tag a frame may not hold.`)
  const attrs = value.attrs
  if (!isRecord(attrs) || !Object.values(attrs).every((item) => typeof item === 'string')) throw new Error(`The attributes of layer ${key} are not all text.`)
  if (typeof attrs.style === 'string' && styleLength(attrs.style) > CANVAS_LIMITS.styleChars) throw new Error(`The style of layer ${key} is longer than ${CANVAS_LIMITS.styleChars} characters.`)
  if (!isStringArray(value.children)) throw new Error(`The children of layer ${key} are not a list of ids.`)
  return { id: key, kind: 'element', tag: value.tag, attrs: Object.fromEntries(Object.entries(attrs).map(([name, item]) => [name, String(item)])), children: [...value.children] }
}

/**
 * Checks a layer tree that did not come from the importer, such as a stored frame, and
 * returns a copy that holds only the known fields. Throws with the reason when it is not a
 * well formed tree within `CANVAS_LIMITS`. Attributes are not sanitized here, the renderer
 * does that on every write.
 */
export function parseLayerTree(value: unknown): CanvasLayerTree {
  if (!isRecord(value)) throw new Error('The layer tree is not an object.')
  if (!isStringArray(value.roots)) throw new Error('The roots of the layer tree are not a list of ids.')
  if (!isRecord(value.layers)) throw new Error('The layers of the layer tree are not an object.')
  const entries = Object.entries(value.layers)
  if (entries.length > CANVAS_LIMITS.layers) throw new Error(`The layer tree has more than ${CANVAS_LIMITS.layers} layers.`)
  const layers = Object.fromEntries(entries.map(([key, layer]) => [key, parseLayer(key, layer)]))

  const reached = new Set<string>()
  function visit(ids: readonly string[], depth: number) {
    for (const id of ids) {
      const layer = Object.hasOwn(layers, id) ? layers[id] : undefined
      if (layer === undefined) throw new Error(`Layer ${id} does not exist.`)
      if (reached.has(id)) throw new Error(`Layer ${id} is reached more than once.`)
      if (depth > CANVAS_LIMITS.depth) throw new Error(`The layer tree is nested deeper than ${CANVAS_LIMITS.depth} levels.`)
      reached.add(id)
      if (layer.kind === 'element') visit(layer.children, depth + 1)
    }
  }
  visit(value.roots, 1)
  if (reached.size !== entries.length) throw new Error('The layer tree holds layers that no root reaches.')

  const tree = { roots: [...value.roots], layers }
  if (new TextEncoder().encode(JSON.stringify(tree)).length > CANVAS_LIMITS.treeBytes) throw new Error(`The layer tree is larger than ${CANVAS_LIMITS.treeBytes} bytes.`)
  return tree
}

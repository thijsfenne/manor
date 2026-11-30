import { CANVAS_LIMITS, type CanvasLayer, type CanvasLayerTree } from './model'
import { sanitizeStyle, splitDeclarations } from './sanitize'

const PROPERTY_NAME = /^(?:--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9-]*)$/

function findLayer(tree: CanvasLayerTree, id: string) {
  const layer = Object.hasOwn(tree.layers, id) ? tree.layers[id] : undefined
  if (layer === undefined) throw new Error(`Layer ${id} does not exist.`)
  return layer
}

function replaceLayer(tree: CanvasLayerTree, layer: CanvasLayer) {
  return { roots: tree.roots, layers: { ...tree.layers, [layer.id]: layer } }
}

/** A new tree in which the text layer `id` holds `text`. */
export function setLayerText(tree: CanvasLayerTree, id: string, text: string) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'text') throw new Error(`Layer ${id} is not a text layer.`)
  if (text.length > CANVAS_LIMITS.textChars) throw new Error(`The text for layer ${id} is longer than ${CANVAS_LIMITS.textChars} characters.`)
  return replaceLayer(tree, { ...layer, text })
}

/** The name a property is stored under, matching what `sanitizeStyle` does to it. */
function storedName(name: string) {
  const trimmed = name.trim()
  if (!trimmed.startsWith('--')) return trimmed.toLowerCase()
  return trimmed.startsWith('--mc-') ? trimmed : `--mc-${trimmed.slice(2)}`
}

/**
 * Sets and removes style properties of the element layer `id`; a null value removes one.
 * A property that is set moves to the end of the style, the others keep their order.
 * A property whose new value is not allowed ends up absent, and `dropped` says why.
 */
export function setLayerStyle(tree: CanvasLayerTree, id: string, patch: Readonly<Record<string, string | null>>) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'element') throw new Error(`Layer ${id} is a text layer and has no style.`)

  // A property that is set goes to the end, after any shorthand that would override it.
  const declarations = new Map<string, string>()
  function set(key: string, value: string) {
    declarations.delete(key)
    declarations.set(key, value)
  }
  for (const declaration of splitDeclarations(layer.attrs.style ?? '') ?? []) {
    const colon = declaration.indexOf(':')
    if (colon !== -1) set(storedName(declaration.slice(0, colon)), declaration.slice(colon + 1).trim())
  }

  const rejected: string[] = []
  for (const [name, value] of Object.entries(patch)) {
    const key = storedName(name)
    if (value === null) {
      declarations.delete(key)
    } else if (!PROPERTY_NAME.test(name.trim())) {
      rejected.push('style: a declaration that is not "property: value"')
    } else if (splitDeclarations(value)?.length !== 1) {
      // Joined as it is, this would add other declarations or take the whole style with it.
      declarations.delete(key)
      rejected.push(`style ${key}: the value is not one complete value`)
    } else {
      set(key, value)
    }
  }

  const result = sanitizeStyle(Array.from(declarations, ([name, value]) => `${name}: ${value}`).join('; '))
  const { style: _, ...others } = layer.attrs
  const attrs = result.style === '' ? others : { ...layer.attrs, style: result.style }
  return { tree: replaceLayer(tree, { ...layer, attrs }), dropped: [...rejected, ...result.dropped] }
}

/** A new tree without the layer `id` and everything inside it. */
export function removeLayer(tree: CanvasLayerTree, id: string) {
  findLayer(tree, id)
  const removed = new Set<string>()
  const pending = [id]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    removed.add(next)
    const layer = tree.layers[next]
    if (layer?.kind === 'element') pending.push(...layer.children)
  }
  const kept = Object.values(tree.layers).filter((layer) => !removed.has(layer.id))
  const layers = Object.fromEntries(kept.map((layer) => [
    layer.id,
    layer.kind === 'element' && layer.children.includes(id) ? { ...layer, children: layer.children.filter((child) => child !== id) } : layer,
  ]))
  return { roots: tree.roots.filter((root) => root !== id), layers }
}

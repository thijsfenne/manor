import { CANVAS_LIMITS, type CanvasLayer, type CanvasLayerTree } from './model'
import { newLayerId } from './importHtml'
import { sanitizeAttributes, sanitizeStyle, splitDeclarations } from './sanitize'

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

/** The declarations of a stored style by the name they are stored under, in order. */
export function readStyle(style: string) {
  const declarations = new Map<string, string>()
  for (const declaration of splitDeclarations(style) ?? []) {
    const colon = declaration.indexOf(':')
    if (colon === -1) continue
    const key = storedName(declaration.slice(0, colon))
    // A property that is set goes to the end, after any shorthand that would override it.
    declarations.delete(key)
    declarations.set(key, declaration.slice(colon + 1).trim())
  }
  return declarations
}

/**
 * Sets and removes properties of a stored style; a null value removes one. A property that
 * is set moves to the end, the others keep their order. The result passes `sanitizeStyle`,
 * so a value that is not allowed ends up absent and `dropped` says why. A frame's own style
 * and a layer's go through here, whether an agent or the user typed the value.
 */
export function patchStyle(style: string, patch: Readonly<Record<string, string | null>>) {
  const declarations = readStyle(style)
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
      declarations.delete(key)
      declarations.set(key, value)
    }
  }
  const result = sanitizeStyle(Array.from(declarations, ([name, value]) => `${name}: ${value}`).join('; '))
  return { style: result.style, dropped: [...rejected, ...result.dropped] }
}

/** Sets and removes style properties of the element layer `id`, as `patchStyle` does. */
export function setLayerStyle(tree: CanvasLayerTree, id: string, patch: Readonly<Record<string, string | null>>) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'element') throw new Error(`Layer ${id} is a text layer and has no style.`)
  const result = patchStyle(layer.attrs.style ?? '', patch)
  const { style: _, ...others } = layer.attrs
  const attrs = result.style === '' ? others : { ...layer.attrs, style: result.style }
  return { tree: replaceLayer(tree, { ...layer, attrs }), dropped: result.dropped }
}

/**
 * Names the element layer `id` as a layers list shows it, through the same allowlist as an
 * import; an empty name takes the given one away, so the list falls back to its own name.
 */
export function renameLayer(tree: CanvasLayerTree, id: string, name: string) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'element') throw new Error(`Layer ${id} is a text layer and has no name.`)
  const { 'data-name': _, ...others } = layer.attrs
  const trimmed = name.trim()
  const attrs = trimmed === '' ? others : { ...others, ...sanitizeAttributes(layer.tag, { 'data-name': trimmed }).attrs }
  return replaceLayer(tree, { ...layer, attrs })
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

/** The id of the element that holds layer `id`, null for a root; throws when there is no such layer. */
export function parentOf(tree: CanvasLayerTree, id: string) {
  findLayer(tree, id)
  if (tree.roots.includes(id)) return null
  for (const layer of Object.values(tree.layers)) {
    if (layer.kind === 'element' && layer.children.includes(id)) return layer.id
  }
  throw new Error(`No root reaches layer ${id}.`)
}

/** The ids beside layer `id`, itself included, in drawing order. */
export function siblingsOf(tree: CanvasLayerTree, id: string) {
  const parent = parentOf(tree, id)
  if (parent === null) return tree.roots
  const holder = findLayer(tree, parent)
  return holder.kind === 'element' ? holder.children : []
}

/** Gives the parent of `id`, or the roots, a new order of the same children. */
function withSiblings(tree: CanvasLayerTree, id: string, siblings: readonly string[]) {
  const parent = parentOf(tree, id)
  if (parent === null) return { roots: siblings, layers: tree.layers }
  const holder = findLayer(tree, parent)
  return holder.kind === 'element' ? replaceLayer(tree, { ...holder, children: siblings }) : tree
}

/**
 * A new tree in which the layers `ids` stand together at `index` among their siblings, in the
 * order they had; the index counts the siblings without them, so it is where the first one
 * lands. Only a reorder: a layer never changes parent here, so its place in a flex or flow
 * parent changes and nothing else, and an id that is not beside the first stays where it is.
 * The same tree comes back when nothing changes place.
 */
export function moveLayers(tree: CanvasLayerTree, ids: readonly string[], index: number) {
  const [first] = ids
  if (first === undefined) return tree
  const siblings = siblingsOf(tree, first)
  const picked = new Set(ids)
  const moving = siblings.filter((sibling) => picked.has(sibling))
  const others = siblings.filter((sibling) => !picked.has(sibling))
  const at = Math.max(0, Math.min(others.length, Math.round(index)))
  const order = [...others.slice(0, at), ...moving, ...others.slice(at)]
  return order.every((id, place) => id === siblings[place]) ? tree : withSiblings(tree, first, order)
}

/**
 * A new tree in which the layers `ids` stand together in element `parent` (null for the
 * roots) at `index`, in the order the tree shows them; the index counts the parent's
 * children without them, so it is where the first one lands. A layer may come from any
 * parent. Only the tree changes: a style that placed a layer in its old parent stays as it
 * is, so the caller works out a new place for a layer positioned absolutely. Throws when a
 * layer would go inside itself, into a text layer, or deeper than the limit. The same tree
 * comes back when nothing changes place.
 */
/** The selected ids that no other selected id holds, so a group move shifts each layer once. */
export function outermost(selection: readonly string[], parentOf: (id: string) => string | null) {
  const picked = new Set(selection)
  return selection.filter((id) => {
    for (let above = parentOf(id); above !== null; above = parentOf(above)) if (picked.has(above)) return false
    return true
  })
}

export function moveLayersInto(tree: CanvasLayerTree, ids: readonly string[], parent: string | null, index: number) {
  for (const id of ids) findLayer(tree, id)
  // A layer inside another that moves goes along with it, so it is not moved on its own.
  const picked = new Set(outermost(ids, (id) => parentOf(tree, id)))
  const holder = parent === null ? null : findLayer(tree, parent)
  if (holder !== null && holder.kind !== 'element') throw new Error(`Layer ${parent} is a text layer and holds no layers.`)
  let depth = 0
  for (let above = parent; above !== null; above = parentOf(tree, above)) {
    if (picked.has(above)) throw new Error('A layer cannot go inside itself.')
    depth += 1
  }
  if (depth + Math.max(...[...picked].map((id) => heightOf(tree, id))) > CANVAS_LIMITS.depth) {
    throw new Error(`A frame is nested at most ${CANVAS_LIMITS.depth} levels deep.`)
  }
  // In the order the layers list shows them, which is the order they keep in their new parent.
  const order: string[] = []
  const visit = (list: readonly string[]) => {
    for (const id of list) {
      if (picked.has(id)) order.push(id)
      const layer = tree.layers[id]
      if (layer?.kind === 'element' && !picked.has(id)) visit(layer.children)
    }
  }
  visit(tree.roots)
  const before = holder === null ? tree.roots : holder.children
  const kept = before.filter((id) => !picked.has(id))
  const at = Math.max(0, Math.min(kept.length, Math.round(index)))
  const after = [...kept.slice(0, at), ...order, ...kept.slice(at)]
  if (after.length === before.length && after.every((id, place) => id === before[place])) return tree
  const layers: Record<string, CanvasLayer> = { ...tree.layers }
  for (const layer of Object.values(tree.layers)) {
    if (layer.kind === 'element' && layer.id !== parent && layer.children.some((child) => picked.has(child))) {
      layers[layer.id] = { ...layer, children: layer.children.filter((child) => !picked.has(child)) }
    }
  }
  if (holder !== null) layers[holder.id] = { ...holder, children: after }
  const roots = holder === null ? after : tree.roots.filter((id) => !picked.has(id))
  return { roots, layers }
}

/** An id no layer has, claimed in `taken` at once, so a layer made in the same edit never gets it too. */
function claimId(taken: Set<string>, newId: () => string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = newId()
    if (!taken.has(candidate)) {
      taken.add(candidate)
      return candidate
    }
  }
  throw new Error('The id generator keeps returning ids that are already in use.')
}

/**
 * A new tree with a copy of layer `id` and everything inside it right after the original.
 * Every copied layer gets a new id, so the original keeps its own and a quote that points
 * at it still finds it. `copy` is the id of the copied layer.
 */
export function duplicateLayer(tree: CanvasLayerTree, id: string, newId: () => string = newLayerId) {
  const layers: Record<string, CanvasLayer> = { ...tree.layers }
  const taken = new Set(Object.keys(tree.layers))
  function copy(from: string): string {
    const layer = findLayer(tree, from)
    if (taken.size >= CANVAS_LIMITS.layers) throw new Error(`A frame holds at most ${CANVAS_LIMITS.layers} layers.`)
    const to = claimId(taken, newId)
    layers[to] = layer.kind === 'text' ? { ...layer, id: to } : { ...layer, id: to, children: layer.children.map(copy) }
    return to
  }
  const copied = copy(id)
  const siblings = siblingsOf(tree, id)
  const at = siblings.indexOf(id) + 1
  const grown = { roots: tree.roots, layers }
  return { tree: withSiblings(grown, id, [...siblings.slice(0, at), copied, ...siblings.slice(at)]), copy: copied }
}

/** A layer the user draws: a box with its style, the name the layer tree shows and the text it starts with. */
export type DrawnLayer = { style: Readonly<Record<string, string>>; name?: string; text?: string }

/**
 * A new tree with a drawn box, a `div`, as the last child of element `parent`, or as the last
 * root when `parent` is null, so it draws on top of what is there. Its attributes pass the
 * same allowlists as an agent's HTML. `id` is the new element and `text` its text layer,
 * null when it has none.
 */
export function insertLayer(tree: CanvasLayerTree, parent: string | null, drawn: DrawnLayer, newId: () => string = newLayerId) {
  const holder = parent === null ? null : findLayer(tree, parent)
  if (holder !== null && holder.kind !== 'element') throw new Error(`Layer ${parent} is a text layer and holds no layers.`)
  let depth = drawn.text === undefined ? 1 : 2
  for (let above = parent; above !== null; above = parentOf(tree, above)) depth += 1
  if (depth > CANVAS_LIMITS.depth) throw new Error(`A frame is nested at most ${CANVAS_LIMITS.depth} levels deep.`)
  if (Object.keys(tree.layers).length + (drawn.text === undefined ? 1 : 2) > CANVAS_LIMITS.layers) throw new Error(`A frame holds at most ${CANVAS_LIMITS.layers} layers.`)
  if (drawn.text !== undefined && drawn.text.length > CANVAS_LIMITS.textChars) throw new Error(`The text is longer than ${CANVAS_LIMITS.textChars} characters.`)

  const taken = new Set(Object.keys(tree.layers))
  const style = patchStyle('', drawn.style)
  const { attrs, dropped } = sanitizeAttributes('div', {
    ...(drawn.name === undefined ? {} : { 'data-name': drawn.name }),
    ...(style.style === '' ? {} : { style: style.style }),
  })
  const id = claimId(taken, newId)
  const text = drawn.text === undefined ? null : claimId(taken, newId)
  const layers: Record<string, CanvasLayer> = { ...tree.layers, [id]: { id, kind: 'element', tag: 'div', attrs, children: text === null ? [] : [text] } }
  if (text !== null && drawn.text !== undefined) layers[text] = { id: text, kind: 'text', text: drawn.text }
  if (holder !== null) layers[holder.id] = { ...holder, children: [...holder.children, id] }
  return { tree: { roots: holder === null ? [...tree.roots, id] : tree.roots, layers }, id, text, dropped: [...style.dropped, ...dropped] }
}

/** A layer's box among its siblings, in the parent's pixels. */
export type LayerBox = { left: number; top: number; width: number; height: number }

const PIXELS = /^(-?(?:\d+(?:\.\d+)?|\.\d+))px$|^0$/

/** A declared inset in pixels, or null when it is written another way. */
function pixelsOf(value: string) {
  const match = PIXELS.exec(value)
  return match === null ? null : Number(match[1] ?? 0)
}

const asPixels = (value: number) => `${Math.round(value * 100) / 100}px`

/** The style of layer `id` when it is an element positioned absolutely, else null. */
function absoluteStyle(tree: CanvasLayerTree, id: string) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'element') return null
  const declarations = readStyle(layer.attrs.style ?? '')
  return declarations.get('position') === 'absolute' ? declarations : null
}

/** Levels from layer `id` down to the deepest layer it holds, itself included. */
function heightOf(tree: CanvasLayerTree, id: string): number {
  const layer = findLayer(tree, id)
  return layer.kind === 'text' ? 1 : layer.children.reduce((height, child) => Math.max(height, heightOf(tree, child) + 1), 1)
}

/**
 * A new tree in which a new `div` holds the layers `ids`, which must stand side by side. It
 * takes the place of the first of them and keeps their order. With a box for each of them,
 * the group is positioned absolutely around the boxes, and each of them that is absolute
 * keeps its place on screen; without, the group has no position. `style` comes on top and
 * passes the same allowlists as an agent's HTML. `id` is the group; `dropped` says what was
 * left out.
 */
export function groupLayers(
  tree: CanvasLayerTree,
  ids: readonly string[],
  options: { boxes?: Readonly<Record<string, LayerBox>>; style?: Readonly<Record<string, string>>; name?: string; newId?: () => string } = {},
) {
  const [first] = ids
  if (first === undefined) throw new Error('There are no layers to group.')
  for (const picked of ids) findLayer(tree, picked)
  const parent = parentOf(tree, first)
  if (ids.some((picked) => parentOf(tree, picked) !== parent)) throw new Error('Only layers side by side can be grouped.')
  const siblings = siblingsOf(tree, first)
  const picked = new Set(ids)
  const children = siblings.filter((sibling) => picked.has(sibling))
  let depth = 1 + Math.max(...children.map((child) => heightOf(tree, child)))
  for (let above = parent; above !== null; above = parentOf(tree, above)) depth += 1
  if (depth > CANVAS_LIMITS.depth) throw new Error(`A frame is nested at most ${CANVAS_LIMITS.depth} levels deep.`)
  if (Object.keys(tree.layers).length + 1 > CANVAS_LIMITS.layers) throw new Error(`A frame holds at most ${CANVAS_LIMITS.layers} layers.`)

  const boxes = new Map(Object.entries(options.boxes ?? {}))
  const measured = children.flatMap((child) => {
    const box = boxes.get(child)
    return box === undefined ? [] : [{ child, box }]
  })
  let origin: { left: number; top: number } | null = null
  let placed: Record<string, string> = {}
  if (measured.length === children.length) {
    const left = Math.min(...measured.map(({ box }) => box.left))
    const top = Math.min(...measured.map(({ box }) => box.top))
    const width = Math.max(...measured.map(({ box }) => box.left + box.width)) - left
    const height = Math.max(...measured.map(({ box }) => box.top + box.height)) - top
    origin = { left, top }
    placed = { position: 'absolute', left: asPixels(left), top: asPixels(top), width: asPixels(width), height: asPixels(height) }
  }

  const base = patchStyle('', placed)
  const style = patchStyle(base.style, options.style ?? {})
  const { attrs, dropped } = sanitizeAttributes('div', { 'data-name': options.name ?? 'Group', ...(style.style === '' ? {} : { style: style.style }) })
  const id = claimId(new Set(Object.keys(tree.layers)), options.newId ?? newLayerId)
  const order = siblings.filter((sibling) => !picked.has(sibling))
  order.splice(siblings.findIndex((sibling) => picked.has(sibling)), 0, id)
  // The order is set while the layers still have their parent, which `withSiblings` finds through `first`.
  const reordered = withSiblings(tree, first, order)
  let grouped: CanvasLayerTree = {
    roots: reordered.roots,
    layers: { ...reordered.layers, [id]: { id, kind: 'element', tag: 'div', attrs, children } },
  }

  if (origin !== null) {
    for (const { child, box } of measured) {
      const declared = absoluteStyle(tree, child)
      if (declared === null) continue
      // The declared value keeps a margin out of the sum; the box stands in when there is none in pixels.
      const moved = (side: 'left' | 'top', by: number) => {
        const held = pixelsOf(declared.get(side) ?? '')
        return asPixels((held ?? box[side]) - by)
      }
      grouped = setLayerStyle(grouped, child, { left: moved('left', origin.left), top: moved('top', origin.top) }).tree
    }
  }
  return { tree: grouped, id, dropped: [...base.dropped, ...style.dropped, ...dropped] }
}

/** A declared inset moved by `offset` pixels; a missing one counts as 0. */
function shiftedInset(value: string | undefined, offset: number) {
  if (value === undefined || value === 'auto') return asPixels(offset)
  const pixels = pixelsOf(value)
  return pixels === null ? `calc(${value} + ${asPixels(offset)})` : asPixels(pixels + offset)
}

/**
 * A new tree in which the layers that element `id` holds stand in its place, and the element
 * is gone. `offset` is where the element stood in its parent: each of them that is positioned
 * absolutely moves by it. `children` are their ids.
 */
export function ungroupLayer(tree: CanvasLayerTree, id: string, offset?: { left: number; top: number }) {
  const layer = findLayer(tree, id)
  if (layer.kind !== 'element' || layer.children.length === 0 || layer.children.some((child) => findLayer(tree, child).kind === 'text')) {
    throw new Error('Only a layer that holds other layers can be ungrouped.')
  }
  const { children } = layer
  const reordered = withSiblings(tree, id, siblingsOf(tree, id).flatMap((sibling) => (sibling === id ? children : [sibling])))
  const { [id]: _, ...layers } = reordered.layers
  let ungrouped: CanvasLayerTree = { roots: reordered.roots, layers }
  if (offset !== undefined) {
    for (const child of children) {
      const declared = absoluteStyle(ungrouped, child)
      if (declared === null) continue
      ungrouped = setLayerStyle(ungrouped, child, { left: shiftedInset(declared.get('left'), offset.left), top: shiftedInset(declared.get('top'), offset.top) }).tree
    }
  }
  return { tree: ungrouped, children: [...children] }
}

/**
 * A tree from outside the importer, such as a frame the user edited by hand, with every
 * attribute and style passed through the same allowlists as an agent's HTML. Run it on a
 * tree `parseLayerTree` accepted; `dropped` says what was left out.
 */
export function sanitizeTree(tree: CanvasLayerTree) {
  const dropped = new Set<string>()
  const layers = Object.fromEntries(Object.values(tree.layers).map((layer): [string, CanvasLayer] => {
    if (layer.kind === 'text') return [layer.id, layer]
    const result = sanitizeAttributes(layer.tag, layer.attrs)
    for (const reason of result.dropped) dropped.add(reason)
    return [layer.id, { ...layer, attrs: result.attrs }]
  }))
  return { tree: { roots: tree.roots, layers }, dropped: [...dropped] }
}

import { readStyle, setLayerStyle, type CanvasLayerTree } from '@manor/canvas'

/**
 * Hide and lock as the layers list sets them, stored in the layer's own style so they pass
 * the same allowlist as anything else a frame holds. Hidden is `display: none`, so an agent's
 * view and an export leave the layer out as the editor does; the display it had waits in
 * `--mc-hidden-display` until it is shown again. Locked is `--mc-locked: 1`, which draws
 * nothing and only tells the editor to leave the layer alone on the canvas.
 */
const HIDDEN_DISPLAY = '--mc-hidden-display'
const LOCKED = '--mc-locked'

function styleOf(tree: CanvasLayerTree, id: string) {
  const layer = Object.hasOwn(tree.layers, id) ? tree.layers[id] : undefined
  return layer?.kind === 'element' ? readStyle(layer.attrs.style ?? '') : null
}

/** The layer itself is hidden, as `display: none` says, whoever wrote it. */
export const ownHidden = (tree: CanvasLayerTree, id: string) => /^none\b/i.test(styleOf(tree, id)?.get('display')?.trim() ?? '')

export const ownLocked = (tree: CanvasLayerTree, id: string) => styleOf(tree, id)?.has(LOCKED) === true

/** The style change that hides or shows an element, keeping the display it had for its return. */
export function hiddenPatch(tree: CanvasLayerTree, id: string, hide: boolean): Record<string, string | null> {
  const style = styleOf(tree, id)
  if (style === null) return {}
  if (hide) {
    const display = style.get('display')
    return display === undefined || display === 'none' ? { display: 'none' } : { display: 'none', [HIDDEN_DISPLAY]: display }
  }
  return { display: style.get(HIDDEN_DISPLAY) ?? null, [HIDDEN_DISPLAY]: null }
}

/**
 * A style change for a layer as it stands: on a hidden one a new `display`, such as auto
 * layout's, waits for the layer to be shown again instead of showing it now.
 */
export function keepHidden(tree: CanvasLayerTree, id: string, patch: Record<string, string | null>): Record<string, string | null> {
  if (!Object.hasOwn(patch, 'display') || !ownHidden(tree, id)) return patch
  const { display, ...rest } = patch
  return { ...rest, [HIDDEN_DISPLAY]: display ?? null }
}

export const lockedPatch = (lock: boolean): Record<string, string | null> => ({ [LOCKED]: lock ? '1' : null })

/**
 * Hides or locks every element of `ids` when any of them is not yet, else shows or unlocks
 * them all, as the eye and the padlock and their keys toggle a selection. Text layers have
 * no style and are passed over.
 */
export function toggleLayers(tree: CanvasLayerTree, ids: readonly string[], kind: 'hidden' | 'locked') {
  const elements = ids.filter((id) => styleOf(tree, id) !== null)
  const own = kind === 'hidden' ? ownHidden : ownLocked
  const on = elements.some((id) => !own(tree, id))
  return elements.reduce((next, id) => setLayerStyle(next, id, kind === 'hidden' ? hiddenPatch(next, id, on) : lockedPatch(on)).tree, tree)
}

/**
 * Each layer that is hidden or locked, by itself or through a layer that holds it, as the
 * list greys a row out and the canvas passes over it. `own` is set only by the layer itself.
 */
export function layerStates(tree: CanvasLayerTree) {
  const hidden = new Set<string>()
  const locked = new Set<string>()
  const visit = (ids: readonly string[], hiddenAbove: boolean, lockedAbove: boolean) => {
    for (const id of ids) {
      const layer = tree.layers[id]
      if (layer === undefined) continue
      const isHidden = hiddenAbove || ownHidden(tree, id)
      const isLocked = lockedAbove || ownLocked(tree, id)
      if (isHidden) hidden.add(id)
      if (isLocked) locked.add(id)
      if (layer.kind === 'element') visit(layer.children, isHidden, isLocked)
    }
  }
  visit(tree.roots, false, false)
  return { hidden, locked }
}

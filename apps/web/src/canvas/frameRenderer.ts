import { CANVAS_LIMITS, layerTagKind, sanitizeAttributes, sanitizeStyle, type CanvasFrame } from '@manor/canvas'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/**
 * The sheet a drawn frame sits under, for the element that hosts it: `:host` in the panel's
 * shadow root, the wrapper inside the picture's `foreignObject`, where `:host` does not exist.
 * A frame always draws in the light scheme: under the app's dark one, text and controls the
 * agent left unstyled would turn light on the agent's own light background.
 */
export const frameCss = (host: string) => `${host} { all: initial; display: block; contain: strict; overflow: clip; container-type: size; color-scheme: light; }
${host} { cursor: default; }
${host} > div { width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }
button { font: inherit; }`

/** Writes only what differs: new and changed attributes are set, vanished ones removed. */
function patchAttributes(element: Element, attrs: Readonly<Record<string, string>>) {
  for (const name of element.getAttributeNames()) {
    if (!Object.hasOwn(attrs, name)) element.removeAttribute(name)
  }
  for (const [name, value] of Object.entries(attrs)) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value)
  }
}

/** Makes `wanted` the children of `parent`, leaving a node that is already in place alone. */
function patchChildren(parent: Node, wanted: readonly Node[]) {
  const keep = new Set(wanted)
  // Leaving ones go first, so a removal does not make every later sibling move.
  for (const child of Array.from(parent.childNodes)) {
    if (!keep.has(child)) parent.removeChild(child)
  }
  wanted.forEach((child, index) => {
    const current = parent.childNodes[index] ?? null
    if (current !== child) parent.insertBefore(child, current)
  })
}

/**
 * Draws a frame's layers inside `root`, which the renderer owns from the first `render`.
 * Nodes are built one at a time and never from an HTML string. A layer keeps its DOM node
 * from one `render` to the next for as long as its id, kind and tag stay the same. The
 * stored tree is not trusted: tags, attributes and styles are checked again on every call.
 * `render` answers the element that holds the drawn layers.
 */
export function createFrameRenderer(root: ShadowRoot) {
  let frameRoot: HTMLDivElement | null = null
  let nodes = new Map<string, Element | Text>()
  const owners = new WeakMap<Node, string>()

  function mount() {
    const sheet = document.createElement('style')
    sheet.textContent = frameCss(':host')
    const element = document.createElement('div')
    root.replaceChildren(sheet, element)
    return element
  }

  function render(frame: Pick<CanvasFrame, 'style' | 'tree'>) {
    frameRoot ??= mount()
    const { style } = sanitizeStyle(frame.style)
    patchAttributes(frameRoot, style === '' ? {} : { style })

    const drawn = new Map<string, Element | Text>()

    function drawAll(ids: readonly string[], parentKind: ReturnType<typeof layerTagKind>, depth: number) {
      return ids.flatMap((id) => draw(id, parentKind, depth) ?? [])
    }

    function draw(id: string, parentKind: ReturnType<typeof layerTagKind>, depth: number): Element | Text | null {
      if (depth > CANVAS_LIMITS.depth || drawn.size >= CANVAS_LIMITS.layers || drawn.has(id) || !Object.hasOwn(frame.tree.layers, id)) return null
      const layer = frame.tree.layers[id]
      if (layer === undefined) return null
      const previous = nodes.get(id)

      if (layer.kind === 'text') {
        const text = previous instanceof Text ? previous : document.createTextNode(layer.text)
        if (text.data !== layer.text) text.data = layer.text
        drawn.set(id, text)
        owners.set(text, id)
        return text
      }

      const kind = layerTagKind(layer.tag)
      if (kind === null) return null
      if (kind === 'svg' && layer.tag !== 'svg' && parentKind !== 'svg') return null
      if (kind === 'html' && parentKind === 'svg') return null

      const element = previous instanceof Element && previous.localName === layer.tag
        ? previous
        : kind === 'svg' ? document.createElementNS(SVG_NAMESPACE, layer.tag) : document.createElement(layer.tag)
      // Marked before its children are drawn, so a child that points back here is skipped.
      drawn.set(id, element)
      owners.set(element, id)
      const { attrs } = sanitizeAttributes(layer.tag, layer.attrs)
      // A button or a link in a design never takes keyboard focus.
      patchAttributes(element, layer.tag === 'button' || layer.tag === 'a' ? { ...attrs, tabindex: '-1' } : attrs)
      patchChildren(element, drawAll(layer.children, kind, depth + 1))
      return element
    }

    patchChildren(frameRoot, drawAll(frame.tree.roots, 'html', 1))

    for (const [id, node] of nodes) {
      if (drawn.get(id) === node) continue
      node.remove()
      owners.delete(node)
    }
    nodes = drawn
    return frameRoot
  }

  return {
    render,
    /** The id of the layer a node was drawn for, or null for anything else. */
    layerIdOf(target: EventTarget | null) {
      return target instanceof Node ? owners.get(target) ?? null : null
    },
    /** The node that draws a layer in the last render. */
    nodeOf(id: string) {
      return nodes.get(id)
    },
  }
}

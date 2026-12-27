import { defaultTreeAdapter, html as spec, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { INLINE_TAGS } from './layerName'
import { CANVAS_LIMITS, type CanvasLayer, type CanvasLayerTree } from './model'
import { layerTagKind, sanitizeAttributes, sanitizeStyle } from './sanitize'

/** Left out together with everything inside them. */
const REMOVED_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'title', 'base', 'noscript', 'template',
  'form', 'input', 'textarea', 'select', 'option', 'video', 'audio', 'canvas', 'math',
])

const INDENTATION = /^[ \t\f]*[\n\r][ \t\n\r\f]*$/
/** A flex or grid parent spaces its children itself and never draws the white space between them. */
const SPACES_CHILDREN = /(?:^|;)\s*display:\s*(?:inline-)?(?:flex|grid)\b/i
const ID_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'
const MAX_DROPPED = 100

/**
 * Unclosed formatting tags make the parser copy them into every later block, so a small
 * document can grow to millions of elements before any layer exists. This bounds the parse.
 */
const MAX_PARSED_ELEMENTS = CANVAS_LIMITS.layers * 10

/** A fresh layer id: ten characters that start with a letter. */
export function newLayerId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  return Array.from(bytes, (byte, index) => ID_CHARACTERS[byte % (index === 0 ? 26 : ID_CHARACTERS.length)]).join('')
}

function parseDocument(source: string) {
  let elements = 0
  return parse(source, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(...args) {
        elements += 1
        if (elements > MAX_PARSED_ELEMENTS) throw new Error(`The HTML expands to more than ${MAX_PARSED_ELEMENTS} elements.`)
        return defaultTreeAdapter.createElement(...args)
      },
    },
  })
}

/** Namespaced attributes get their prefix back, as in `xmlns:xlink`. */
function attributesOf(element: DefaultTreeAdapterTypes.Element) {
  return Object.fromEntries(element.attrs.map((attr) => [attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name, attr.value]))
}

const isInline = (node: DefaultTreeAdapterTypes.ChildNode | undefined) =>
  node !== undefined && defaultTreeAdapter.isElementNode(node) && INLINE_TAGS.has(node.tagName)

const removedReason = (tag: string) => (tag === 'style' ? '<style>: styles must be inline on each element' : `<${tag}>: not available in a frame`)

/**
 * Turns the HTML of one frame, a fragment or a full document, into layers. `frameStyle` is
 * the style of the body and `dropped` says what was left out. Throws when the document is
 * over one of `CANVAS_LIMITS`. `newId` replaces the random ids, for example in tests.
 */
export function importHtml(html: string, options: { newId?: () => string } = {}) {
  if (html.length > CANVAS_LIMITS.sourceBytes) throw new Error(`The HTML is longer than ${CANVAS_LIMITS.sourceBytes} characters.`)

  const newId = options.newId ?? newLayerId
  const layers: Record<string, CanvasLayer> = {}
  const dropped = new Set<string>()
  let layerCount = 0
  let attributeChars = 0
  let frameStyle = ''

  function drop(reasons: readonly string[]) {
    for (const reason of reasons) dropped.add(reason)
  }

  function unusedId() {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = newId()
      if (!Object.hasOwn(layers, id)) return id
    }
    throw new Error('The id generator keeps returning ids that are already in use.')
  }

  function addLayer(depth: number, create: (id: string) => CanvasLayer) {
    if (depth > CANVAS_LIMITS.depth) throw new Error(`The HTML is nested deeper than ${CANVAS_LIMITS.depth} levels.`)
    if (layerCount === CANVAS_LIMITS.layers) throw new Error(`The HTML needs more than ${CANVAS_LIMITS.layers} layers.`)
    const id = unusedId()
    layers[id] = create(id)
    layerCount += 1
    return id
  }

  function importNodes(nodes: readonly DefaultTreeAdapterTypes.ChildNode[], depth: number, inSvg: boolean, inPre: boolean, parentStyle: string) {
    const ids: string[] = []
    for (const [index, node] of nodes.entries()) {
      if (defaultTreeAdapter.isTextNode(node)) {
        if (inSvg) continue
        let text = node.value
        if (!inPre && INDENTATION.test(text)) {
          // Between two inline elements a browser draws a line break as the space between words.
          if (!isInline(nodes[index - 1]) || !isInline(nodes[index + 1]) || SPACES_CHILDREN.test(parentStyle)) continue
          text = ' '
        }
        if (text.length > CANVAS_LIMITS.textChars) throw new Error(`A text in the HTML is longer than ${CANVAS_LIMITS.textChars} characters.`)
        ids.push(addLayer(depth, (id) => ({ id, kind: 'text', text })))
      } else if (defaultTreeAdapter.isElementNode(node)) {
        const isSvg = node.namespaceURI === spec.NS.SVG
        const tagKind = layerTagKind(node.tagName)
        if (REMOVED_TAGS.has(node.tagName) || node.namespaceURI === spec.NS.MATHML || (isSvg && tagKind !== 'svg')) {
          drop([removedReason(node.tagName)])
          continue
        }
        const known = isSvg || tagKind === 'html'
        if (!known) drop([`<${node.tagName}>: kept its content as a div`])
        const tag = known ? node.tagName : 'div'
        // The parser copies an unclosed formatting tag, attributes included, into every later
        // block, so the attributes of a document can add up to far more than its source.
        for (const attr of node.attrs) attributeChars += attr.name.length + attr.value.length
        if (attributeChars > CANVAS_LIMITS.sourceBytes) throw new Error(`The attributes in the HTML add up to more than ${CANVAS_LIMITS.sourceBytes} characters.`)
        const sanitized = sanitizeAttributes(tag, attributesOf(node))
        drop(sanitized.dropped)
        // The children are filled in after the parent exists, which keeps layers in document order.
        const children: string[] = []
        ids.push(addLayer(depth, (id) => ({ id, kind: 'element', tag, attrs: sanitized.attrs, children })))
        for (const child of importNodes(node.childNodes, depth + 1, isSvg, inPre || tag === 'pre', sanitized.attrs.style ?? '')) children.push(child)
      }
    }
    return ids
  }

  let roots: string[] = []
  const documentElements = parseDocument(html).childNodes.filter((node) => defaultTreeAdapter.isElementNode(node))
  for (const part of documentElements.flatMap((element) => element.childNodes)) {
    if (!defaultTreeAdapter.isElementNode(part)) continue
    if (part.tagName === 'body') {
      const body = sanitizeStyle(attributesOf(part).style ?? '')
      frameStyle = body.style
      drop(body.dropped)
      roots = importNodes(part.childNodes, 1, false, false, frameStyle)
    } else if (part.tagName === 'head') {
      // The parser moves a leading <style> or <script> of a fragment here; none of it is drawn.
      drop(part.childNodes.filter((node) => defaultTreeAdapter.isElementNode(node)).map((node) => removedReason(node.tagName)))
    } else {
      drop([removedReason(part.tagName)])
    }
  }

  // Typed as the stored shape, so an edit's result can take the place of an import's.
  const tree: CanvasLayerTree = { roots, layers }
  return { tree, frameStyle, dropped: [...dropped].slice(0, MAX_DROPPED) }
}

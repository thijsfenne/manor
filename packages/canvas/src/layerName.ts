import type { CanvasLayerTree } from './model'

const LABELS: Readonly<Record<string, string>> = {
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  button: 'Button', a: 'Link', img: 'Image', svg: 'Drawing', ul: 'List', ol: 'List', li: 'List item', p: 'Text', span: 'Text',
}

/** Tags whose words run on with the words around them; any other element sets its words apart. */
const INLINE = new Set(['a', 'b', 'code', 'em', 'i', 'label', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u'])

const TEXT_CHARS = 1000

/**
 * What a layer is in plain words and the words it shows, for a quote that points at it
 * (a `layer` quote in the composer). Undefined when no root of the checked tree reaches `id`.
 */
export function nameLayer(tree: CanvasLayerTree, id: string) {
  const layerOf = (key: string) => (Object.hasOwn(tree.layers, key) ? tree.layers[key] : undefined)

  function find(ids: readonly string[], inSvg: boolean): { label: string } | undefined {
    for (const key of ids) {
      const layer = layerOf(key)
      if (layer === undefined) continue
      const drawing = inSvg || (layer.kind === 'element' && layer.tag === 'svg')
      if (key === id) return { label: drawing ? 'Drawing' : layer.kind === 'text' ? 'Text' : LABELS[layer.tag] ?? 'Box' }
      const found = layer.kind === 'element' ? find(layer.children, drawing) : undefined
      if (found !== undefined) return found
    }
    return undefined
  }

  function words(key: string): string {
    const layer = layerOf(key)
    if (layer === undefined) return ''
    if (layer.kind === 'text') return layer.text
    if (layer.tag === 'br') return ' '
    const inner = layer.children.map(words).join('')
    return INLINE.has(layer.tag) ? inner : ` ${inner} `
  }

  const found = find(tree.roots, false)
  if (found === undefined) return undefined
  let text = words(id).replace(/\s+/g, ' ').trim().slice(0, TEXT_CHARS)
  // The cut can fall inside a character of two code units; half of one is not valid text to send.
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1)
  return { label: found.label, text }
}

import type { CanvasLayerTree } from './model'

function cut(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * The layers as indented text lines, for an agent to find the ids it edits. From the roots
 * long values are shortened; from `root` text and style show in full, so a part can be read
 * exactly. Stops before passing `maxChars`, after at least one line; `shown` below `layers`
 * means the text was cut.
 */
export function outlineLayers(tree: CanvasLayerTree, options: { root?: string; maxChars?: number } = {}) {
  const { root, maxChars = 24_000 } = options
  if (root !== undefined && !Object.hasOwn(tree.layers, root)) throw new Error(`Layer ${root} does not exist.`)
  const full = root !== undefined
  const lines: string[] = []
  let chars = 0
  let layers = 0
  let stopped = false

  function visit(ids: readonly string[], depth: number) {
    for (const id of ids) {
      const layer = Object.hasOwn(tree.layers, id) ? tree.layers[id] : undefined
      if (layer === undefined) continue
      layers += 1
      if (!stopped) {
        const attrs = layer.kind === 'element'
          ? Object.entries(layer.attrs).map(([name, value]) => ` ${name}="${cut(value, name === 'style' ? (full ? Infinity : 240) : 80)}"`).join('')
          : ''
        const body = layer.kind === 'element' ? `${layer.tag}${attrs}` : JSON.stringify(full ? layer.text : cut(layer.text, 120))
        const line = `${'  '.repeat(depth)}${id} ${body}`
        const added = line.length + (lines.length > 0 ? 1 : 0)
        // The first line always shows, so a part read by its id is never answered with nothing.
        if (chars + added > maxChars && lines.length > 0) {
          stopped = true
        } else {
          lines.push(line)
          chars += added
        }
      }
      if (layer.kind === 'element') visit(layer.children, depth + 1)
    }
  }
  visit(root === undefined ? tree.roots : [root], 0)
  return { text: lines.join('\n'), layers, shown: lines.length }
}

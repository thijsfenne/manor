/**
 * Wraps every word of a rendered reply in its own element, and marks the ones that
 * arrived since the last look so only those animate.
 *
 * The mark is the whole point, and it exists because element identity is not
 * trustworthy here. Words hold their position while text is appended, so React
 * reuses their elements and a CSS animation on mount plays exactly once, until
 * the markdown around them restructures. `**bold` completing into `**bold**` moves
 * the word under a `<strong>`, every sibling after it shifts, and a tree that only
 * grew at the end remounts halfway through. On identity alone the whole paragraph
 * would flash back in. A word past the boundary is new, everything before it is
 * silent whether it remounted or not.
 *
 * The boundary is a word count rather than a source offset: offsets are gone by
 * the time this runs, because the mention plugin rewrites the text nodes it splits
 * and drops the position data for the rest of the paragraph with them.
 *
 * Only ever used on a reply that is still growing. A finished one has nothing
 * arriving, and the spans would be a few hundred elements bought for nothing.
 */

interface HastText {
  type: 'text'
  value: string
}

interface HastParent {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

type HastNode = HastText | HastParent

/** Filled in with the words this pass found, so the next one knows where it starts. */
export interface RevealCount {
  words: number
}

/** Whitespace is the one thing markdown gives meaning to inside these. */
const VERBATIM = new Set(['code', 'pre', 'style', 'script'])

/**
 * Two calls deep on purpose. The outer one takes this pass's boundary, the inner
 * one is the attacher unified asks for and only then comes the transformer: an
 * entry in the plugin list is invoked to *produce* a transformer, so handing it
 * one directly gets it called with no tree at all.
 */
export function rehypeRevealWords(from: number, count: RevealCount) {
  return () => (tree: HastNode) => {
    let index = 0

    /**
     * Words become elements, the whitespace between them stays text. Keeping the
     * gaps as bare text is what lets a line still wrap: every place a line is
     * allowed to end is one of them.
     */
    const OLD_CLASS = ['reveal-word']
    const NEW_CLASS = ['reveal-word', 'reveal-word-new']
    const wordsOf = (value: string): HastNode[] => {
      const nodes: HastNode[] = []
      const token = /(\s+)|(\S+)/g
      let match: RegExpExecArray | null
      while ((match = token.exec(value)) !== null) {
        if (match[1] !== undefined) {
          nodes.push({ type: 'text', value: match[1] })
        } else {
          // Every word is wrapped, new or not, so a word crossing the boundary
          // changes one class rather than turning from an element into text. The
          // second class is the only thing that animates.
          const className = index >= from ? NEW_CLASS : OLD_CLASS
          index += 1
          nodes.push({
            type: 'element',
            tagName: 'span',
            properties: { className },
            children: [{ type: 'text', value: match[2]! }],
          })
        }
      }
      return nodes
    }

    /**
     * What a subtree costs the index without being wrapped. Skipping a node has to
     * cost its words anyway, or the coordinate slides out from under everything
     * after it: while `` `code `` is still an unclosed backtick it is ordinary
     * prose and takes its indices, and the moment the closing tick lands it turns
     * into an element this skips. Silently, the words behind it would each shift
     * down one, land under the boundary, and never settle in.
     */
    const countWords = (value: string): number => {
      let count = 0
      const word = /\S+/g
      while (word.exec(value) !== null) count += 1
      return count
    }
    const spanOf = (node: HastNode): number => {
      if (node.type === 'text') return countWords((node as HastText).value)
      const children = (node as HastParent).children
      if (children === undefined) return 0
      let total = 0
      for (let i = 0; i < children.length; i += 1) total += spanOf(children[i]!)
      return total
    }

    const splitInto = (node: HastNode) => {
      if (node.type === 'text') return
      const parent = node as HastParent
      if (parent.children === undefined) return
      if (parent.tagName !== undefined && VERBATIM.has(parent.tagName)) {
        index += spanOf(parent)
        return
      }
      // A mention is a chip, not a run of words: splitting inside one would hand
      // the chip component a pile of spans where it expects its own handle.
      if (parent.properties?.['dataMention'] !== undefined) {
        index += spanOf(parent)
        return
      }

      parent.children = parent.children.flatMap((child): HastNode[] => {
        if (child.type === 'text') return wordsOf((child as HastText).value)
        splitInto(child)
        return [child]
      })
    }

    splitInto(tree)
    count.words = index
  }
}

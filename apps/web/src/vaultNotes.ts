/**
 * How the Mac draws what a vault note adds to markdown: callouts, and `[[wikilinks]]` as
 * links. Pure functions over the parsed tree, so they can be exercised without a DOM. The
 * frontmatter split and what a wikilink says are shared with the phone, in
 * `@manor/client-runtime/vault-notes`.
 */
import { readWikilink } from '@manor/client-runtime/vault-notes'

/** The folders above a note, for the breadcrumb. Empty at the vault root. */
export const noteFolder = (path: string): string => path.split('/').slice(0, -1).join('/')

// ---------------------------------------------------------------------------
// Callouts
// ---------------------------------------------------------------------------

/**
 * Obsidian's callouts: a blockquote whose first line is `[!type] Optional title`.
 * The type is an open vocabulary of about twenty words that all mean one of four
 * things, so they are read down to a tone here rather than carried around as strings.
 */
export type CalloutTone = 'neutral' | 'good' | 'warn' | 'bad'

const TONES: Record<string, CalloutTone> = {
  tip: 'good',
  hint: 'good',
  important: 'good',
  success: 'good',
  check: 'good',
  done: 'good',
  warning: 'warn',
  caution: 'warn',
  attention: 'warn',
  question: 'warn',
  help: 'warn',
  faq: 'warn',
  failure: 'bad',
  fail: 'bad',
  missing: 'bad',
  danger: 'bad',
  error: 'bad',
  bug: 'bad',
}

/** Anything unrecognised is a plain block, never a red one. */
export const calloutTone = (type: string): CalloutTone => TONES[type.toLowerCase()] ?? 'neutral'

/** The word above a callout when its author did not write one. */
export const calloutTitle = (type: string): string => type.charAt(0).toUpperCase() + type.slice(1).toLowerCase()

const CALLOUT = /^\[!([A-Za-z]+)\][-+]?[ \t]*/

/**
 * Turns those blockquotes into something the renderer can style as a block, and
 * leaves every other blockquote alone. The type and the title travel as attributes
 * rather than as text, so the title row can carry an icon the markdown never had.
 */
export function remarkCallouts() {
  return () => (tree: MdNode) => markCallouts(tree)
}

function markCallouts(node: MdNode) {
  for (const child of node.children ?? []) {
    if (child.type === 'blockquote') applyCallout(child)
    markCallouts(child)
  }
}

function applyCallout(quote: MdNode) {
  const first = quote.children?.[0]
  if (first === undefined || first.type !== 'paragraph') return
  const opener = first.children?.[0]
  if (opener === undefined || opener.type !== 'text' || opener.value === undefined) return
  const match = CALLOUT.exec(opener.value)
  if (match === null) return

  const type = match[1] as string
  opener.value = opener.value.slice(match[0].length)

  // Markdown folds every line of a quote into one paragraph, so the title and the
  // callout's first sentence arrive as one node with a newline between them. Without
  // this split, `[!warning] Let op` followed by a sentence renders as one long title.
  const body = splitFirstLine(first)
  if (body !== null) quote.children?.splice(1, 0, body)
  // `[!tip]` on its own line: the type becomes the title, which is what Obsidian
  // shows too, rather than a titleless bar nobody can name.
  if (plainText(first).trim() === '') first.children = [{ type: 'text', value: calloutTitle(type) }]

  const attributes = { className: ['manor-callout-title'], 'data-callout': type }
  first.data = { ...first.data, hProperties: attributes }
  quote.data = {
    ...quote.data,
    hName: 'div',
    hProperties: { className: ['manor-callout'], 'data-callout': type },
  }
}

/**
 * Cuts a paragraph at its first line break and returns what came after as a new
 * paragraph, or null when it was a single line already.
 */
function splitFirstLine(paragraph: MdNode): MdNode | null {
  const children = paragraph.children ?? []
  const at = children.findIndex((child) => child.type === 'text' && (child.value ?? '').includes('\n'))
  if (at === -1) return null
  const node = children[at] as MdNode
  const value = node.value ?? ''
  const cut = value.indexOf('\n')
  const tail = value.slice(cut + 1)
  node.value = value.slice(0, cut)
  const rest: MdNode[] = [...(tail === '' ? [] : [{ type: 'text', value: tail }]), ...children.slice(at + 1)]
  paragraph.children = children.slice(0, at + 1)
  return rest.length === 0 ? null : { type: 'paragraph', children: rest }
}

/** Everything a node says, ignoring how it says it. */
function plainText(node: MdNode): string {
  if (node.value !== undefined) return node.value
  return (node.children ?? []).map(plainText).join('')
}

// ---------------------------------------------------------------------------
// Wikilinks
// ---------------------------------------------------------------------------

/**
 * A resolved `[[link]]`, as an href the markdown sanitiser leaves alone. A fragment
 * carries no scheme, so react-markdown's default url transform passes it through
 * untouched and no note can smuggle a `javascript:` past it by looking internal.
 */
export const NOTE_HREF = '#manor-note/'

/** A `[[link]]` that points at no note in this vault. Rendered dead, never clickable. */
export const MISSING_HREF = '#manor-missing'

/** The note path behind a rendered link, or null when the href is an ordinary one. */
export function noteTarget(href: string | undefined): string | null {
  if (href === undefined || !href.startsWith(NOTE_HREF)) return null
  try {
    return decodeURIComponent(href.slice(NOTE_HREF.length))
  } catch {
    return null
  }
}

export const isMissingNote = (href: string | undefined): boolean => href === MISSING_HREF

/** The minimum of an mdast node this walk touches. Everything else rides along. */
interface MdNode {
  type: string
  value?: string
  url?: string
  children?: MdNode[]
  /** Where mdast carries instructions for the HTML it becomes. */
  data?: Record<string, unknown>
}

const WIKILINK = /\[\[([^[\]\n]+?)\]\]/g

/**
 * Turns `[[note]]` and `[[note|label]]` into links, resolved against the vault's own
 * path list. Without `resolve`, for a note read outside its vault, each is its label as
 * plain text. Written here rather than pulled in because the whole job is one regex
 * over text nodes: the plugins on offer bring a syntax extension and a config
 * surface for a syntax that has exactly one form.
 */
type Resolve = (target: string) => string | null

export function remarkWikilinks(resolve?: Resolve) {
  return () => (tree: MdNode) => walk(tree, resolve)
}

function walk(node: MdNode, resolve: Resolve | undefined) {
  const children = node.children
  if (children === undefined) return
  const next: MdNode[] = []
  let changed = false
  for (const child of children) {
    if (child.type === 'text' && child.value !== undefined && child.value.includes('[[')) {
      const expanded = expand(child.value, resolve)
      if (expanded !== null) {
        next.push(...expanded)
        changed = true
        continue
      }
    }
    // Code keeps its brackets, and a wikilink inside a real link has nowhere to go.
    if (child.type !== 'code' && child.type !== 'inlineCode' && child.type !== 'link') walk(child, resolve)
    next.push(child)
  }
  if (changed) node.children = next
}

function expand(value: string, resolve: Resolve | undefined): MdNode[] | null {
  const nodes: MdNode[] = []
  let cursor = 0
  WIKILINK.lastIndex = 0
  for (let match = WIKILINK.exec(value); match !== null; match = WIKILINK.exec(value)) {
    // `![[x]]` embeds a note; nothing is transcluded here, so it reads as a link to it.
    const embed = value[match.index - 1] === '!'
    const link = readWikilink(match[1] as string, embed)
    if (link === null) continue
    const from = embed ? match.index - 1 : match.index
    if (from > cursor) nodes.push({ type: 'text', value: value.slice(cursor, from) })
    const label: MdNode = { type: 'text', value: link.label }
    const path = resolve?.(link.target) ?? null
    nodes.push(resolve === undefined
      ? label
      : { type: 'link', url: path === null ? MISSING_HREF : NOTE_HREF + encodeURIComponent(path), children: [label] })
    cursor = match.index + match[0].length
  }
  if (nodes.length === 0) return null
  if (cursor < value.length) nodes.push({ type: 'text', value: value.slice(cursor) })
  return nodes
}

import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

// Same GFM options as `Markdown`, so a tail splits where the rendered message does.
const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false })

export type StreamingTail =
  | { kind: 'list'; ordered: boolean; start: number | undefined; items: string[] }
  | { kind: 'table'; header: string; rows: string[] }
  | { kind: 'code'; language: string | null | undefined; value: string }

/** Drops fenced blocks (an unclosed one runs to the end) and inline code spans. */
const withoutCode = (text: string) => text
  .replace(/^ {0,3}((`)\2{2,}(?=[^`\n]*$)|(~)\3{2,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1\2*\3*[ \t]*$|(?![\s\S]))/gm, '')
  .replace(/(`+)[^`\n]*?\1/g, '')

const DEFINITION = /^ {0,3}\[[^\]\n]+\]:|\[\^[^\n]+\]:|^[ \t]{0,3}::/m
const OPEN_FENCE = /^((`{3,})[^`\n]*|(~{3,})[^\n]*)\n/

interface OpenFence {
  closePattern: RegExp
  lang: string | null | undefined
  bodyStart: number
}

/** Retain complete top-level blocks, leaving the last Markdown node mutable. */
export class StreamingMarkdown {
  private source = ''
  private committed = 0
  private blocks: string[] = []
  private hasDefinition = false
  private hasOpenBracketCaret = false
  private openFence: OpenFence | undefined
  nestedTail: StreamingTail | undefined

  update(text: string): readonly string[] {
    const appended = text.startsWith(this.source)
    // A definition never goes away while text is appended, and a new one can only start
    // on the last line held so far. A loose `[^` can: closing a code span takes it back.
    const unseenFrom = appended ? this.source.lastIndexOf('\n') + 1 : 0
    const unseen = appended ? text.slice(unseenFrom) : text
    this.hasDefinition = (appended && this.hasDefinition) || DEFINITION.test(unseen)
    this.hasOpenBracketCaret = (appended && this.hasOpenBracketCaret) || unseen.includes('[^')
    const documentWide = this.hasDefinition || (this.hasOpenBracketCaret && withoutCode(text).includes('[^'))
    // Definitions/footnotes may change earlier blocks. Unknown document-wide
    // directives also stay on the ordinary renderer, as do non-append edits.
    // Only the loose `[^` check skips code, so a regex like `[^a-z]` keeps the
    // incremental path. Definitions are read from the raw text, and a footnote
    // definition anywhere (a quote, a list item, an escaped `]` in its label) counts.
    if (!appended || documentWide) {
      this.committed = 0
      this.blocks = []
      this.openFence = undefined
    }
    if (appended && !documentWide && this.openFence !== undefined) {
      if (!this.openFence.closePattern.test(unseen)) {
        this.source = text
        const raw = text.slice(this.openFence.bodyStart)
        const value = raw.endsWith('\n') ? raw.slice(0, -1) : raw
        this.nestedTail = { kind: 'code', language: this.openFence.lang, value }
        return [...this.blocks, text.slice(this.committed)]
      }
      this.openFence = undefined
    }
    this.source = text
    this.nestedTail = undefined
    if (documentWide) return [text]
    const tail = text.slice(this.committed)
    const nodes = parser.parse(tail).children
    const lastStart = nodes.at(-1)?.position?.start.offset ?? 0
    for (let index = 0; index < nodes.length - 1; index += 1) {
      const start = index === 0 ? 0 : nodes[index]?.position?.start.offset
      const end = nodes[index + 1]?.position?.start.offset
      if (start !== undefined && end !== undefined) this.blocks.push(tail.slice(start, end))
    }
    this.committed += lastStart
    const last = nodes.at(-1)
    if (last?.type === 'list' && !last.spread && last.children.every((item) =>
      !item.spread && item.children.length === 1 && item.children[0]?.type === 'paragraph')) {
      const starts = last.children.map((item) => item.position?.start.offset)
      if (starts.every((start) => start !== undefined)) {
        this.nestedTail = {
          kind: 'list', ordered: last.ordered === true, start: last.start ?? undefined,
          items: starts.map((start, index) => tail.slice(start!, starts[index + 1] ?? tail.length).trimEnd()),
        }
      }
    } else if (last?.type === 'table') {
      const firstBody = last.children[1]?.position?.start.offset
      const starts = last.children.slice(1).map((row) => row.position?.start.offset)
      if (starts.every((start) => start !== undefined)) {
        this.nestedTail = {
          kind: 'table', header: tail.slice(lastStart, firstBody ?? tail.length),
          rows: starts.map((start, index) => tail.slice(start!, starts[index + 1] ?? tail.length).trimEnd()),
        }
      }
    } else if (last?.type === 'code') {
      this.nestedTail = { kind: 'code', language: last.lang, value: last.value }
      // Fast-path subsequent deltas inside an unclosed fenced code block until its closing fence arrives.
      const codeTail = text.slice(this.committed)
      const match = OPEN_FENCE.exec(codeTail)
      if (match !== null) {
        const fence = match[2] ?? match[3]!
        const closePattern = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`, 'm')
        const body = codeTail.slice(match[0].length)
        if (!closePattern.test(body)) {
          this.openFence = { closePattern, lang: last.lang, bodyStart: this.committed + match[0].length }
        }
      }
    }
    return [...this.blocks, text.slice(this.committed)]
  }
}

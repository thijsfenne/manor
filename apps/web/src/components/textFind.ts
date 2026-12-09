import { Facet, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { searchMatches } from '@manor/contracts'

/**
 * Find in a document: a note, a file, or rendered markdown. Marks only, through
 * CodeMirror decorations or CSS highlights, so a search never touches the text, its
 * selection or its undo history.
 */
export interface TextFind {
  /** Marks every place a word of `words` starts a word; how many there are. */
  mark(words: readonly string[]): number
  /** Scrolls match `index` to the middle and marks it current; how many matches there are now. */
  show(index: number): number
  /** Takes every mark away. */
  clear(): void
}

/** Ranges a document holds and does not draw, such as a note's sealed frontmatter. */
export const findSkip = Facet.define<(state: EditorState) => { from: number; to: number } | null>()

type FindState = { words: readonly string[]; ranges: ReadonlyArray<readonly [number, number]>; current: number; marks: DecorationSet }
const NO_FIND: FindState = { words: [], ranges: [], current: 0, marks: Decoration.none }
const setWords = StateEffect.define<readonly string[]>()
const setCurrent = StateEffect.define<number>()
const match = Decoration.mark({ class: 'cm-find-match' })
const currentMatch = Decoration.mark({ class: 'cm-find-match cm-find-current' })

function scan(state: EditorState, words: readonly string[]): Array<readonly [number, number]> {
  if (words.length === 0) return []
  const skipped = state.facet(findSkip).map((skip) => skip(state)).filter((range) => range !== null)
  return searchMatches(state.doc.toString(), words).filter(([from, to]) => !skipped.some((skip) => from < skip.to && to > skip.from))
}

/** Follows the text: an edit while the bar is open marks the new text, never stale offsets. */
const findField = StateField.define<FindState>({
  create: () => NO_FIND,
  update(value, transaction) {
    let { words, current } = value
    let rescan = transaction.docChanged && words.length > 0
    for (const effect of transaction.effects) {
      if (effect.is(setWords)) { words = effect.value; current = 0; rescan = true }
      if (effect.is(setCurrent)) current = effect.value
    }
    if (!rescan && current === value.current) return value
    const ranges = rescan ? scan(transaction.state, words) : value.ranges
    current = ranges.length === 0 ? 0 : Math.min(Math.max(current, 0), ranges.length - 1)
    const marks = ranges.length === 0 ? Decoration.none
      : Decoration.set(ranges.map(([from, to], index) => (index === current ? currentMatch : match).range(from, to)))
    return { words, ranges, current, marks }
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.marks),
})

/**
 * Sent from the editor when an edit changed what find marks, with the new count and
 * current index, so an open bar never shows a count the text no longer has.
 */
export const FIND_CHANGED = 'manor-find-changed'
export type FindChanged = CustomEvent<{ count: number; current: number }>

/** Every editor carries it, read-only previews too; without words it draws nothing. */
export const editorFind: Extension = [
  findField,
  EditorView.updateListener.of((update) => {
    if (!update.docChanged) return
    const before = update.startState.field(findField)
    const after = update.state.field(findField)
    if (after.words.length === 0 || (after.ranges.length === before.ranges.length && after.current === before.current)) return
    update.view.dom.dispatchEvent(new CustomEvent(FIND_CHANGED, { bubbles: true, detail: { count: after.ranges.length, current: after.current } }))
  }),
]

/** The nearest box from `start` up that scrolls vertically. */
function scrollerOf(start: Element | null): HTMLElement | null {
  for (let element = start; element !== null; element = element.parentElement) {
    if (!(element instanceof HTMLElement)) continue
    const overflow = getComputedStyle(element).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight) return element
  }
  return null
}

/** Centres a point `top` px from the scroller's top edge (client coordinates), clamped, in that scroller only. */
function centre(scroller: HTMLElement, top: number, height: number) {
  const offset = top - scroller.getBoundingClientRect().top + scroller.scrollTop
  const wanted = offset - (scroller.clientHeight - height) / 2
  scroller.scrollTop = Math.max(0, Math.min(wanted, scroller.scrollHeight - scroller.clientHeight))
}

function editorTextFind(view: EditorView): TextFind {
  const count = () => view.state.field(findField).ranges.length
  return {
    mark(words) {
      view.dispatch({ effects: setWords.of(words) })
      return count()
    },
    show(index) {
      view.dispatch({ effects: setCurrent.of(index) })
      const { ranges, current } = view.state.field(findField)
      const range = ranges[current]
      if (range !== undefined) {
        // The height map knows lines CodeMirror has not drawn, so a match far down still lands.
        const line = view.lineBlockAt(range[0])
        const scroller = scrollerOf(view.scrollDOM)
        if (scroller !== null) centre(scroller, view.documentTop + line.top, line.height)
      }
      return ranges.length
    },
    clear() {
      if (view.state.field(findField).words.length > 0) view.dispatch({ effects: setWords.of([]) })
    },
  }
}

const DOM_FIND = 'document-find'
const DOM_FIND_CURRENT = 'document-find-current'
/** Marks per open bar; the shared highlights are their union, so two bars never wipe each other. */
const domMarks = new Map<HTMLElement, { all: Range[]; current: Range | null }>()

function paintDomMarks() {
  if (typeof Highlight === 'undefined' || typeof CSS === 'undefined' || CSS.highlights === undefined) return
  const all = [...domMarks.values()]
  CSS.highlights.set(DOM_FIND, new Highlight(...all.flatMap((marks) => marks.all)))
  CSS.highlights.set(DOM_FIND_CURRENT, new Highlight(...all.flatMap((marks) => marks.current === null ? [] : [marks.current])))
}

function domTextFind(root: HTMLElement): TextFind {
  const ranges = () => domMarks.get(root)?.all ?? []
  return {
    mark(words) {
      const found: Range[] = []
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        // The bar's own field and anything not drawn stay out of the count.
        acceptNode: (node) => {
          const parent = node.parentElement
          return parent === null || parent.closest('[role="search"]') !== null || parent.getClientRects().length === 0
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
        },
      })
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const [from, to] of searchMatches(node.textContent ?? '', words)) {
          const range = document.createRange()
          range.setStart(node, from)
          range.setEnd(node, to)
          found.push(range)
        }
      }
      if (found.length === 0) domMarks.delete(root)
      else domMarks.set(root, { all: found, current: null })
      paintDomMarks()
      return found.length
    },
    show(index) {
      const all = ranges()
      const range = all[index]
      if (range === undefined) return all.length
      domMarks.set(root, { all, current: range })
      paintDomMarks()
      const box = range.getBoundingClientRect()
      const scroller = scrollerOf(range.startContainer.parentElement)
      if (scroller !== null) centre(scroller, box.top, box.height)
      return all.length
    },
    clear() {
      if (domMarks.delete(root)) paintDomMarks()
    },
  }
}

/**
 * The find for what `root` shows right now: the visible CodeMirror editor when there is
 * one (it draws only the lines on screen, so its text is searched, not its DOM), else the
 * rendered text. Asked again on every search, so a note switching between editing and
 * reading is searched in the form it has.
 */
export function textFindIn(root: HTMLElement): TextFind {
  const editor = [...root.querySelectorAll('.cm-editor')].find((element) => element.getClientRects().length > 0)
  const view = editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null
  return view !== null && view.state.field(findField, false) !== undefined ? editorTextFind(view) : domTextFind(root)
}

import { useEffect, useRef, useState, type RefObject } from 'react'
import { SEARCH_QUERY_MAX, searchWords } from '@manor/contracts'
import { FindBar } from './FindBar'
import { FIND_CHANGED, textFindIn, type FindChanged, type TextFind } from './textFind'

/**
 * Find in the document `root` shows: a note in Knowledge or a file in Files. Matches the
 * way find in thread does (where a word starts), counted top to bottom, the first one
 * current. Closing takes the marks away; the text is never touched.
 */
export function DocumentFindBar({ root, label, content, summon, onClose }: {
  root: RefObject<HTMLElement | null>
  label: string
  /** Changes when `root` shows another document or another form of it, which searches again. */
  content: string
  summon: number
  onClose(): void
}) {
  const engine = useRef<TextFind | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState({ count: 0, current: 0 })
  const words = searchWords(query.trim().slice(0, SEARCH_QUERY_MAX))
  const key = words.join(' ')

  useEffect(() => {
    engine.current?.clear()
    engine.current = null
    const element = root.current
    if (element === null || words.length === 0) {
      setFound({ count: 0, current: 0 })
      return
    }
    const find = textFindIn(element)
    engine.current = find
    const count = find.mark(words)
    setFound({ count: count === 0 ? 0 : find.show(0), current: 0 })
  }, [key, content])
  useEffect(() => () => { engine.current?.clear() }, [])
  // Typing into the note while the bar is open changes what it finds.
  useEffect(() => {
    const element = root.current
    if (element === null) return
    const changed = (event: Event) => setFound((event as FindChanged).detail)
    element.addEventListener(FIND_CHANGED, changed)
    return () => element.removeEventListener(FIND_CHANGED, changed)
  }, [content])

  const step = (forward: boolean) => {
    const find = engine.current
    if (find === null || found.count === 0) return
    const next = (found.current + (forward ? 1 : -1) + found.count) % found.count
    const count = find.show(next)
    setFound({ count, current: Math.min(next, Math.max(count - 1, 0)) })
  }
  const status = words.length === 0 ? '' : found.count === 0 ? 'No results' : `${found.current + 1} of ${found.count}`

  return (
    <FindBar label={label} query={query} onQuery={setQuery} status={status} canStep={found.count > 0}
      summon={summon} onStep={step} onClose={onClose} />
  )
}

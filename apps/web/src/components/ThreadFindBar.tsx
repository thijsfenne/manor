import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { FIND_IN_CHAT_LIMIT, SEARCH_QUERY_MAX, searchWords } from '@manor/contracts'
import type { RequestEvents } from '../useRequest'
import type { TranscriptFind } from './Transcript'
import { FindBar } from './FindBar'

/** The same short wait as the palette's. */
const FIND_DEBOUNCE_MS = 50

/** What the server found for one query: event ids newest first, so "1 of 12" is the latest. */
type Found = { query: string; matches: string[]; failed?: true }

/**
 * Find in thread, over one chat. The server searches the chat's stored messages, so
 * history the transcript has not rendered is found too. The newest match comes first;
 * Enter and the up arrow step back through older matches, Shift+Enter and the down
 * arrow come forward, both wrapping. Escape closes and takes the marks away. `summon`
 * changes on every ⌘F, which puts focus back in the field with its text selected.
 */
export function ThreadFindBar({ chatId, connected, findInChat, requestEvents, transcript, summon, onClose }: {
  chatId: string
  connected: boolean
  findInChat: (chatId: string, query: string, requestId: string) => boolean
  requestEvents: RequestEvents
  transcript: MutableRefObject<TranscriptFind | null>
  summon: number
  onClose(): void
}) {
  const asked = useRef<{ requestId: string; query: string } | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found | null>(null)
  const [current, setCurrent] = useState(0)
  const needle = query.trim().slice(0, SEARCH_QUERY_MAX)

  /** Lands on match `at`, or the nearest one the thread draws going `step`; the index landed on. */
  const land = (matches: readonly string[], at: number, step: 1 | -1, words: readonly string[]): number => {
    for (let tried = 0; tried < matches.length; tried += 1) {
      const index = (((at + tried * step) % matches.length) + matches.length) % matches.length
      if (transcript.current?.show(matches[index]!, words) === true) return index
    }
    return at
  }

  useEffect(() => requestEvents.subscribe((response) => {
    const pending = asked.current
    if (pending === null || !('requestId' in response) || response.requestId !== pending.requestId) return
    asked.current = null
    if (response.type === 'chat_find_results') {
      const matches = [...response.eventIds].reverse()
      setFound({ query: response.query, matches })
      if (matches.length === 0) transcript.current?.clear()
      setCurrent(matches.length === 0 ? 0 : land(matches, 0, 1, searchWords(response.query)))
    } else if (response.type === 'notice' && response.kind === 'error') {
      setFound({ query: pending.query, matches: [], failed: true })
    }
  }), [requestEvents])

  useEffect(() => {
    // A new query outdates the answer still on its way and the one shown, so neither can jump or count.
    asked.current = null
    setFound(null)
    if (needle === '' || !connected) {
      transcript.current?.clear()
      return
    }
    const timer = window.setTimeout(() => {
      const requestId = crypto.randomUUID()
      asked.current = { requestId, query: needle }
      if (findInChat(chatId, needle, requestId)) return
      asked.current = null
      setFound({ query: needle, matches: [], failed: true })
    }, FIND_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [needle, connected, chatId])

  const answered = found?.query === needle ? found : null
  const matches = answered?.matches ?? []
  const step = (by: 1 | -1) => {
    if (matches.length === 0) return
    setCurrent(land(matches, current + by, by, searchWords(needle)))
  }
  const close = () => {
    transcript.current?.clear()
    onClose()
  }
  // Blank while the current query is on its way, never the last query's count.
  const status = answered === null ? ''
    : answered.failed === true ? 'Search failed'
      : matches.length === 0 ? 'No results'
        : `${current + 1} of ${matches.length}${matches.length === FIND_IN_CHAT_LIMIT ? '+' : ''}`

  return (
    <FindBar label="Find in thread" query={query} status={status} failed={answered?.failed === true}
      canStep={matches.length > 0} newestFirst summon={summon} onClose={close}
      onStep={(forward) => step(forward ? 1 : -1)}
      onQuery={(next) => {
        // Cleared here and not only in the effect, so the frame before it never shows a last count.
        asked.current = null
        setFound(null)
        setQuery(next)
      }} />
  )
}

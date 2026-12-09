import { useEffect, useRef, useState } from 'react'
import type { BrowserFindResult, DesktopBrowserBridge } from '@manor/contracts'
import { FindBar } from './FindBar'

type FindBridge = Required<Pick<DesktopBrowserBridge, 'findInPage' | 'stopFind'>>

/**
 * Find on page, through Chromium's own page search, in the find bar every surface
 * shares. Typing searches as you go, Enter and Shift+Enter step, Escape closes.
 */
export function BrowserFindBar({ bridge, chatId, page, loading, summon, onClose }: {
  bridge: FindBridge
  chatId: string
  /**
   * The document find searches (a sign-in popup while open, else the page) and its load
   * state. A new document or any finished load, a reload too, searches again.
   */
  page: string
  loading: boolean
  summon: number
  onClose(): void
}) {
  const request = useRef(0)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<BrowserFindResult | null>(null)
  const [failed, setFailed] = useState(false)

  const find = (text: string, forward: boolean, next: boolean) => {
    const id = ++request.current
    setFailed(false)
    if (text === '') {
      setResult(null)
      void bridge.stopFind(chatId).catch(() => undefined)
      return
    }
    void bridge.findInPage(chatId, text, { forward, next }).then(
      (found) => { if (request.current === id) setResult(found) },
      () => { if (request.current === id) setFailed(true) },
    )
  }

  // A loading page has no count yet; the finished one, reloaded or new, is searched again.
  useEffect(() => {
    if (query === '') return
    if (loading) { request.current += 1; setResult(null) }
    else find(query, true, false)
  }, [page, loading, chatId])
  // The highlight goes when the bar does.
  useEffect(() => () => { void bridge.stopFind(chatId).catch(() => undefined) }, [chatId])

  const step = (forward: boolean) => { if (query !== '') find(query, forward, result !== null) }
  const status = failed ? 'Search failed' : (result === null ? '' : result.matches === 0 ? 'No results' : `${result.active} of ${result.matches}`)

  return (
    <FindBar label="Find on page" query={query} status={status} failed={failed}
      canStep={(result?.matches ?? 0) > 0} summon={summon} onStep={step} onClose={onClose}
      onQuery={(next) => { setQuery(next); find(next, true, false) }} />
  )
}

import { LINK_TITLES_PER_REQUEST, LINK_TITLE_URL_CHARS, webLinkOrigin, type ClientMessage, type ServerMessage } from '@manor/contracts'

/** A page's title as the Mac read it: a string, null when the page gave none, undefined while unknown. */
export type LinkTitle = string | null | undefined

export interface LinkTitleStore {
  /** What is known of the page's title; asking does not fetch it, `want` does. */
  get(url: string): LinkTitle
  /** Asks the Mac for the title once, batched with the other links on screen. */
  want(url: string): void
  /** The Mac's answer to `get_link_titles`. */
  receive(message: Extract<ServerMessage, { type: 'link_titles' }>): void
  subscribe(listener: () => void): () => void
  /** The socket the asks go out on; null while there is none. A new one asks again for what went unanswered. */
  setSender(send: ((message: ClientMessage) => boolean) | null): void
}

/** Titles kept per app run; the Mac keeps its own cache, so a forgotten one costs one round trip. */
const MAX_KEPT = 1_000
/** How long the asks of one paint are gathered into one frame. */
const BATCH_MS = 40
/** An ask the Mac never answered (a socket that died with it) may go out again after this. */
const RETRY_MS = 15_000

/**
 * The page titles of the web links a client shows, shared by every message on screen.
 * A bare address asks for its title once; the answer comes back to this socket only and
 * is kept for the run, a missing title included, so a long thread costs each page one ask.
 */
export function createLinkTitleStore(options: { now?: () => number; schedule?: (run: () => void, ms: number) => unknown } = {}): LinkTitleStore {
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  const known = new Map<string, string | null>()
  const asked = new Map<string, number>()
  const queued = new Set<string>()
  const listeners = new Set<() => void>()
  let send: ((message: ClientMessage) => boolean) | null = null
  let flushing = false

  const flush = () => {
    flushing = false
    if (send === null) return
    const urls = [...queued]
    queued.clear()
    for (let at = 0; at < urls.length; at += LINK_TITLES_PER_REQUEST) {
      const batch = urls.slice(at, at + LINK_TITLES_PER_REQUEST)
      // Not sent: the ask stays open, so the next socket sends it again.
      if (!send({ type: 'get_link_titles', urls: batch })) continue
      for (const url of batch) asked.set(url, now())
    }
  }

  const store: LinkTitleStore = {
    get: (url) => known.get(url),
    want(url) {
      if (known.has(url) || queued.has(url) || url.length > LINK_TITLE_URL_CHARS || webLinkOrigin(url) === undefined) return
      const at = asked.get(url)
      if (at !== undefined && now() - at < RETRY_MS) return
      queued.add(url)
      asked.set(url, now())
      if (!flushing) {
        flushing = true
        schedule(flush, BATCH_MS)
      }
    },
    receive(message) {
      for (const { url, title } of message.titles) {
        known.delete(url)
        known.set(url, title)
        asked.delete(url)
      }
      while (known.size > MAX_KEPT) known.delete(known.keys().next().value!)
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setSender(next) {
      send = next
      if (next === null) return
      // What went out on the old socket and was never answered goes out on this one.
      for (const url of asked.keys()) queued.add(url)
      if (queued.size > 0 && !flushing) {
        flushing = true
        schedule(flush, BATCH_MS)
      }
    },
  }
  return store
}

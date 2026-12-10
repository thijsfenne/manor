import { readPageLink, readPageSize, type PageSize, type PageTheme } from '@manor/client-runtime/delivered-page'

/**
 * The phone's bookkeeping for delivered HTML pages drawn live in a WebView: how many
 * may be live at once, the height each was last drawn at, what the page may tell the
 * app, and where its WebView may go. Kept free of React and the WebView so it is tested
 * on its own.
 */

/**
 * Inline pages live at once. Each is a WebKit content process of its own, and a thread
 * keeps its rows mounted long after they scrolled away, so the cap is what bounds them.
 */
export const LIVE_PAGE_LIMIT = 4

/** A page's place in the budget. */
export interface PageSeat {
  /** Whether the page's row is on screen now. */
  setInView(inView: boolean): void
  /** Gives the slot back. */
  leave(): void
}

export interface PageBudget {
  /**
   * A page that wants a WebView, not on screen until it says so. `onChange` hears at
   * once whether it is live, then whenever it gains or loses its slot.
   */
  join(onChange: (live: boolean) => void): PageSeat
}

/**
 * Slots for live WebViews. Pages on screen come first, then the pages that joined or were
 * on screen most recently, so the ones the user just scrolled past stay drawn for the way
 * back. A page without a slot waits until one of those ahead of it leaves.
 */
export function createPageBudget(limit: number): PageBudget {
  interface Entry { onChange: (live: boolean) => void; inView: boolean }
  // Most recently joined or seen first.
  let order: Entry[] = []
  let live = new Set<Entry>()
  const settle = (joined?: Entry) => {
    const next = new Set([...order.filter((entry) => entry.inView), ...order.filter((entry) => !entry.inView)].slice(0, limit))
    const before = live
    live = next
    if (joined !== undefined) joined.onChange(next.has(joined))
    for (const entry of order) if (entry !== joined && before.has(entry) !== next.has(entry)) entry.onChange(next.has(entry))
  }
  return {
    join(onChange) {
      const entry: Entry = { onChange, inView: false }
      order = [entry, ...order]
      settle(entry)
      return {
        setInView(next) {
          if (entry.inView === next || !order.includes(entry)) return
          entry.inView = next
          if (next) order = [entry, ...order.filter((item) => item !== entry)]
          settle()
        },
        leave() {
          if (!order.includes(entry)) return
          order = order.filter((item) => item !== entry)
          live.delete(entry)
          settle()
        },
      }
    },
  }
}

/** The one budget every inline page in the app shares. */
export const pageBudget = createPageBudget(LIVE_PAGE_LIMIT)

/** What a page last drew at: its box height in points and, for a page wider than its column, the width it keeps. */
export interface KeptPageSize {
  height: number
  fixedWidth?: number
}

const KEPT_SIZES = 200
const keptSizes = new Map<string, KeptPageSize>()

/** One file drawn in one column width and theme; a page reflows when either changes. */
export const pageSizeKey = (fileId: string, columnWidth: number, theme: PageTheme) =>
  `${fileId}|${Math.round(columnWidth)}|${theme}`

/** The size a row drew its page at last, so a row that remounts while scrolling starts there. */
export const keptPageSize = (key: string): KeptPageSize | undefined => keptSizes.get(key)

export function keepPageSize(key: string, size: KeptPageSize): void {
  keptSizes.delete(key)
  keptSizes.set(key, size)
  // Oldest first in a Map, so the front is what was drawn longest ago.
  if (keptSizes.size > KEPT_SIZES) keptSizes.delete(keptSizes.keys().next().value!)
}

/** Forgets every kept size; for tests. */
export const clearKeptPageSizes = () => keptSizes.clear()

export type PageMessage = { kind: 'size'; size: PageSize } | { kind: 'link'; url: string }

/** Far beyond any size or link report; anything longer is not worth parsing. */
const MAX_MESSAGE_CHARS = 8_192

/**
 * One message from the WebView's bridge. The page is untrusted, and on iOS it can reach
 * the native handler without the bridge, so the text is parsed defensively and only a
 * well formed size report or an http, https or mailto link comes through.
 */
export function readPageMessage(raw: unknown): PageMessage | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_CHARS) return undefined
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return undefined
  }
  const size = readPageSize(data)
  if (size !== undefined) return { kind: 'size', size }
  const url = readPageLink(data)
  return url === undefined ? undefined : { kind: 'link', url }
}

/**
 * Where the WebView may go: the wrapper itself in the top frame, and the page's own
 * `srcdoc` document (or the blank one before it) in a sub frame. Everything else, the
 * page's links included, is refused; links reach the app as `manor:open` instead. iOS
 * calls a request top frame when its URL is the main document's, so a request without
 * the flag counts as top frame, the stricter side.
 */
export function allowsPageNavigation(request: { url: string; isTopFrame?: boolean }, wrapperUrl: string): boolean {
  if (request.isTopFrame === false) return request.url === 'about:srcdoc' || request.url === 'about:blank'
  return sameUrl(request.url, wrapperUrl)
}

/** The same address, allowing for WebKit writing it back in its normal form. */
function sameUrl(a: string, b: string): boolean {
  if (a === b) return true
  try {
    return new URL(a).href === new URL(b).href
  } catch {
    return false
  }
}

/**
 * The script the WebView runs in the wrapper's top frame before it loads. The wrapper
 * has no script of its own and its page posts to `window.top`, so this forwards what
 * the wrapper's own frame posts, and nothing else, to the app.
 */
export const PAGE_BRIDGE_SCRIPT =
  '(function(){window.addEventListener("message",function(e){' +
  'if(e.source===null||e.source!==window.frames[0])return;' +
  'try{window.ReactNativeWebView.postMessage(JSON.stringify(e.data))}catch(x){}' +
  '})})();true;'

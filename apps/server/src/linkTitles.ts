import { lookup as dnsLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { LINK_TITLE_CHARS, LINK_TITLE_URL_CHARS, webLinkOrigin } from '@manor/contracts'
import { createGuardedLookup, isPrivateAddress } from './remoteImages.js'
import { setLru } from './setLru.js'

const TIMEOUT_MS = 5_000
const MAX_REDIRECTS = 3
/** A title sits in the head; a page that has not shown one by here has none worth waiting for. */
const MAX_BYTES = 512 * 1024
const MAX_KEPT = 1_024
const TITLE_TTL_MS = 24 * 60 * 60_000
const MISSING_TTL_MS = 60 * 60_000
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1'
const USER_AGENT = 'Mozilla/5.0 (compatible; Manor link preview)'
const HTML_TYPES = /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i

export interface LinkTitles {
  /** Each address's page title, null when it has none or the Mac will not or could not read it. */
  titles(urls: readonly string[]): Promise<{ url: string; title: string | null }[]>
}

/**
 * The address a title may be fetched from: a page on the public web, without a user
 * name or password in it. Anything else answers null without a request.
 */
function fetchable(href: string): URL | undefined {
  if (href.length > LINK_TITLE_URL_CHARS || webLinkOrigin(href) === undefined) return undefined
  const url = new URL(href)
  return url.username === '' && url.password === '' ? url : undefined
}

/**
 * Page titles for the web links a client shows, read by the Mac from the page itself so
 * no preview service learns which pages a chat cites. The same gates as the image proxy:
 * no cookies, no referrer and none of the client's headers; only public addresses,
 * checked on every redirect and again at connect time so DNS cannot swap one in; a
 * deadline over the whole fetch and a cap on what is read. Only an HTML page counts, and
 * only its head is read. Answers are kept, a missing title included, like site icons.
 */
export function createLinkTitles(options: {
  allowPrivateHosts?: boolean
  timeoutMs?: number
  /** Tests name a site that resolves to their loopback upstream. */
  lookup?: typeof dnsLookup
} = {}): LinkTitles {
  const allowPrivate = options.allowPrivateHosts === true
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS
  const guardedLookup = createGuardedLookup(options.lookup ?? dnsLookup, allowPrivate)
  const kept = new Map<string, { title: string | null; until: number }>()
  const inflight = new Map<string, Promise<string | null>>()

  const fetchTitle = (start: URL): Promise<string | null> => new Promise((resolve) => {
    let settled = false
    let current: http.ClientRequest | undefined
    const finish = (title: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      current?.destroy()
      resolve(title)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)

    const hop = (url: URL, redirects: number) => {
      const host = url.hostname.replace(/^\[|\]$/g, '')
      if (!allowPrivate && isIP(host) !== 0 && isPrivateAddress(host)) return finish(null)
      const client = url.protocol === 'https:' ? https : http
      current = client.get(url, { headers: { accept: ACCEPT, 'user-agent': USER_AGENT }, lookup: guardedLookup }, (response) => {
        const status = response.statusCode ?? 0
        const location = response.headers.location
        if (status >= 300 && status < 400 && location !== undefined) {
          // Dropped, not drained: a redirect's body would otherwise outlive the deadline.
          response.destroy()
          let next: URL | undefined
          try {
            next = redirects < MAX_REDIRECTS ? fetchable(new URL(location, url).href) : undefined
          } catch {
            next = undefined
          }
          if (next === undefined) return finish(null)
          hop(next, redirects + 1)
          return
        }
        const type = response.headers['content-type'] ?? ''
        if (status !== 200 || !HTML_TYPES.test(type)) {
          response.resume()
          return finish(null)
        }
        const chunks: Buffer[] = []
        let length = 0
        const done = () => finish(pageTitle(decodePage(Buffer.concat(chunks), type)))
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          length += chunk.length
          // The head is read; the rest of the page is not needed.
          if (length >= MAX_BYTES || /<\/title\s*>|<body[\s>]/i.test(chunk.toString('latin1'))) done()
        })
        response.on('end', done)
        response.on('error', () => finish(null))
      })
      current.on('error', () => finish(null))
    }
    hop(start, 0)
  })

  const titleOf = async (href: string): Promise<string | null> => {
    const url = fetchable(href)
    if (url === undefined) return null
    const known = kept.get(href)
    if (known !== undefined && known.until > Date.now()) return known.title
    const running = inflight.get(href)
    if (running !== undefined) return running
    const started = fetchTitle(url).finally(() => inflight.delete(href))
    inflight.set(href, started)
    const title = await started
    setLru(kept, href, { title, until: Date.now() + (title === null ? MISSING_TTL_MS : TITLE_TTL_MS) }, MAX_KEPT)
    return title
  }

  return {
    titles: (urls) => Promise.all([...new Set(urls)].map(async (url) => ({ url, title: await titleOf(url).catch(() => null) }))),
  }
}

/** The page's text, in the charset its header or its own `<meta>` names, UTF-8 otherwise. */
function decodePage(bytes: Buffer, contentType: string): string {
  const head = bytes.subarray(0, 4_096).toString('latin1')
  const label = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
    ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1]
    ?? 'utf-8'
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', middot: '·', bull: '•', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™' }

const decodeEntities = (text: string) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
  const code = hex !== undefined ? Number.parseInt(hex, 16) : decimal !== undefined ? Number.parseInt(decimal, 10) : undefined
  if (code !== undefined) return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ''
  return NAMED[name!.toLowerCase()] ?? whole
})

const HEAD_TAG = /<(title|svg|meta)(?=[\s>/])/gi
const META_TITLE = /^<meta\s[^>]*(?:property|name)\s*=\s*["'](?:og:title|twitter:title)["']/i
const CONTENT = /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i
/** Far above any real title or card tag, so what is matched below stays small. */
const MAX_TAG_CHARS = 4_096

/**
 * The head's first complete `<title>`, else its first card title. The page is a stranger's
 * and this runs on the server's own thread, so it walks the head once: a tag that never
 * closes ends the search for its kind instead of being looked for again from every start.
 */
function rawTitle(head: string): string | undefined {
  const closing = { title: /<\/title\s*>/gi, svg: /<\/svg>/gi }
  const missing = new Set<string>()
  let card: string | undefined
  HEAD_TAG.lastIndex = 0
  for (let tag = HEAD_TAG.exec(head); tag !== null; tag = HEAD_TAG.exec(head)) {
    const kind = tag[1]!.toLowerCase() as 'title' | 'svg' | 'meta'
    if (missing.has(kind)) continue
    const end = head.indexOf('>', tag.index)
    if (end === -1) break
    if (kind === 'meta') {
      const text = card === undefined && end - tag.index < MAX_TAG_CHARS ? head.slice(tag.index, end + 1) : ''
      const content = META_TITLE.test(text) ? CONTENT.exec(text) : null
      card = content?.[1] ?? content?.[2] ?? card
      HEAD_TAG.lastIndex = end + 1
      continue
    }
    closing[kind].lastIndex = end + 1
    const close = closing[kind].exec(head)
    if (close === null) missing.add(kind)
    else if (kind === 'title') return head.slice(end + 1, Math.min(close.index, end + 1 + MAX_TAG_CHARS))
    // A drawing's own title is not the page's.
    else HEAD_TAG.lastIndex = close.index + close[0].length
  }
  return card
}

/**
 * The title a page gives itself: its `<title>`, else its `og:title` or `twitter:title`,
 * with character references decoded, whitespace folded and cut to `LINK_TITLE_CHARS`.
 * Null when the page names none. An `<svg>`'s own `<title>` sits in the body and is not read.
 */
export function pageTitle(html: string): string | null {
  const raw = rawTitle(html.split(/<body[\s>]/i)[0] ?? html)
  if (raw === undefined) return null
  const title = decodeEntities(raw.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
  if (title === '') return null
  return title.length <= LINK_TITLE_CHARS ? title : `${title.slice(0, LINK_TITLE_CHARS - 1).trimEnd()}…`
}

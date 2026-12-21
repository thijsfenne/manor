/**
 * Where the Manor server serves a linked site's icon. Same origin as the page, like
 * `REMOTE_IMAGE_PATH`, so the page CSP stays closed and the phone asks the Mac.
 */
export const REMOTE_FAVICON_PATH = '/media/favicon'

const MAX_URL_CHARS = 2_000
/** The longest address a client asks a title for; a longer one keeps its short form. */
export const LINK_TITLE_URL_CHARS = MAX_URL_CHARS
/** Addresses per `get_link_titles`; a reply full of sources asks in a few rounds. */
export const LINK_TITLES_PER_REQUEST = 24
/** A page title is cut to this many characters on the Mac. */
export const LINK_TITLE_CHARS = 160
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/

/**
 * The site a written link points at, when it is a page on the public web: plain
 * http(s) to a dotted host name. Undefined for mail, files, relative paths and the
 * machine's own or LAN addresses (`localhost`, `*.local`, IP literals), which is what
 * keeps Manor's own links and a dev server out of the source styling.
 */
export function webLinkOrigin(href: string | undefined): string | undefined {
  if (href === undefined || href.length > MAX_URL_CHARS) return undefined
  try {
    const url = new URL(href.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    const host = url.hostname
    if (!host.includes('.') || host.startsWith('[') || IPV4.test(host)) return undefined
    if (host.endsWith('.localhost') || host.endsWith('.local')) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

/** What a client loads for a web link's icon, or undefined when the link is not a web page. */
export function faviconSource(href: string | undefined): string | undefined {
  const origin = webLinkOrigin(href)
  return origin === undefined ? undefined : `${REMOTE_FAVICON_PATH}?site=${encodeURIComponent(origin)}`
}

/**
 * A bare address, the way a sentence reads it: the host without `www.`, then the path
 * without its query or fragment, shortened in the middle when it runs long. What a link
 * shows while its page title loads, and for good when the page has none.
 */
export function shortUrl(href: string, maxChars = 48): string {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }
  const host = url.hostname.replace(/^www\./, '')
  let path = url.pathname.replace(/\/+$/, '')
  try {
    path = decodeURI(path)
  } catch {
    // A malformed escape stays as written.
  }
  const whole = `${host}${path}`
  if (whole.length <= maxChars) return whole
  const room = Math.max(0, maxChars - host.length - 2)
  if (room < 8) return `${whole.slice(0, maxChars - 1)}…`
  const tail = path.slice(path.lastIndexOf('/'))
  if (tail.length + 1 < room) return `${host}/…${tail}`
  return `${host}${path.slice(0, room)}…`
}

/**
 * True when a link shows its own address rather than words of its own: a bare
 * `https://…`, GFM's `www.` autolink or `<https://…>`. Only those take the page's title;
 * a link written with its own text keeps that text.
 */
export function isBareLink(href: string | undefined, label: string): boolean {
  if (href === undefined) return false
  const shown = label.trim()
  return shown === href || `http://${shown}` === href
}

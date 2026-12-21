import { isBareLink, shortUrl } from '@manor/contracts'

/**
 * The words a web link in a chat shows. One written with its own text keeps it; a bare
 * address reads as its page's title, and as the short address while that is unknown or
 * when the page has none. Display only, the message keeps what was written.
 */
export function webLinkLabel(href: string, label: string, title: string | null | undefined): string {
  if (!isBareLink(href, label)) return label
  // An address has no spaces, so a zero-width space after each slash lets it wrap there,
  // as a sentence does between words; held whole it would jump to the next line.
  return title || shortUrl(href).replace(/\//g, '/\u200b')
}

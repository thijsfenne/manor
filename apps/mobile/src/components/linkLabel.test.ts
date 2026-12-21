import { describe, expect, it } from 'vitest'
import { webLinkLabel } from './linkLabel'

describe('webLinkLabel', () => {
  it('keeps the words a link was written with, whatever the page is called', () => {
    expect(webLinkLabel('https://healio.com/a', 'Healio, IBD flares', 'A title')).toBe('Healio, IBD flares')
  })

  it('names a bare address by its page title, the www. spelling too', () => {
    expect(webLinkLabel('https://healio.com/a', 'https://healio.com/a', 'IBD flares')).toBe('IBD flares')
    expect(webLinkLabel('http://www.healio.com', 'www.healio.com', 'Healio')).toBe('Healio')
  })

  it('shows the short address while the title is unknown or when there is none', () => {
    for (const title of [undefined, null, '']) {
      expect(webLinkLabel('https://www.healio.com/news/a?utm=1', 'https://www.healio.com/news/a?utm=1', title)).toBe('healio.com/\u200bnews/\u200ba')
    }
  })
})

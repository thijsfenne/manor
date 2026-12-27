import { describe, expect, it } from 'vitest'
import { plainDraftText, plainNotificationText, plainPreview } from './plainPreview'

describe('angle brackets that are not HTML', () => {
  it.each([
    ['Mail Ada <ada@example.com> today', 'Mail Ada <ada@example.com> today'],
    ['if a < b and c > d then stop', 'if a < b and c > d then stop'],
    ['Run `git switch <branch>` first', 'Run git switch <branch> first'],
    ['It returns `Promise<string>`', 'It returns Promise<string>'],
  ])('keeps the words of %s', (text, expected) => {
    expect(plainPreview(text)).toBe(expected)
    expect(plainNotificationText(text)).toBe(expected)
    expect(plainDraftText(text)).toBe(expected)
  })

  it('drops a bracketed link target whole, parentheses included', () => {
    expect(plainPreview('See [report](</Users/sam/My docs/report (1).pdf>) now')).toBe('See report now')
  })

  it('still removes formatting tags and comments', () => {
    expect(plainDraftText('See <b>you</b><br/>on <a href="https://manor.test/x">Thursday</a><!-- note -->.')).toBe('See youon Thursday.')
    expect(plainPreview('<DETAILS open><summary>More</summary>text</DETAILS>')).toBe('Moretext')
  })
})

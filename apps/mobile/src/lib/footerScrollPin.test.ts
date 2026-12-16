import { describe, expect, it } from 'vitest'
import { footerPin } from './footerScrollPin'

const at = { measured: true, atEnd: true, hasRows: true }

describe('the thread under a footer that changes height', () => {
  it('follows the first measurement without freezing, also when it is under the estimate', () => {
    expect(footerPin({ ...at, previous: 120, next: 86, measured: false })).toBe('follow')
    expect(footerPin({ ...at, previous: 120, next: 120, measured: false })).toBe('follow')
  })

  it('follows a footer that grows, as when a decision bar appears over the composer', () => {
    expect(footerPin({ ...at, previous: 86, next: 190 })).toBe('follow')
  })

  it('freezes for a footer that shrinks, as when a card closes', () => {
    expect(footerPin({ ...at, previous: 190, next: 86 })).toBe('freeze')
  })

  it('leaves the thread alone when the height stayed, the reader is elsewhere or it is empty', () => {
    expect(footerPin({ ...at, previous: 86, next: 86 })).toBeNull()
    expect(footerPin({ ...at, previous: 86, next: 190, atEnd: false })).toBeNull()
    expect(footerPin({ ...at, previous: 190, next: 86, hasRows: false })).toBeNull()
  })
})

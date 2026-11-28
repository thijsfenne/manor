import { describe, expect, it } from 'vitest'
import { noticeTitleLines } from './notices'

describe('noticeTitleLines', () => {
  it('gives a direct message reply three lines and every other notice one', () => {
    expect(noticeTitleLines({ face: 'marlow' })).toBe(3)
    expect(noticeTitleLines({})).toBe(1)
  })
})

import { describe, expect, it } from 'vitest'
import { labelOn } from './EditorStage'

describe('a frame name over a canvas colour', () => {
  it('goes toward white on a dark or saturated blue canvas and toward black on a bright green or grey one', () => {
    expect(labelOn('#1155cc', false)).toContain('white')
    expect(labelOn('#2a3b5c', true)).toContain('white')
    expect(labelOn('#00da00', true)).toContain('black')
    expect(labelOn('#8b8b8b', false)).toContain('black')
  })
})

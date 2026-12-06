import { describe, expect, it } from 'vitest'
import { firstBlinkIn } from './faceMotion'

describe('firstBlinkIn', () => {
  it('keeps the beat of the library blink, which closes at 97.2% of its period', () => {
    expect(firstBlinkIn(5000, 0)).toBeCloseTo(4860)
    // A face that starts 1000ms into its period, as the library's negative delay puts it.
    expect(firstBlinkIn(5000, -1000)).toBeCloseTo(3860)
    // Already past the close: the next one comes a period later.
    expect(firstBlinkIn(5000, -4900)).toBeCloseTo(4960)
  })
})

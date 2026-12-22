import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = resolve(import.meta.dirname, '../../mobile/src')
const endless = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx'))
  .map((file) => ({ file, code: readFileSync(join(src, file), 'utf8') }))
  .filter(({ code }) => /withRepeat\(|animationIterationCount: 'infinite'/.test(code))

/**
 * Reanimated commits the whole screen on every frame anything animates, also behind another
 * tab, so one endless loop nobody sees keeps the phone at 10 to 20% CPU for hours.
 */
describe('endless motion on the phone', () => {
  it('waits on useSeen wherever it is', () => {
    expect(endless.map(({ file }) => file)).toContain('components/Blobatar.tsx')
    expect(endless.filter(({ code }) => !/useSeen\(\)/.test(code)).map(({ file }) => file)).toEqual([])
  })
})

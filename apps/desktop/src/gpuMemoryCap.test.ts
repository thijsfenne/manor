import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

// A cap on GPU memory saves RAM by leaving parts of a full screen Retina window blank.
// No DOM or unit test can see that, so the switch itself is refused.
it('starts Chromium without a cap on GPU memory', () => {
  const main = readFileSync(path.join(__dirname, 'main.ts'), 'utf8')
  const switches = [...main.matchAll(/appendSwitch\(\s*['"`]([^'"`]+)/g)].map((match) => match[1])
  expect(switches).toContain('js-flags')
  expect(switches).not.toContain('force-gpu-mem-available-mb')
})

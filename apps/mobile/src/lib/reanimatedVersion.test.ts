import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'

// Before 4.5.3 Reanimated forgot where a settled animation ended when JavaScript did not run
// for a second right after it (the app in the background, or a busy thread). The next render
// then put the composer back where the keyboard had been, open or closed. Expo's own list
// still names 4.5.1, so `expo install --fix` would bring that back.
it('keeps a Reanimated that hands every settled style to React', () => {
  const manifest = createRequire(import.meta.url).resolve('react-native-reanimated/package.json')
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
  expect(major * 1e6 + minor * 1e3 + patch, version).toBeGreaterThanOrEqual(4_005_003)
})

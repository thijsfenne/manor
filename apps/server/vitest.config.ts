import { configDefaults, defineConfig } from 'vitest/config'

/**
 * `globalSetup` and `setupFiles`, and review probes left out: they run only through
 * vitest.review.config.ts. A folder in eval/ is a case's starting files, not a test of Manor. The 20 s test timeout is for the pre-commit hook and for
 * machines shared with other Sessions: file-listing and git tests that finish in
 * under a second idle hit vitest's 5 s default at load 50. CI gets more, because its Intel Mac
 * runner takes several times as long as the Mac these tests are written on.
 */
export default defineConfig({
  test: {
    testTimeout: process.env.CI ? 90_000 : 20_000,
    globalSetup: ['./test/tempFolder.ts'],
    setupFiles: ['./test/setup.ts'],
    exclude: [...configDefaults.exclude, '**/.review/**', 'eval/**'],
  },
})

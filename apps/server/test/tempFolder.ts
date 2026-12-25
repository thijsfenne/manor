import { mkdtempSync, rmSync } from 'node:fs'

/**
 * One temp folder for the whole run, removed when it ends. `os.tmpdir()` reads `TMPDIR`
 * and the workers inherit it, so every folder a test or a child process makes lands in
 * here and no test has to clean up after itself. It sits in `/tmp`, not below the current
 * temp folder: the commit hook already runs in a deep one, and one level more takes the
 * sockets of child processes past the 104 characters macOS allows.
 */
export default function setup(): () => void {
  const before = process.env.TMPDIR
  const run = mkdtempSync('/tmp/manor-tests-')
  process.env.TMPDIR = run
  process.env.MANOR_TEST_TMPDIR = run
  return () => {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    delete process.env.MANOR_TEST_TMPDIR
    // A child that is still closing down can write while this runs, hence the retries.
    rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

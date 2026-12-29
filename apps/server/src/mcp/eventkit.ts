import { execFile } from 'node:child_process'

/**
 * Manor's own EventKit helper (apps/desktop/native/eventkit), which reaches Apple
 * Calendar and Reminders behind one macOS prompt in Manor's name.
 *
 * The desktop app passes the server its path. A connector gets that path as an
 * argument, never as an env key: the row is re-derived at every start, so a path from
 * another build cannot stay behind in it.
 */
export const EVENTKIT_HELPER_ENV = 'MANOR_EVENTKIT_HELPER'
const FLAG = '--eventkit'
const TIMEOUT_MS = 30_000

export const eventkitArgs = (helper: string): string[] => [FLAG, helper]

/** The helper this connector process was started with; undefined in every other process. */
export function eventkitHelper(argv: readonly string[] = process.argv): string | undefined {
  const at = argv.indexOf(FLAG)
  return at === -1 ? undefined : argv[at + 1]
}

/** One helper command, its JSON answer parsed. A failure carries the helper's own line. */
export function runEventkit(helper: string, args: readonly string[], timeout = TIMEOUT_MS): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(helper, [...args], { timeout, maxBuffer: 64 * 1024 * 1024, env: {} }, (error, stdout, stderr) => {
      if (error !== null) {
        reject(new Error(error.killed ? 'macOS gave no answer in time.' : stderr.trim().replace(/^Error:\s*/, '').slice(0, 300) || 'The Mac did not answer.'))
        return
      }
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new Error('The Mac gave an answer Manor cannot read.'))
      }
    })
  })
}

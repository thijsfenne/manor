import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** For tests that start the real server process, from source or as the shipped bundle. */
export const serverDir = fileURLToPath(new URL('..', import.meta.url))

/**
 * A checkout can hold the developer's own `apps/server/.env`, and the server started
 * from source reads it. Every key that file names is passed in empty, which wins over
 * the file, so the run is a stranger's first launch whoever's checkout it is in, and
 * it never reaches for that developer's database, vault or accounts.
 */
export function withoutCheckoutSettings(): NodeJS.ProcessEnv {
  let text = ''
  try { text = readFileSync(path.join(serverDir, '.env'), 'utf8') } catch { return {} }
  const keys = text.split('\n').flatMap((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1] ?? [])
  return Object.fromEntries(keys.map((key) => [key, '']))
}

export const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address()
    probe.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no port'))))
  })
})

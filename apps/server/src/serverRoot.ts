import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The folder that holds the server's own read-only files: the SQL migrations, the
 * default Auto rules, the compiled connector servers. Run from source it is the
 * package folder. In a bundle (`scripts/build-bundle.mjs`) the one entry file sits in
 * `<bundle>/dist`, so the same "one folder up" lands on the bundle's root. Every file
 * lookup goes through here: a module that resolved against its own location would
 * point somewhere else once the bundler folded it into the entry file.
 */
export const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')

/** A path inside the server's own files. */
export const serverFile = (...parts: string[]): string => path.join(SERVER_ROOT, ...parts)

/**
 * Whether this bundled server runs out of a local checkout (such as the stable
 * LaunchAgent) rather than inside a packaged desktop app.
 */
export function hasCheckoutServerDir(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.MANOR_CHECKOUT_SERVER_DIR ?? '').trim() !== ''
}

/**
 * The checkout's `apps/server` folder when a bundled server runs from one, or
 * `SERVER_ROOT` otherwise. Keeps `.env`, default `data/`, and `auto-runtime.json`
 * in the checkout instead of inside the replaceable bundle folder, while packaged
 * app bundles leave `MANOR_CHECKOUT_SERVER_DIR` unset.
 */
export function checkoutServerDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.MANOR_CHECKOUT_SERVER_DIR ?? '').trim()
  return configured !== '' ? path.resolve(configured) : SERVER_ROOT
}

/** A path inside the checkout's server package, or `SERVER_ROOT` when not in one. */
export const checkoutFile = (...parts: string[]): string => path.join(checkoutServerDir(), ...parts)

/** What the bundle was built from. Absent when the server runs from source. */
export interface BuildInfo {
  version: string
  commit: string
}

/**
 * Written by the bundle build next to the entry file. Its presence is what "bundled"
 * means: the server's folder is then read-only and part of an app, so nothing may be
 * written beside it and there is no checkout to ask git about.
 */
export function readBuildInfo(root: string = SERVER_ROOT): BuildInfo | undefined {
  const file = path.join(root, 'build-info.json')
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BuildInfo>
    return { version: String(parsed.version ?? 'unknown'), commit: String(parsed.commit ?? 'unknown') }
  } catch {
    return { version: 'unknown', commit: 'unknown' }
  }
}

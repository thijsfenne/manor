// Compiles native/ComposerSuggestion.swift to dist/native/composer-suggestion, the helper
// behind `window.manorSuggestions`. Part of `pnpm build`; the app itself never compiles.
// A machine that cannot build it (not a Mac, no developer tools, an SDK before macOS 26)
// skips it, and the app then offers no suggestions. A source that does not compile fails.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'native/ComposerSuggestion.swift')
const output = path.join(root, 'dist/native/composer-suggestion')
const MACOS = 26

/** Trimmed stdout, or null when the command is missing or failed. */
function read(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

function skipReason() {
  if (process.platform !== 'darwin') return 'not a Mac'
  // Asked first: without developer tools `xcrun` opens an install dialog, this does not.
  if (read('/usr/bin/xcode-select', ['-p']) === null) return 'no Xcode developer tools'
  const sdk = read('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'])
  if (sdk === null || !(Number.parseInt(sdk, 10) >= MACOS)) return `no macOS ${MACOS} SDK (found ${sdk ?? 'none'})`
  return null
}

// Removed first, so a skipped or failed build leaves no stale helper, and because macOS
// kills a signed binary that was overwritten in place.
rmSync(path.dirname(output), { recursive: true, force: true })
const reason = skipReason()
if (reason !== null) {
  console.log(`[native] skipped the composer suggestion helper: ${reason}`)
} else {
  mkdirSync(path.dirname(output), { recursive: true })
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  const { status } = spawnSync('/usr/bin/xcrun', [
    '--sdk', 'macosx', 'swiftc', '-parse-as-library', '-O', '-target', `${arch}-apple-macosx${MACOS}.0`, source, '-o', output,
  ], { stdio: 'inherit' })
  if (status !== 0) process.exit(1)
  console.log(`[native] built ${path.relative(root, output)}`)
}

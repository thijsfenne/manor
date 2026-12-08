import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')
const CONF_PATH = path.join(REPO, 'scripts', 'node-toolchain.conf')

/** Parses a `KEY=VALUE` toolchain config file, skipping blanks and comments. */
export function parseToolchainConf(filePath: string = CONF_PATH): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx > 0) result[trimmed.slice(0, idx)] = trimmed.slice(idx + 1)
  }
  return result
}

/**
 * Seeds a fake Manor-owned Node + pnpm toolchain under `<home>/.manor/tools/node`
 * matching the repo's pinned versions so LaunchAgent tests run completely offline.
 */
export function seedFakeManorNode(home: string): string {
  const conf = parseToolchainConf()
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const versionName = `v${conf.NODE_VERSION}`
  const nodeRoot = path.join(home, '.manor', 'tools', 'node')
  const binDir = path.join(nodeRoot, versionName, 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, 'node'), '#!/bin/sh\necho v22\n')
  writeFileSync(path.join(binDir, 'pnpm'), '#!/bin/sh\necho 10\n')
  chmodSync(path.join(binDir, 'node'), 0o755)
  chmodSync(path.join(binDir, 'pnpm'), 0o755)
  writeFileSync(
    path.join(nodeRoot, versionName, '.manor-toolchain.json'),
    JSON.stringify({ node: conf.NODE_VERSION, pnpm: conf.PNPM_VERSION, arch }),
  )
  symlinkSync(versionName, path.join(nodeRoot, 'current'))
  return path.join(nodeRoot, 'current', 'bin')
}

/** Seeds a fake competing app's Node and pnpm directory that fails if ever executed. */
export function seedCompetingNodeBin(root: string): string {
  const binDir = path.join(root, 'other-app', 'node', 'bin')
  mkdirSync(binDir, { recursive: true })
  writeFileSync(path.join(binDir, 'node'), '#!/bin/sh\nexit 1\n')
  writeFileSync(path.join(binDir, 'pnpm'), '#!/bin/sh\nexit 1\n')
  chmodSync(path.join(binDir, 'node'), 0o755)
  chmodSync(path.join(binDir, 'pnpm'), 0o755)
  return binDir
}

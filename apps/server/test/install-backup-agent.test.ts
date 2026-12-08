import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { seedCompetingNodeBin, seedFakeManorNode } from './manorNodeFixture.js'

const REPO = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')

let tmpDir: string | undefined
afterEach(() => {
  if (tmpDir !== undefined) {
    rmSync(tmpDir, { recursive: true, force: true })
    tmpDir = undefined
  }
})

describe('install-backup-agent', () => {
  it('writes a PATH and ProgramArguments pointing at Manor\'s own Node and pnpm, ignoring another app on PATH', () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'manor-backup-agent-'))
    const home = path.join(tmpDir, 'home')
    const otherBin = seedCompetingNodeBin(tmpDir)
    const manorBin = seedFakeManorNode(home)
    const script = fileURLToPath(new URL('../scripts/install-backup-agent.sh', import.meta.url))
    execFileSync('bash', [script], {
      env: {
        ...process.env,
        HOME: home,
        MANOR_TOOLS_DIR: '',
        PATH: `${otherBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      },
    })
    const plist = readFileSync(
      path.join(home, 'Library/LaunchAgents/com.thijsfenne.manor-backup.plist'),
      'utf8',
    )
    const match = plist.match(/<key>PATH<\/key>\s*<string>([^<]+)<\/string>/)
    expect(match?.[1]).toBeTruthy()
    const dirs = match?.[1]?.split(':') ?? []
    expect(dirs[0]).toBe(manorBin)
    expect(existsSync(path.join(dirs[0]!, 'node'))).toBe(true)
    expect(plist).not.toContain(otherBin)
    // The package script, not tsx directly: that is what loads apps/server/.env.
    const args = [...(plist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1])
    expect(args[0]).toBe(path.join(manorBin, 'pnpm'))
    expect(args.slice(1)).toEqual(['--filter', '@manor/server', 'backup:sqlite'])
    expect(plist).toContain(`<key>WorkingDirectory</key>\n  <string>${REPO}</string>`)
  })
})

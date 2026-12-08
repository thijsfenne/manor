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

describe('install-stable-agent', () => {
  it('writes the built-server agent by default and supports --source rollback using Manor\'s own Node', () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'manor-stable-agent-'))
    const home = path.join(tmpDir, 'home')
    const otherBin = seedCompetingNodeBin(tmpDir)
    const manorBin = seedFakeManorNode(home)
    const script = fileURLToPath(new URL('../scripts/install-stable-agent.sh', import.meta.url))
    const plistPath = path.join(home, 'Library/LaunchAgents/com.thijsfenne.manor.plist')
    const env = {
      ...process.env,
      HOME: home,
      MANOR_TOOLS_DIR: '',
      PATH: `${otherBin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    }

    execFileSync('bash', [script], { env })
    const builtPlist = readFileSync(plistPath, 'utf8')
    const builtArgs = [...(builtPlist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1])
    expect(builtArgs).toEqual(['/bin/bash', `${REPO}/apps/server/scripts/stable-serve.sh`])
    const dirs = builtPlist.match(/<key>PATH<\/key>\s*<string>([^<]+)<\/string>/)?.[1]?.split(':') ?? []
    expect(dirs[0]).toBe(manorBin)
    expect(existsSync(path.join(dirs[0]!, 'node'))).toBe(true)
    expect(builtPlist).not.toContain(otherBin)
    expect(builtPlist).toContain(`<key>WorkingDirectory</key>\n  <string>${REPO}</string>`)
    expect(builtPlist).toContain('<key>MANOR_ROUTINES</key>')
    expect(builtPlist).toContain('<key>MANOR_OWN_NODE</key>\n    <string>1</string>')

    execFileSync('bash', [script, '--source'], { env })
    const sourcePlist = readFileSync(plistPath, 'utf8')
    const sourceArgs = [...(sourcePlist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1])
    // `--source` rolls back to `stable:serve:source`, never `dev:stable`, and uses Manor's pnpm.
    expect(sourceArgs).toEqual([path.join(manorBin, 'pnpm'), 'stable:serve:source'])
    expect(sourcePlist).not.toContain(otherBin)
  })
})

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('install-stable-agent', () => {
  it('writes the built-server agent by default and supports --source rollback', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'manor-stable-agent-'))
    const script = fileURLToPath(new URL('../scripts/install-stable-agent.sh', import.meta.url))
    const repo = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '')
    const plistPath = path.join(home, 'Library/LaunchAgents/com.thijsfenne.manor.plist')

    execFileSync('bash', [script], { env: { ...process.env, HOME: home } })
    const builtPlist = readFileSync(plistPath, 'utf8')
    const builtArgs = [...(builtPlist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1])
    expect(builtArgs).toEqual(['/bin/bash', `${repo}/apps/server/scripts/stable-serve.sh`])
    const dirs = builtPlist.match(/<key>PATH<\/key>\s*<string>([^<]+)<\/string>/)?.[1]?.split(':') ?? []
    expect(dirs.some((dir) => existsSync(path.join(dir, 'node')))).toBe(true)
    expect(builtPlist).toContain(`<key>WorkingDirectory</key>\n  <string>${repo}</string>`)
    expect(builtPlist).toContain('<key>MANOR_ROUTINES</key>')

    execFileSync('bash', [script, '--source'], { env: { ...process.env, HOME: home } })
    const sourcePlist = readFileSync(plistPath, 'utf8')
    const sourceArgs = [...(sourcePlist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1])
    // `--source` rolls back to `stable:serve:source`, never `dev:stable`.
    expect(sourceArgs.slice(1)).toEqual(['stable:serve:source'])
  })
})

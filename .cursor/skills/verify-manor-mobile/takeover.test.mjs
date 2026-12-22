/**
 * Who shuts the Simulator down after a run took over the lease of a run that died. Runs the real
 * `launch` from a copy of the skill, with stand-ins for `xcrun`, `lsof` and `pnpm`: no real
 * Simulator, lease or port is touched. The stand-in `pnpm` fails, which ends the launch.
 *
 *   node --test .cursor/skills/verify-manor-mobile/takeover.test.mjs
 */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readLease } from './lease.mjs'

const SKILL_DIR = dirname(fileURLToPath(import.meta.url))
const UDID = '00000000-0000-0000-0000-00000000AAAA'
const folders = []
after(() => { for (const folder of folders) rmSync(folder, { recursive: true, force: true }) })

/** Launches behind a dead holder while `name` is booted, and answers what `simctl` was asked. */
function launchAfterDeadRun(name, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'verify-mobile-takeover-'))
  folders.push(root)
  const skills = join(root, '.cursor/skills')
  const skill = join(skills, 'verify-manor-mobile')
  mkdirSync(skill, { recursive: true })
  mkdirSync(join(skills, 'verify-manor'))
  for (const file of readdirSync(SKILL_DIR)) if (file.endsWith('.mjs')) cpSync(join(SKILL_DIR, file), join(skill, file))
  cpSync(join(SKILL_DIR, '../verify-manor/stale-run.mjs'), join(skills, 'verify-manor/stale-run.mjs'))

  const bin = join(root, 'bin')
  const calls = join(root, 'simctl.log')
  mkdirSync(bin)
  const devices = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [{ udid: UDID, name, state: 'Booted', isAvailable: true }] } })
  const standIn = (command, body) => writeFileSync(join(bin, command), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  standIn('xcrun', `echo "$*" >> '${calls}'\ncase "$*" in *"list devices"*) echo '${devices}' ;; esac`)
  standIn('lsof', 'exit 1')
  standIn('pnpm', 'exit 1')
  standIn('maestro', 'exit 0')
  standIn('java', 'exit 0')

  const leasePath = join(root, 'lease.json')
  // The run that booted the device: its recorded process is gone, so the lease is taken over.
  const dead = { runId: 'mobile-dead', checkout: root, chatId: null, acquiredAt: 1, usedAt: 1, pids: [{ pid: 999_999, start: 'gone' }] }
  writeFileSync(leasePath, JSON.stringify({ holder: dead, waiters: [] }))

  const launch = spawnSync(process.execPath, [join(skill, 'control-manor-mobile.mjs'), 'launch'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: { HOME: root, JAVA_HOME: root, TMPDIR: tmpdir(), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, MANOR_MOBILE_VERIFY_LEASE: leasePath, ...env },
  })
  assert.match(launch.stderr, /Took over the phone verify lease/)
  assert.match(launch.stderr, /Installing mobile dependencies .* failed/)
  assert.equal(readLease(leasePath).holder, null, 'the failed launch frees the lease')
  assert.equal(existsSync(join(skill, '.run/state.json')), false)
  return readFileSync(calls, 'utf8').split('\n')
}

describe('a launch that takes over from a dead run', { skip: process.platform !== 'darwin' }, () => {
  it('shuts down the Manor Verify that run left booted', () => {
    assert.ok(launchAfterDeadRun('Manor Verify').includes(`simctl shutdown ${UDID}`))
  })

  it('leaves a booted device alone that the environment named instead', () => {
    const named = launchAfterDeadRun('My iPhone', { MANOR_MOBILE_VERIFY_SIMULATOR: 'My iPhone' })
    assert.equal(named.some((call) => /shutdown|terminate|boot /.test(call)), false)
  })
})

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Driver, ProviderAccount, ServerMessage } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { stopAllCliChildren } from '../src/drivers/childTermination.js'
import { parseClaudeAccount, parseCodexAccount } from '../src/drivers/providerAccount.js'
import { connectionState, ProviderConnectionService, type SignInProcess } from '../src/providerConnections.js'

const turn = () => { throw new Error('no turns here') }

/** A provider CLI as the service sees it: a version, a login, and a sign-in the test finishes by hand. */
function fixture(start: { version: string | null; account: ProviderAccount }) {
  const cli = { ...start }
  const sent: ServerMessage[] = []
  const exits: ((code: number | null) => void)[] = []
  let stopped = 0
  const driver: Driver = {
    startTurn: turn,
    describeRuntime: () => Promise.resolve({ command: 'claude', version: cli.version }),
    describeAccount: () => Promise.resolve(cli.account),
    signInCommand: () => Promise.resolve({ command: 'claude', args: ['auth', 'login'], env: {} }),
    installCommand: () => Promise.resolve({ command: '/bin/bash', args: ['-c', 'install'], env: {} }),
  }
  const service = new ProviderConnectionService({
    drivers: { claude: driver },
    broadcast: (message) => sent.push(message),
    startSignIn: (): SignInProcess => ({ onExit: (listener) => exits.push(listener), stop: () => { stopped += 1 } }),
  })
  const row = () => service.message().providers[0]
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { cli, sent, service, row, settle, exit: (code: number | null) => exits.shift()?.(code), stopped: () => stopped }
}

describe('provider connections', () => {
  it('puts not installed first, then a sign-in under way, then what the CLI said', () => {
    expect(connectionState({ installed: false, signedIn: true, signingIn: true })).toBe('install')
    expect(connectionState({ installed: true, signedIn: false, signingIn: true })).toBe('signing_in')
    expect(connectionState({ installed: true, signedIn: true, signingIn: false })).toBe('ready')
    expect(connectionState({ installed: true, signedIn: false, signingIn: false })).toBe('sign_in')
    expect(connectionState({ installed: true, signedIn: null, signingIn: false })).toBe('attention')
  })

  it('reports a missing CLI without asking about its login, and a silent one as needing attention', async () => {
    const missing = fixture({ version: null, account: { signedIn: true } })
    await missing.service.check()
    expect(missing.row()).toMatchObject({ state: 'install', installed: false, signedIn: null, canSignIn: false })

    const silent = fixture({ version: '2.1.0', account: { signedIn: null } })
    await silent.service.check()
    expect(silent.row()).toMatchObject({ state: 'attention', message: expect.stringContaining('Claude Code') })
  })

  it('offers a side job to a provider that is ready, silent or not asked yet, and not to one that is out', async () => {
    const unasked = fixture({ version: '2.1.0', account: { signedIn: false } })
    expect(unasked.service.usable()).toEqual(['claude'])
    await unasked.service.check()
    expect(unasked.service.usable()).toEqual([])

    for (const account of [{ signedIn: true }, { signedIn: null }]) {
      const able = fixture({ version: '2.1.0', account })
      await able.service.check()
      expect(able.service.usable()).toEqual(['claude'])
    }
    const missing = fixture({ version: null, account: { signedIn: true } })
    await missing.service.check()
    expect(missing.service.usable()).toEqual([])
  })

  it('keeps the newest answer when an older check answers last', async () => {
    const answers: ((account: ProviderAccount) => void)[] = []
    const sent: ServerMessage[] = []
    const driver: Driver = {
      startTurn: turn,
      describeRuntime: () => Promise.resolve({ command: 'claude', version: '2.1.0' }),
      describeAccount: () => new Promise((resolve) => { answers.push(resolve) }),
      signInCommand: () => Promise.resolve({ command: 'claude', args: ['auth', 'login'], env: {} }),
    }
    const exits: ((code: number | null) => void)[] = []
    const service = new ProviderConnectionService({
      drivers: { claude: driver },
      broadcast: (message) => sent.push(message),
      startSignIn: (): SignInProcess => ({ onExit: (listener) => exits.push(listener), stop: () => undefined }),
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    // A check begins while the user is still signing in, and reads the old state late.
    const check = service.check()
    await settle()
    const signIn = service.signIn('claude')
    await settle()
    exits.shift()?.(0)
    await settle()
    expect(answers).toHaveLength(3)
    // The probe after the sign-in answers first, the two older ones after it.
    answers[2]?.({ signedIn: true })
    await settle()
    answers[1]?.({ signedIn: false })
    answers[0]?.({ signedIn: false })
    await Promise.all([check, signIn])
    expect(service.message().providers[0]).toMatchObject({ state: 'ready', signedIn: true })
  })

  it('signs in through the provider command and becomes ready once the CLI says so', async () => {
    const house = fixture({ version: '2.1.0', account: { signedIn: false } })
    await house.service.check()
    expect(house.row()).toMatchObject({ state: 'sign_in', canSignIn: true })

    await house.service.signIn('claude')
    await house.service.signIn('claude')
    expect(house.row()?.state).toBe('signing_in')

    house.cli.account = { signedIn: true, account: 'someone@example.invalid', plan: 'max' }
    house.exit(0)
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'ready', account: 'someone@example.invalid', plan: 'max' })
    expect(house.row()?.message).toBeUndefined()
    expect(house.sent.at(-1)).toEqual(house.service.message())
  })

  it('says so when the sign-in ended without a login, and clears that on the next try', async () => {
    const house = fixture({ version: '2.1.0', account: { signedIn: false } })
    await house.service.signIn('claude')
    house.service.cancel('claude')
    expect(house.stopped()).toBe(1)
    house.exit(null)
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'sign_in', message: 'Sign in did not finish. Try again.' })

    await house.service.signIn('claude')
    expect(house.row()?.message).toBeUndefined()
  })
})

describe('an account with a problem of its own', () => {
  const problem = { kind: 'limit' as const, message: 'Spent for now.' }

  it('shows a limit, a restriction or a need for attention in the provider\'s words, and gives it no side job', async () => {
    for (const kind of ['limit', 'restricted'] as const) {
      const house = fixture({ version: '2.1.0', account: { signedIn: true, problem: { kind, message: 'Spent for now.' } } })
      await house.service.check()
      expect(house.row()).toMatchObject({ state: kind, signedIn: true, message: 'Spent for now.' })
      expect(house.service.usable()).toEqual([])
    }
    const old = fixture({ version: '1.0.0', account: { signedIn: null, problem: { kind: 'attention', message: 'Too old.' } } })
    await old.service.check()
    expect(old.row()).toMatchObject({ state: 'attention', message: 'Too old.' })
  })

  it('asks to sign in before it mentions a limit', () => {
    expect(connectionState({ installed: true, signedIn: false, signingIn: false, problem })).toBe('sign_in')
    expect(connectionState({ installed: false, signedIn: null, signingIn: false, problem })).toBe('install')
  })
})

describe('a subscription that ended', () => {
  const signedIn = { version: '2.1.0', account: { signedIn: true, canSignOut: true } }

  it('keeps the login and its sign-out, says why, and comes back by itself', async () => {
    const house = fixture(signedIn)
    await house.service.check()
    house.service.noteSubscription('claude', 'ended')
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'restricted', planEnded: true, signedIn: true, canSignOut: true, message: expect.stringContaining('no active subscription') })
    expect(house.sent.at(-1)).toEqual(house.service.message())
    expect(house.service.usable()).toEqual([])

    // A later check that says nothing about the plan leaves it as it was.
    await house.service.check()
    expect(house.row()?.planEnded).toBe(true)

    house.service.noteSubscription('claude', 'active')
    await house.settle()
    expect(house.row()?.state).toBe('ready')
    expect(house.row()).not.toHaveProperty('planEnded')
    expect(house.row()?.message).toBeUndefined()
  })

  it('is forgotten when the account signs out', async () => {
    const house = fixture(signedIn)
    house.service.noteSubscription('claude', 'ended')
    await house.settle()
    house.cli.account = { signedIn: false, canSignOut: true }
    await house.service.check()
    expect(house.row()).toMatchObject({ state: 'sign_in' })
    house.cli.account = signedIn.account
    await house.service.check()
    expect(house.row()?.state).toBe('ready')
  })
})

describe('the regular check', () => {
  it('sees a sign-out done in a terminal while a client stays connected, and rests when nobody is', async () => {
    vi.useFakeTimers()
    try {
      const house = fixture({ version: '2.1.0', account: { signedIn: true } })
      house.service.start()
      house.service.setClientCount(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(house.row()?.state).toBe('ready')
      house.cli.account = { signedIn: false }
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(house.row()?.state).toBe('sign_in')

      house.service.setClientCount(0)
      const sent = house.sent.length
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(house.sent).toHaveLength(sent)
      house.service.setClientCount(1)
      await vi.advanceTimersByTimeAsync(0)
      house.service.stop()
      const stopped = house.sent.length
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(house.sent).toHaveLength(stopped)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a provider that signs in and out through its own program', () => {
  function own(start: ProviderAccount, signedOut: { ok: true } | { ok: false; reason: string } = { ok: true }) {
    const cli = { account: start }
    const exits: (() => void)[] = []
    const changed: string[] = []
    const driver: Driver = {
      startTurn: turn,
      describeRuntime: () => Promise.resolve({ command: 'agy', version: '1.5.22' }),
      describeAccount: () => Promise.resolve(cli.account),
      startSignIn: () => ({ onExit: (listener) => { exits.push(listener) }, stop: () => undefined }),
      signOut: () => {
        if (signedOut.ok) cli.account = { signedIn: false }
        return Promise.resolve(signedOut)
      },
    }
    const service = new ProviderConnectionService({ drivers: { antigravity: driver }, broadcast: () => undefined, onAccountChange: (provider) => changed.push(provider) })
    return { cli, exits, changed, service, row: () => service.message().providers[0], settle: () => new Promise((resolve) => setTimeout(resolve, 0)) }
  }

  it('signs in without a command and reports the changed account', async () => {
    const house = own({ signedIn: false })
    await house.service.refresh('antigravity')
    expect(house.row()).toMatchObject({ state: 'sign_in', canSignIn: true, canSignOut: false })
    await house.service.signIn('antigravity')
    expect(house.row()?.state).toBe('signing_in')
    house.cli.account = { signedIn: true, canSignOut: true }
    house.exits[0]!()
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'ready', canSignOut: true })
    expect(house.changed).toEqual(['antigravity'])
  })

  it('signs out, and keeps the row with the reason when that fails', async () => {
    const out = own({ signedIn: true, canSignOut: true })
    await out.service.signOut('antigravity')
    expect(out.row()).toMatchObject({ state: 'sign_in', canSignOut: false })
    const stuck = own({ signedIn: true, canSignOut: true }, { ok: false, reason: 'It did not sign out.' })
    await stuck.service.signOut('antigravity')
    expect(stuck.row()).toMatchObject({ state: 'ready', message: 'It did not sign out.' })
  })

  it('is left alone when a client connects or a job checks, and asked when the user looks', async () => {
    let asked = 0
    const base = { startTurn: turn, describeRuntime: () => Promise.resolve({ command: 'x', version: '2.0.0' }) }
    const service = new ProviderConnectionService({
      drivers: {
        claude: { ...base, describeAccount: () => Promise.resolve({ signedIn: true }) },
        antigravity: { ...base, describeAccount: () => { asked += 1; return Promise.resolve({ signedIn: true }) } },
      },
      broadcast: () => undefined,
    })
    service.setClientCount(1)
    await service.checkQuick()
    expect(service.message().providers.map((row) => row.provider)).toEqual(['claude'])
    expect(asked).toBe(0)
    await service.check()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(asked).toBe(1)
  })

  it('does not hold up the other providers while its program starts', async () => {
    let answer: (account: ProviderAccount) => void = () => undefined
    const base = { startTurn: turn, describeRuntime: () => Promise.resolve({ command: 'x', version: '2.0.0' }) }
    const service = new ProviderConnectionService({
      drivers: {
        claude: { ...base, describeAccount: () => Promise.resolve({ signedIn: true }) },
        antigravity: { ...base, describeAccount: () => new Promise((resolve) => { answer = resolve }) },
      },
      broadcast: () => undefined,
    })
    await service.check()
    expect(service.message().providers.map((row) => row.provider)).toEqual(['claude'])
    answer({ signedIn: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(service.message().providers.map((row) => row.provider)).toEqual(['claude', 'antigravity'])
  })
})

describe('installing a missing CLI', () => {
  it('runs the installer on request and reads the result from the CLI', async () => {
    const house = fixture({ version: null, account: { signedIn: false } })
    await house.service.check()
    expect(house.row()).toMatchObject({ state: 'install', canInstall: true, canSignIn: false })

    await house.service.install('claude')
    expect(house.row()).toMatchObject({ state: 'installing' })
    // A second click while it runs starts nothing.
    await house.service.install('claude')

    house.cli.version = '2.1.0'
    house.exit(0)
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'sign_in', installed: true, canInstall: false, canSignIn: true })
    expect(house.exit(0)).toBeUndefined()
  })

  it('says so when the installer ended without a CLI, and can be stopped', async () => {
    const house = fixture({ version: null, account: { signedIn: false } })
    await house.service.install('claude')
    house.service.cancel('claude')
    expect(house.stopped()).toBe(1)
    house.exit(null)
    await house.settle()
    expect(house.row()).toMatchObject({ state: 'install', message: expect.stringContaining('did not install') })
  })

  it('does not install a CLI that is already there', async () => {
    const house = fixture({ version: '2.1.0', account: { signedIn: true } })
    await house.service.install('claude')
    expect(house.row()).toMatchObject({ state: 'ready' })
    expect(house.exit(0)).toBeUndefined()
  })
})

describe('what each CLI says about its login', () => {
  it('reads Claude', () => {
    expect(parseClaudeAccount({ code: 0, text: '{"loggedIn":true,"email":"a@example.invalid","subscriptionType":"max"}' }))
      .toEqual({ signedIn: true, account: 'a@example.invalid', plan: 'max' })
    expect(parseClaudeAccount({ code: 1, text: '{"loggedIn":false}' })).toEqual({ signedIn: false })
    expect(parseClaudeAccount({ code: 0, text: 'not json' })).toEqual({ signedIn: null })
    expect(parseClaudeAccount(null)).toEqual({ signedIn: null })
  })

  it('reads Codex', () => {
    expect(parseCodexAccount({ code: 0, text: 'Logged in using ChatGPT\n' })).toEqual({ signedIn: true, plan: 'ChatGPT' })
    expect(parseCodexAccount({ code: 1, text: 'Not logged in\n' })).toEqual({ signedIn: false })
    expect(parseCodexAccount({ code: 2, text: 'error: unexpected argument' })).toEqual({ signedIn: null })
  })
})

// Runs last: `stopAllCliChildren()` latches module-level shutdown state for this worker.
describe('a real installer', () => {
  it.each([
    ['a cancel', (service: ProviderConnectionService) => service.cancel('claude')],
    ['a server shutdown', () => stopAllCliChildren()],
  ])('ends with everything it started on %s', async (_name, end) => {
    const pidFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'manor-installer-')), 'installer.pid')
    const service = new ProviderConnectionService({
      drivers: {
        claude: {
          startTurn: turn,
          describeRuntime: () => Promise.resolve({ command: 'claude', version: null }),
          installCommand: () => Promise.resolve({
            command: '/bin/bash',
            // The shape of the real one: a download piped into a second shell.
            args: ['-c', `sleep 30 | bash -c 'echo $$ > "${pidFile}"; sleep 30; true'`],
            env: { PATH: process.env.PATH ?? '' },
          }),
        },
      },
      broadcast: () => undefined,
    })
    const alive = (pid: number) => {
      try { process.kill(pid, 0); return true } catch { return false }
    }
    await service.install('claude')
    await vi.waitFor(() => expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim()).toMatch(/^\d+$/))
    const installer = Number(readFileSync(pidFile, 'utf8'))
    try {
      expect(alive(installer)).toBe(true)
      await end(service)
      await vi.waitFor(() => expect(alive(installer)).toBe(false), { timeout: 5_000 })
    } finally {
      if (alive(installer)) process.kill(installer, 'SIGKILL')
      service.stop()
    }
  })
})

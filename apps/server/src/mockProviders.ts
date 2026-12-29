import type { Driver, ProviderAccount, ProviderSignInRun } from '@manor/contracts'

type Provider = 'claude' | 'codex' | 'grok' | 'antigravity'
type ConnectionDriver = Pick<Driver, 'describeRuntime' | 'describeAccount' | 'installCommand' | 'startSignIn' | 'signOut'>

const SIGN_IN_MS = 1_800

/**
 * Spike only, for the first run: no CLI is asked and no browser opens. Claude Code waits
 * for a sign-in, Codex is signed in with a subscription that ended, Antigravity has to be
 * installed first and Grok has no installer. Every sign-in succeeds after a moment.
 */
export function mockProviders(delayMs = SIGN_IN_MS): Partial<Record<Provider, Driver>> {
  const make = (start: { installed: boolean; account: ProviderAccount; canInstall?: boolean }): Driver => {
    let { installed, account } = start
    const driver: ConnectionDriver = {
      describeRuntime: async () => ({ command: 'mock', version: installed ? '1.0.0' : null }),
      describeAccount: async () => account,
      startSignIn: (): ProviderSignInRun => {
        let done: () => void = () => undefined
        const timer = setTimeout(() => {
          account = { signedIn: true, account: 'robin@example.com', plan: 'Max', canSignOut: true }
          done()
        }, delayMs)
        return {
          onExit: (listener) => { done = listener },
          stop: () => {
            clearTimeout(timer)
            done()
          },
        }
      },
      signOut: async () => {
        account = { signedIn: false }
        return { ok: true }
      },
      ...(start.canInstall === true ? {
        installCommand: async () => {
          setTimeout(() => { installed = true }, delayMs / 2)
          return { command: '/bin/sleep', args: [String(delayMs / 1_000)], env: {} }
        },
      } : {}),
    }
    // Turns run on the mock driver; nobody asks this one for one.
    return driver as Driver
  }
  return {
    claude: make({ installed: true, account: { signedIn: false } }),
    codex: make({ installed: true, account: { signedIn: true, account: 'robin@example.com', problem: { kind: 'restricted', message: 'Codex says this account has no active subscription.' } } }),
    grok: make({ installed: false, account: { signedIn: null } }),
    antigravity: make({ installed: false, account: { signedIn: false }, canInstall: true }),
  }
}

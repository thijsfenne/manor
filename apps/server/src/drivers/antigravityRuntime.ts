import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdir, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AntigravityModel, ProviderAccount, ProviderSignIn, ProviderSignInRun, ProviderUsage } from '@manor/contracts'
import { childProcessEnv, resolveCliCommand } from '../childEnv.js'
import { type JsonRecord } from '../mcp/stdio.js'
import { dataPaths } from '../paths.js'
import { AcpConnection, AcpError, METHOD_NOT_FOUND } from './acpConnection.js'
import { terminateCliTree, trackCliChild } from './childTermination.js'
import { spawnDetached, type ChildLike } from './cliTurn.js'
import { failureText, limitResetsAt, modelsFromSession, planFromSession, requestFailure, usageFromOutput, type AntigravityFailure } from './antigravityProtocol.js'
import { compareVersions } from './providerUpdate.js'
import { runtimeVersion } from './runtimeVersion.js'
import { isRecord } from '../isRecord.js'

// Google's Antigravity CLI on this Mac: is it here, who is signed in, what does the
// account offer. Manor runs the unmodified program and only ever talks to it over the
// Agent Client Protocol. Sign-in, its storage and every call to Google stay inside it.

/** The first version whose `agy acp` Manor can work with. */
const MIN_VERSION = '1.5.1'
/** The first version that can print the account's limits. */
const USAGE_MIN_VERSION = '1.5.22'
/** The runtime unpacks itself beside the download. */
const INSTALL_BYTES = 1.25 * 1024 ** 3
/** Every start of the program is heavy, so an answer about the account is kept this long. */
const ACCOUNT_FRESH_MS = 10 * 60_000
/** Callers that ask at once share one reading; the usage service paces the rest. */
const USAGE_FRESH_MS = 30_000
/** Without a moment the limit ends, its notice clears by itself after this long. */
const LIMIT_NOTICE_MS = 15 * 60_000
const VERSION_TIMEOUT_MS = 20_000
const PROBE_TIMEOUT_MS = 45_000
const USAGE_TIMEOUT_MS = 30_000

/** Its own folder keeps the user's Antigravity settings, skills and MCP servers out of Manor's turns. */
export const acpArgs = (home = dataPaths().antigravityHome): string[] => ['acp', '--process-per-session', '--gemini-dir', home]

/** Who is asking, said honestly, and only what Manor really offers the agent. */
export const initializeParams = (): JsonRecord => ({
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: 'manor', title: 'Manor', version: '1' },
})

export const record = (value: unknown): JsonRecord => (isRecord(value) ? value : {})
/** A capability counts when the agent names it, as `true` or as an object of details. */
export const offers = (value: unknown): boolean => value === true || isRecord(value)

const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Antigravity did not answer in time')), ms) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export interface AntigravityRuntimeOptions {
  /** A fixed program, for tests; otherwise looked up at each use, so an install needs no restart. */
  command?: string
  freeBytes?: () => Promise<number>
  /** The account's models so far, and what it offers now. */
  models: { read(): readonly AntigravityModel[]; write(models: readonly AntigravityModel[]): void }
  /** The account's standing changed outside a check: show it. */
  onAccountChange?: () => void
}

const readVersion = async (command: string): Promise<string | null> => (await runtimeVersion(command, VERSION_TIMEOUT_MS)).version

const runUsage = (command: string, cwd: string): Promise<string | null> => new Promise((resolve) => {
  execFile(command, ['usage', '--json'], { cwd, timeout: USAGE_TIMEOUT_MS, maxBuffer: 256 * 1024, env: childProcessEnv() },
    (error, stdout) => resolve(error === null ? stdout : null))
})

const freeBytes = async (): Promise<number> => {
  const disk = await statfs(os.homedir())
  return disk.bavail * disk.bsize
}

export function createAntigravityRuntime(options: AntigravityRuntimeOptions) {
  let version: { key: string; value: Promise<string | null> } | undefined
  let account: { at: number; value: Promise<ProviderAccount> } | undefined
  let usage: { at: number; value: ProviderUsage } | undefined
  /** The account's plan, as its last session named it. */
  let plan: string | undefined
  /** Counts up whenever the account may have changed, so a slow answer about the old one is dropped. */
  let generation = 0
  let problem: { kind: 'limit' | 'restricted'; message: string; until: number } | undefined

  const command = (): string => options.command ?? resolveCliCommand('agy')

  const installedVersion = async (): Promise<string | null> => {
    const resolved = command()
    if (!path.isAbsolute(resolved)) return null
    let key = resolved
    try {
      key = `${resolved}:${statSync(resolved).mtimeMs}`
    } catch { /* A path a test made up. */ }
    if (version?.key !== key) {
      const value = readVersion(resolved)
      version = { key, value }
      // A program that did not answer is asked again next time.
      void value.then((found) => { if (found === null && version?.value === value) version = undefined })
    }
    return version.value
  }

  /** Why this version cannot be used. */
  const outdated = async (): Promise<string | undefined> => {
    const found = await installedVersion()
    return found === null || compareVersions(found, MIN_VERSION) >= 0 ? undefined
      : `Antigravity ${found} is too old. Run "agy update" in Terminal to get ${MIN_VERSION} or newer.`
  }

  /** An empty folder for starts that have no conversation. */
  const idleDir = async (): Promise<string> => {
    const dir = path.join(os.tmpdir(), 'manor-antigravity')
    await mkdir(dir, { recursive: true })
    return dir
  }

  /** Runs one short exchange with the agent, without a prompt, and ends the process. */
  const exchange = async <T>(work: (connection: AcpConnection, initialized: JsonRecord, cwd: string) => Promise<T>, started?: (child: ChildLike) => void): Promise<T> => {
    const old = await outdated()
    if (old !== undefined) throw new Error(old)
    const cwd = await idleDir()
    const child = spawnDetached(command(), acpArgs(), { cwd, env: childProcessEnv() })
    trackCliChild(child)
    started?.(child)
    try {
      const connection = new AcpConnection(child, {
        notification: () => undefined,
        request: async (method) => { throw new AcpError(`Manor does not offer ${method}`, METHOD_NOT_FOUND, undefined) },
      })
      const initialized = await within(connection.request('initialize', initializeParams()), PROBE_TIMEOUT_MS)
      return await work(connection, initialized, cwd)
    } finally {
      child.stdin?.end()
      void terminateCliTree(child)
    }
  }

  /** Takes models read from here on, until the account may be another one. */
  const modelWriter = () => {
    const made = generation
    return (models: readonly AntigravityModel[]) => { if (made === generation) options.models.write(models) }
  }

  /** Takes the plan a session names, on the same terms. A session that names none changes nothing. */
  const planNoter = () => {
    const made = generation
    return (session: JsonRecord) => { if (made === generation) plan = planFromSession(session) ?? plan }
  }

  const canSignOut = (initialized: JsonRecord): boolean => offers(record(record(initialized['agentCapabilities'])['auth'])['logout'])

  const probe = async (): Promise<ProviderAccount> => {
    const old = await outdated()
    if (old !== undefined) return { signedIn: null, problem: { kind: 'attention', message: old } }
    const writeModels = modelWriter()
    const notePlan = planNoter()
    let signOut = false
    try {
      return await exchange(async (connection, initialized, cwd) => {
        signOut = canSignOut(initialized)
        const session = await within(connection.request('session/new', { cwd, mcpServers: [] }), PROBE_TIMEOUT_MS)
        const models = modelsFromSession(session, options.models.read(), true)
        if (models !== undefined) writeModels(models)
        notePlan(session)
        if (typeof session['sessionId'] === 'string' && offers(record(record(initialized['agentCapabilities'])['sessionCapabilities'])['close'])) {
          await within(connection.request('session/close', { sessionId: session['sessionId'] }), 2_000).catch(() => undefined)
        }
        return { signedIn: true, ...(signOut ? { canSignOut: true } : {}) }
      })
    } catch (error) {
      const { failure, message } = requestFailure(error)
      if (failure === 'sign_in') {
        writeModels([])
        return { signedIn: false }
      }
      if (failure === 'limit' || failure === 'restricted') {
        problem = problemOf(failure, message)
        return { signedIn: true, ...(signOut ? { canSignOut: true } : {}) }
      }
      return { signedIn: null }
    }
  }

  const withPlan = (value: ProviderUsage): ProviderUsage => (plan === undefined ? value : { ...value, plan })

  const forget = () => {
    generation += 1
    account = undefined
    usage = undefined
    plan = undefined
  }

  const readAccount = async (): Promise<ProviderAccount> => {
    if (await installedVersion() === null) return { signedIn: null }
    if (account === undefined || Date.now() - account.at >= ACCOUNT_FRESH_MS) {
      const value = probe()
      account = { at: Date.now(), value }
      // "Did not say" is worth asking again at the next check.
      void value.then((found) => { if (found.signedIn === null && account?.value === value) account = undefined })
    }
    return account.value
  }

  const problemOf = (kind: 'limit' | 'restricted', detail: string): typeof problem => {
    const resetsAt = limitResetsAt(detail)
    return { kind, message: failureText(kind, resetsAt), until: kind === 'restricted' ? Infinity : resetsAt ?? Date.now() + LIMIT_NOTICE_MS }
  }

  const currentProblem = (): ProviderAccount['problem'] => {
    if (problem !== undefined && Date.now() >= problem.until) problem = undefined
    return problem === undefined ? undefined : { kind: problem.kind, message: problem.message }
  }

  return {
    command,
    models: options.models,
    modelWriter,
    planNoter,
    outdated,

    async describe(): Promise<{ command: string; version: string | null }> {
      const resolved = command()
      if (!path.isAbsolute(resolved)) {
        options.models.write([])
        forget()
      }
      return { command: path.basename(resolved), version: await installedVersion() }
    },

    async account(): Promise<ProviderAccount> {
      const found = await readAccount()
      const standing = found.signedIn === true ? currentProblem() : undefined
      return standing === undefined ? found : { ...found, problem: standing }
    },

    /** For a turn to say its account worked, so nothing has to ask again right after it. */
    successNoter(): (initialized: JsonRecord) => void {
      const made = generation
      return (initialized) => {
        if (made !== generation) return
        account = { at: Date.now(), value: Promise.resolve({ signedIn: true, ...(canSignOut(initialized) ? { canSignOut: true } : {}) }) }
        const changed = currentProblem() !== undefined
        problem = undefined
        if (changed) options.onAccountChange?.()
      }
    },

    /** A turn ran into the account's standing. */
    noteFailure(failure: AntigravityFailure, detail: string): void {
      if (failure === 'other') return
      if (failure === 'sign_in') {
        forget()
        problem = undefined
      } else problem = problemOf(failure, detail)
      options.onAccountChange?.()
    },

    /** Google's own sign-in page, opened by the program itself. Manor sees no code and no token. */
    startSignIn(): ProviderSignInRun {
      const listeners: (() => void)[] = []
      let ended = false
      let child: ChildLike | undefined
      let cancelled = false
      const run = exchange(async (connection, initialized) => {
        const methods = Array.isArray(initialized['authMethods']) ? initialized['authMethods'] : []
        const google = methods.find((method) => record(method)['id'] === 'oauth-personal')
        if (google === undefined) throw new Error('this version offers no Google sign-in')
        if (cancelled) return
        await connection.request('authenticate', { methodId: 'oauth-personal' })
      }, (started) => {
        child = started
        if (cancelled) void terminateCliTree(started)
      })
      void run.catch(() => undefined).then(() => {
        ended = true
        forget()
        problem = undefined
        for (const listener of listeners) listener()
      })
      return {
        onExit: (listener) => { if (ended) listener(); else listeners.push(listener) },
        stop: () => {
          cancelled = true
          void terminateCliTree(child)
        },
      }
    },

    async signOut(): Promise<{ ok: true } | { ok: false; reason: string }> {
      try {
        await exchange(async (connection, initialized) => {
          if (!canSignOut(initialized)) throw new Error('not offered')
          await within(connection.request('logout', {}), PROBE_TIMEOUT_MS)
        })
        problem = undefined
        options.models.write([])
        return { ok: true }
      } catch {
        return { ok: false, reason: 'Antigravity did not sign out. Run "agy" in Terminal and use /logout there.' }
      } finally {
        forget()
      }
    },

    async installCommand(): Promise<ProviderSignIn> {
      const free = await (options.freeBytes ?? freeBytes)()
      if (free < INSTALL_BYTES) throw new Error('Antigravity needs 1.25 GB of free disk space. Make room and try again.')
      return {
        command: '/bin/bash',
        args: ['-c', 'set -o pipefail; curl -fsSL https://antigravity.google/cli/install.sh | bash'],
        env: childProcessEnv(),
      }
    },

    /** Null when signed out or not installed, so a Mac that does not use Antigravity shows no limits for it. */
    async readUsage(): Promise<ProviderUsage | null> {
      const made = generation
      const found = await installedVersion()
      // Only a known sign-out hides the limits. An account check that did not answer
      // leaves the last good reading on screen instead of taking the rings away.
      if (found === null || (await readAccount()).signedIn === false) return null
      if (usage !== undefined && Date.now() - usage.at < USAGE_FRESH_MS) return withPlan(usage.value)
      const output = compareVersions(found, USAGE_MIN_VERSION) < 0 ? null : await runUsage(command(), await idleDir())
      // Someone signed out or in meanwhile: these are the other account's limits.
      if (made !== generation) return null
      const value = usageFromOutput(output ?? '', Date.now())
      usage = { at: Date.now(), value }
      return withPlan(value)
    },
  }
}

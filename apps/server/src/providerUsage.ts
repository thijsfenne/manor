import { PROVIDER_NAME, type Driver, type ProviderUsage, type ServerMessage } from '@manor/contracts'
import { resetSinceRead } from '@manor/client-runtime/usage'
import type { ProviderUsageHistory } from './providerUsageHistory.js'

/**
 * House-wide subscription headroom, kept in one place and pushed to every client.
 *
 * This module knows no CLI. It asks whichever drivers offer `readProviderUsage`
 * and owns everything around that call: when to ask, how often, what to show while
 * a probe is in flight, and when a run of failures stops being a blip. A driver
 * without the capability contributes nothing, which is how the mock stays honest.
 */

export type UsageProvider = ProviderUsage['provider']

/** Least often a provider is asked, however many turns end in that window. */
const DEBOUNCE_MS = 60_000
/** Background refresh while somebody is watching. */
const REFRESH_MS = 15 * 60_000
/** Failures in a row before the last good reading stops being shown. */
const FAILURE_LIMIT = 3
/**
 * Reading these starts their whole program, so they stay out of the background refresh.
 * They are read once at the first connect, during and after a turn on them, when the
 * user asks, when a usage view opens on a reading older than one refresh, and once after
 * a limit they showed has reset.
 */
const ON_REQUEST: readonly UsageProvider[] = ['antigravity']
/** A provider's own clock may turn a little after the reset moment it gave. */
const RESET_GRACE_MS = 60_000
/** The longest wait a timer takes; a later moment is waited for in steps. */
const TIMER_MAX_MS = 2 ** 31 - 1
/** While a turn spends, its provider is read again this often. */
const LIVE_MS = 2 * 60_000
/** An explicit refresh skips the debounce, but not a reading this recent. */
const REFRESH_FLOOR_MS = 10_000

export interface ProviderUsageOptions {
  /** The built drivers, by provider. Absent or capability-less ones are skipped. */
  drivers: Partial<Record<UsageProvider, Driver | Pick<Driver, 'readProviderUsage'>>>
  broadcast: (message: ServerMessage) => void
  now?: () => number
  debounceMs?: number
  refreshMs?: number
  failureLimit?: number
  history?: ProviderUsageHistory
  /** The provider said whether this account still has a subscription. */
  onSubscription?: (provider: UsageProvider, subscription: 'active' | 'ended') => void
}

interface ProviderState {
  /** The last reading worth showing. Undefined until the first successful probe. */
  last?: ProviderUsage
  failures: number
  probing: boolean
  /**
   * When this provider was last asked. Undefined means never, which is not the same
   * as "at zero": a debounce measured from epoch zero would swallow the very first
   * probe of the process on any clock that does not start in the billions.
   */
  lastProbeAt?: number
  /** A probe asked for while one was in flight, to run once the debounce after it closes. */
  queued: boolean
  /** The probe that waits for the debounce window to close. */
  waiting?: NodeJS.Timeout
  /** The read that waits for the next reset this provider showed. */
  resetTimer?: NodeJS.Timeout
}

export class ProviderUsageService {
  private readonly options: Required<Omit<ProviderUsageOptions, 'drivers' | 'broadcast' | 'history' | 'onSubscription'>> &
    Pick<ProviderUsageOptions, 'drivers' | 'broadcast' | 'history' | 'onSubscription'>
  private readonly states = new Map<UsageProvider, ProviderState>()
  /** Providers with no account here, left out of the panel. */
  private readonly absent = new Set<UsageProvider>(['antigravity'])
  private readonly capable: UsageProvider[]
  private timer?: NodeJS.Timeout
  private clients = 0
  /** The first client since the start has had every provider read once. */
  private seeded = false

  constructor(options: ProviderUsageOptions) {
    this.options = {
      now: Date.now,
      debounceMs: DEBOUNCE_MS,
      refreshMs: REFRESH_MS,
      failureLimit: FAILURE_LIMIT,
      ...options,
    }
    this.capable = (Object.keys(options.drivers) as UsageProvider[]).filter(
      (provider) => options.drivers[provider]?.readProviderUsage !== undefined,
    )
    for (const provider of this.capable) {
      this.states.set(provider, { failures: 0, probing: false, queued: false })
    }
  }

  /** True when no driver in this house can answer, so nothing should be wired up. */
  get enabled(): boolean {
    return this.capable.length > 0
  }

  /**
   * What every client gets on connect and after every probe. Possibly stale, and
   * stamped so the panel can say how stale; a provider that has never answered
   * appears as `unavailable` rather than not appearing, because "we cannot see
   * Codex" is a fact worth showing and an absent section is not. Antigravity is the one
   * most people do not have, so it shows only once its driver says there is an account.
   */
  message(): Extract<ServerMessage, { type: 'provider_usage' }> {
    const now = this.options.now()
    return {
      type: 'provider_usage',
      perProvider: this.capable.filter((provider) => !this.absent.has(provider)).map(
        (provider) =>
          this.states.get(provider)?.last ?? {
            provider,
            status: 'unavailable' as const,
            fetchedAt: now,
            windows: [],
          },
      ),
    }
  }

  /**
   * Client count as it changes. The zero-to-one edge probes immediately: without
   * it every server restart shows an empty panel for up to a whole refresh
   * interval while both accounts are perfectly reachable.
   */
  setClientCount(count: number): void {
    const had = this.clients
    this.clients = count
    if (count > 0 && had === 0) {
      // Once after a start the on-request providers are read too, or their rings would
      // stay away until their next turn ends.
      this.refreshAll(!this.seeded)
      this.seeded = true
    }
    // Nobody watching means no read for a reset; a reset that passed meanwhile is read
    // when somebody is back.
    if ((count > 0) !== (had > 0)) for (const provider of ON_REQUEST) this.watchReset(provider)
  }

  /** The account behind this provider changed: ask now, whatever was asked a moment ago. */
  refresh(provider: UsageProvider): void {
    this.probe(provider, true)
  }

  /**
   * One provider's turn just ended, whatever way it ended. Failed and aborted
   * turns can have burned quota too, so this is called for every terminal state
   * rather than only for success.
   */
  noteTurnEnded(provider: UsageProvider): void {
    this.probe(provider)
  }

  /**
   * A running turn spent part of a limit. Read at most every `LIVE_MS`, so a long
   * turn shows where the account stands before it ends.
   */
  noteSpending(provider: UsageProvider): void {
    const state = this.states.get(provider)
    if (state === undefined || state.probing) return
    if (state.lastProbeAt !== undefined && this.options.now() - state.lastProbeAt < LIVE_MS) return
    this.probe(provider)
  }

  /**
   * When this provider's spent limit resets, from its last good reading: the latest
   * reset among its windows that are full. Undefined when no full window names one,
   * which is how a turn stopped by the limit learns to fail rather than guess.
   */
  limitResetAt(provider: UsageProvider, now = this.options.now()): number | undefined {
    const last = this.states.get(provider)?.last
    if (last?.status !== 'ok') return undefined
    const resets = last.windows.flatMap((window) =>
      window.usedPercent >= 100 && window.resetsAt !== undefined && window.resetsAt > now ? [window.resetsAt] : [])
    return resets.length === 0 ? undefined : Math.max(...resets)
  }

  /** Background refresh, armed only while somebody is connected. */
  start(): void {
    if (!this.enabled || this.timer !== undefined) return
    this.timer = setInterval(() => {
      if (this.clients === 0) return
      this.refreshAll()
      // A timer does not count the time the Mac slept, so a reset that passed in that
      // time is found here, at the latest one refresh after waking.
      for (const provider of ON_REQUEST) this.watchReset(provider)
    }, this.options.refreshMs)
    this.timer.unref?.()
  }

  stop(): void {
    for (const state of this.states.values()) {
      clearTimeout(state.waiting)
      clearTimeout(state.resetTimer)
      state.waiting = undefined
      state.resetTimer = undefined
    }
    if (this.timer === undefined) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * The user pressed refresh, or a usage view opened. Every provider not read in the last
   * few seconds is asked now, past the turn debounce. When nobody is asked, the current
   * readings go out anyway, so the view that asked always hears back.
   *
   * A view that opens is not the user asking, so an on-request provider is started only
   * when it has an account here and was last asked more than one refresh ago. The last
   * ask counts, not the last answer: a provider that fails is not started at every opening.
   */
  refreshNow(opened = false): void {
    let asked = false
    for (const provider of this.capable) {
      const state = this.states.get(provider)
      if (state === undefined) continue
      if (state.probing) {
        asked = true
        continue
      }
      const since = state.lastProbeAt === undefined ? Infinity : this.options.now() - state.lastProbeAt
      if (since < REFRESH_FLOOR_MS) continue
      if (opened && ON_REQUEST.includes(provider) && (this.absent.has(provider) || since < this.options.refreshMs)) continue
      this.probe(provider, true)
      asked = true
    }
    if (!asked) this.options.broadcast(this.message())
  }

  private refreshAll(everyone = false): void {
    for (const provider of this.capable) if (everyone || !ON_REQUEST.includes(provider)) this.probe(provider)
  }

  private probe(provider: UsageProvider, force = false): void {
    const state = this.states.get(provider)
    const read = this.options.drivers[provider]?.readProviderUsage
    if (state === undefined || read === undefined) return

    // One in flight at a time, and never more than one per debounce window. A
    // request inside the window waits for it to close rather than being dropped, so
    // a turn that ends there still gets its reading, just late.
    if (state.probing) {
      state.queued = true
      return
    }
    if (!force && state.lastProbeAt !== undefined && this.options.now() - state.lastProbeAt < this.options.debounceMs) {
      this.probeLater(provider, state)
      return
    }

    // This read is newer than whatever was waiting, so it answers that too.
    clearTimeout(state.waiting)
    state.waiting = undefined
    state.probing = true
    state.lastProbeAt = this.options.now()
    void read()
      .then((usage) => this.settle(provider, usage))
      .catch(() => {
        // A driver is documented never to reject. Treat one that does as a failure
        // rather than letting it take the process down.
        this.settle(provider, { provider, status: 'unavailable', fetchedAt: this.options.now(), windows: [] })
      })
  }

  private settle(provider: UsageProvider, usage: ProviderUsage | null): void {
    const state = this.states.get(provider)
    if (state === undefined) return
    state.probing = false
    if (usage?.subscription !== undefined) this.options.onSubscription?.(provider, usage.subscription)
    if (usage === null) this.absent.add(provider)
    else this.absent.delete(provider)

    if (usage === null) {
      state.failures = 0
      state.last = undefined
    } else if (usage.status === 'ok') {
      state.failures = 0
      state.last = usage
      try {
        state.last = this.options.history?.record(usage) ?? usage
      } catch {
        // A history read/write failure must not turn a real account reading into
        // an unavailable provider. Missing history stays explicit on the wire.
        state.last = { ...usage, windows: usage.windows.map(({ history: _history, ...window }) => window) }
      }
    } else {
      state.failures += 1
      // One failed probe keeps the last good reading on screen, still stamped with
      // the moment it was true. Only a run of them means the provider is really
      // unreachable, and then the panel says so instead of showing an old number
      // forever.
      if (state.failures >= this.options.failureLimit || state.last === undefined) state.last = usage
    }

    this.options.broadcast(this.message())
    this.watchReset(provider)

    if (state.queued) {
      state.queued = false
      // Straight after a probe the debounce is closed, so this lands on the next
      // window rather than immediately. Deliberate: the queued request exists so
      // the reading is not lost, not so it is instant.
      this.probeLater(provider, state)
    }
  }

  /** One probe when the debounce window closes, however many requests fell inside it. */
  private probeLater(provider: UsageProvider, state: ProviderState): void {
    if (state.waiting !== undefined) return
    const wait = (state.lastProbeAt ?? 0) + this.options.debounceMs - this.options.now()
    state.waiting = setTimeout(() => {
      state.waiting = undefined
      // The wait was the debounce, so the probe does not measure it a second time.
      this.probe(provider, true)
    }, Math.max(0, wait))
    state.waiting.unref?.()
  }

  /**
   * An on-request provider has no background refresh, so the limits it showed would
   * stand still past their reset. While somebody is connected it is read once when the
   * next reset has passed. A reset that was already asked about, by this read or any
   * other, is not asked about again, so a read that fails does not come straight back.
   */
  private watchReset(provider: UsageProvider): void {
    const state = this.states.get(provider)
    if (state === undefined || !ON_REQUEST.includes(provider)) return
    clearTimeout(state.resetTimer)
    state.resetTimer = undefined
    if (this.clients === 0 || state.probing || state.last?.status !== 'ok') return
    const asked = state.lastProbeAt ?? -Infinity
    const due = Math.min(...state.last.windows.flatMap((window) => {
      const at = window.resetsAt === undefined ? undefined : window.resetsAt + RESET_GRACE_MS
      return at !== undefined && at > asked ? [at] : []
    }))
    if (due === Infinity) return
    const wait = due - this.options.now()
    if (wait <= 0) {
      this.probe(provider)
      return
    }
    state.resetTimer = setTimeout(() => this.watchReset(provider), Math.min(wait, TIMER_MAX_MS))
    state.resetTimer.unref?.()
  }
}


function untilText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/**
 * The Ledger's Limits readings as one block for a project thread's turn (2026-10-11),
 * so the runtime it proposes on a card can react to a nearly spent window. Remaining
 * percent per window, the way the Limits tab reads; empty when no provider reports.
 */
export function headroomNote(perProvider: readonly ProviderUsage[], now: number): string {
  if (perProvider.length === 0) return ''
  const lines = perProvider.map((usage) => {
    const name = PROVIDER_NAME[usage.provider]
    if (usage.status !== 'ok' || usage.windows.length === 0) return `- ${name}: unavailable`
    const windows = usage.windows.map((window) => {
      // A number from before the reset is not what is left now.
      if (resetSinceRead(window, usage.fetchedAt, now)) return `${window.label} reset since it was last read`
      const left = Math.max(0, Math.min(100, Math.round(100 - window.usedPercent)))
      const reset = window.resetsAt === undefined ? '' : `, resets in ${untilText(window.resetsAt - now)}`
      return `${window.label} ${left}% left${reset}`
    })
    const age = now - usage.fetchedAt > 10 * 60_000 ? ` (read ${untilText(now - usage.fetchedAt)} ago)` : ''
    return `- ${name}: ${windows.join('; ')}${age}`
  })
  return ['[Manor] Remaining subscription limits now, for the runtime you propose on a start_work card:', ...lines].join('\n')
}

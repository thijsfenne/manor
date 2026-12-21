import { PROVIDER_NAME } from '@manor/contracts'

/**
 * A turn the plan's usage limit stopped, waiting to continue after the reset.
 *
 * Written when the turn stops and kept in the store, so a restart or a Mac that slept
 * through the reset still continues it: the tick runs the first time it sees the moment
 * passed. One per chat and persona. A routine's turn names its routine, and continues
 * through the scheduler so its run is judged like any other.
 */
export interface UsageContinuation {
  chatId: string
  agentId: string
  driver: UsageLimitDriver
  /** The turn that stopped. */
  turnId: string
  resetsAt: number
  /** When it continues: the reset plus a small margin. */
  continueAt: number
  routineId?: string
  /** 1 for the first stop of this errand, counting stops that happened in a continuation. */
  attempt: number
  createdAt: number
}

/** The providers whose plan limits Manor waits out; any other limit stays a failure. */
export const USAGE_LIMIT_DRIVERS = ['claude', 'codex', 'antigravity'] as const
export type UsageLimitDriver = (typeof USAGE_LIMIT_DRIVERS)[number]
export const isUsageLimitDriver = (driver: string): driver is UsageLimitDriver =>
  (USAGE_LIMIT_DRIVERS as readonly string[]).includes(driver)

/** A provider's clock may turn a little after the moment it named. */
export const CONTINUE_MARGIN_MS = 2 * 60_000
/** A weekly limit is the longest a plan names; a later moment is a misreading. */
export const MAX_LIMIT_WAIT_MS = 8 * 24 * 60 * 60_000
/** Stops in a row before Manor stops waiting and lets the turn fail: the loop guard. */
export const MAX_LIMIT_CONTINUATIONS = 3

/** The key one continuation is stored under. Never a NUL separator: SQLite cuts text there. */
export const continuationKey = (chatId: string, agentId: string): string => JSON.stringify([chatId, agentId])

/** When to continue after a reset, or undefined when the moment cannot be what the provider meant. */
export function continueAtFor(resetsAt: number | undefined, now: number): number | undefined {
  if (resetsAt === undefined || !Number.isFinite(resetsAt) || resetsAt - now > MAX_LIMIT_WAIT_MS) return undefined
  return Math.max(resetsAt, now) + CONTINUE_MARGIN_MS
}

/** A moment in the Mac's own time, the way the chat reads it: `14:22`, `tomorrow at 03:05`. */
export function localMoment(at: number, now: number): string {
  const day = (ts: number) => new Date(ts).toDateString()
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at))
  if (day(at) === day(now)) return time
  if (day(at) === day(now + 24 * 60 * 60_000)) return `tomorrow at ${time}`
  const date = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(at))
  return `${date} at ${time}`
}

/** The chat's line for a stopped turn that waits for the reset. */
export function pausedNote(name: string, continuation: UsageContinuation, now: number): string {
  return `${name} reached the ${PROVIDER_NAME[continuation.driver]} usage limit. This turn continues at ${localMoment(continuation.continueAt, now)}, after the limit resets. Send a message or press Stop to cancel.`
}

/** What the continuation tells the model. Never shown: it rides as a model-only line. */
export const CONTINUE_AFTER_LIMIT_INSTRUCTION =
  '[Manor] Your previous turn stopped because the plan usage limit was reached. The limit has reset. Continue exactly where you stopped. Do not repeat completed tools or external actions. Finish the task and report back.'

/** The same for a routine run, said in front of its prompt. */
export const CONTINUE_ROUTINE_INSTRUCTION =
  '[Manor] The earlier run of this routine stopped because the plan usage limit was reached, and the limit has reset. The earlier attempt is above. Continue it rather than start over: do not repeat completed tools or external actions.\n\n'

export interface UsageContinuationTickOptions {
  /** Continuations due now, each claimed once across servers; the store's delete is the claim. */
  claimDue: (now: number) => Promise<UsageContinuation[]>
  /** Starts the continuation. Answers false to hand the entry back for a later tick. */
  resume: (continuation: UsageContinuation) => Promise<boolean>
  /** Puts back one that could not start yet. */
  requeue: (continuation: UsageContinuation) => Promise<void>
  now?: number
}

/**
 * One pass: every continuation whose moment passed starts now. Driven by a short
 * interval, so a Mac that slept through the reset continues on the first tick after it
 * wakes, and the rows sit in the database, so a restart loses nothing.
 */
export async function tickUsageContinuations(options: UsageContinuationTickOptions): Promise<number> {
  const due = await options.claimDue(options.now ?? Date.now())
  let started = 0
  for (const continuation of due) {
    let resumed = false
    try {
      resumed = await options.resume(continuation)
    } catch (error) {
      console.warn('manor: could not continue the turn the usage limit stopped in', continuation.chatId, error)
      resumed = true
    }
    if (resumed) started += 1
    else await options.requeue(continuation).catch(() => undefined)
  }
  return started
}

import { randomBytes } from 'node:crypto'
import { rekeyEntry, type RekeyResult } from './capabilityRekey.js'
import { MAX_SESSION_PROPOSALS, type WorkToolContext } from './workTool.js'

// Eight assignments can each be attempted three times within one bounded turn.
const MAX_WORK_CALLS = 24

interface WorkCapability extends WorkToolContext {
  calls: number
  /** The assignments a Session's turn has proposed, for its cap. */
  keys: Set<string>
}

export class InvalidWorkCapabilityError extends Error {}

/** Bounds all assignment creation attempts and retries within one source turn. */
export class WorkCapabilities {
  private readonly entries = new Map<string, WorkCapability>()

  issue(context: WorkToolContext, token = randomBytes(32).toString('hex')): string {
    this.entries.set(token, { ...context, calls: 0, keys: new Set() })
    return token
  }

  take(token: string | undefined, assignmentKey?: string): WorkToolContext {
    if (token === undefined || token === '') throw new InvalidWorkCapabilityError()
    const held = this.entries.get(token)
    if (held === undefined) {
      this.entries.delete(token)
      throw new InvalidWorkCapabilityError()
    }
    if (held.calls >= MAX_WORK_CALLS) throw new Error('Session handoff retry budget exhausted.')
    // Counted before the call runs, so parallel calls cannot slip past the cap; the user's
    // Accept is the real brake, this keeps one turn from flooding the thread.
    if (held.fromSession === true && assignmentKey !== undefined && !held.keys.has(assignmentKey)) {
      if (held.keys.size >= MAX_SESSION_PROPOSALS) {
        throw new Error(`A Session proposes at most ${MAX_SESSION_PROPOSALS} Sessions per turn. Name the rest in your report instead.`)
      }
      held.keys.add(assignmentKey)
    }
    held.calls += 1
    return {
      chatId: held.chatId, agentId: held.agentId, turnId: held.turnId,
      ...(held.noProposal === true ? { noProposal: true as const } : {}),
      ...(held.fromSession === true ? { fromSession: true as const } : {}),
    }
  }

  /** Moves this capability to a token a live process holds; see `rekeyEntry`. */
  rekey(from: string, to: string): RekeyResult {
    return rekeyEntry(this.entries, from, to)
  }

  closeTurn(turnId: string): void {
    for (const [token, held] of this.entries) {
      if (held.turnId === turnId) this.entries.delete(token)
    }
  }
}

import { randomBytes } from 'node:crypto'
import { rekeyEntry, type RekeyResult } from './capabilityRekey.js'
import type { CanvasToolContext } from './canvasTool.js'

export class InvalidCanvasCapabilityError extends Error {}

/** A turn-scoped token, valid until `closeTurn`, that fixes canvas calls to one persona's turn in one chat. */
export class CanvasCapabilities {
  private readonly entries = new Map<string, CanvasToolContext>()

  issue(context: CanvasToolContext, token = randomBytes(32).toString('hex')): string {
    this.entries.set(token, { ...context })
    return token
  }

  take(token: string | undefined): CanvasToolContext {
    const capability = token === undefined ? undefined : this.entries.get(token)
    if (capability === undefined) throw new InvalidCanvasCapabilityError()
    return { ...capability }
  }

  /** Moves this capability to a token a live process holds; see `rekeyEntry`. */
  rekey(from: string, to: string): RekeyResult {
    return rekeyEntry(this.entries, from, to)
  }

  closeTurn(turnId: string): void {
    for (const [token, capability] of this.entries) {
      if (capability.turnId === turnId) this.entries.delete(token)
    }
  }
}

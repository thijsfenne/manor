import { createHash } from 'node:crypto'
import type { JsonRecord } from './stdio.js'

/** How long a listing may answer, so an upgraded connector's new tools appear. */
const LISTING_MS = 60 * 60_000

/** One row's last listings, valid only for the exact target and secrets in `key`. */
export class Listings {
  private at = Date.now()
  private readonly results = new Map<string, JsonRecord>()
  /** Counts `forget`, so an answer asked before one and received after it is not kept. */
  generation = 0

  constructor(readonly key: string) {}

  known(name: string): JsonRecord | undefined {
    return Date.now() - this.at < LISTING_MS ? this.results.get(name) : undefined
  }

  /** The first answer of a new hour starts the listings over, so none outlives `LISTING_MS`. */
  remember(name: string, result: JsonRecord, generation = this.generation): void {
    if (generation !== this.generation) return
    if (Date.now() - this.at >= LISTING_MS) {
      this.results.clear()
      this.at = Date.now()
    }
    this.results.set(name, result)
  }

  forget(): void {
    this.results.clear()
    this.generation += 1
  }
}

/** The listings of every row, in memory only. Of a row's secrets it keeps a hash. */
export class RowListings {
  private readonly rows = new Map<string, Listings>()

  /** `target` is all that decides what the row may answer; a row whose target changed starts empty. */
  of(serverId: string, target: unknown): Listings {
    const key = createHash('sha256').update(JSON.stringify(target)).digest('hex')
    let listings = this.rows.get(serverId)
    if (listings?.key !== key) {
      listings = new Listings(key)
      this.rows.set(serverId, listings)
    }
    return listings
  }

  /** Also for a turn that already holds its row's listings. */
  clear(): void {
    for (const listings of this.rows.values()) listings.forget()
    this.rows.clear()
  }
}

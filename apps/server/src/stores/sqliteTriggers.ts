import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { TriggerEvent, TriggerEventDraft, TriggerEventStatus } from '../store.js'

const text = (value: unknown) => (value === null || value === undefined ? null : String(value))
const number = (value: unknown) => (value === null || value === undefined ? null : Number(value))

function eventOf(row: Record<string, unknown>): TriggerEvent {
  return {
    id: String(row.id),
    source: String(row.source),
    sourceKey: String(row.source_key),
    receivedAt: Number(row.received_at),
    summary: String(row.summary_json),
    status: String(row.status) as TriggerEventStatus,
    filterReason: text(row.filter_reason),
    label: text(row.label),
    runAt: number(row.run_at),
  }
}

/** The trigger events and cursors of migration 023. The store runs every call inside its transaction. */
export class SqliteTriggers {
  constructor(private readonly db: DatabaseSync) {}

  record(drafts: readonly TriggerEventDraft[]): TriggerEvent[] {
    const insert = this.db.prepare(`INSERT INTO trigger_events (id, source, source_key, received_at, summary_json, status)
      VALUES (?, ?, ?, ?, ?, 'pending') ON CONFLICT (source, source_key) DO NOTHING RETURNING *`)
    return drafts.flatMap((draft) => {
      const row = insert.get(randomUUID(), draft.source, draft.sourceKey, draft.receivedAt, draft.summary)
      return row === undefined ? [] : [eventOf(row)]
    })
  }

  list(source: string, open: boolean): TriggerEvent[] {
    const where = open ? "source = ? AND status IN ('pending', 'held')" : 'source = ?'
    return this.db.prepare(`SELECT * FROM trigger_events WHERE ${where} ORDER BY received_at, rowid`).all(source).map(eventOf)
  }

  hold(source: string): number {
    return Number(this.db.prepare("UPDATE trigger_events SET status = 'held' WHERE source = ? AND status = 'pending'").run(source).changes)
  }

  claim(source: string, now: number, staleBefore: number): TriggerEvent[] {
    return this.db.prepare(`UPDATE trigger_events SET status = 'processing', run_at = ?
      WHERE source = ? AND (status IN ('pending', 'held') OR (status = 'processing' AND run_at < ?)) RETURNING *`)
      .all(now, source, staleBefore).map(eventOf).sort((left, right) => left.receivedAt - right.receivedAt)
  }

  settle(id: string, outcome: { status: TriggerEventStatus; filterReason?: string; label?: string }): void {
    this.db.prepare("UPDATE trigger_events SET status = ?, filter_reason = ?, label = ? WHERE id = ? AND status = 'processing'")
      .run(outcome.status, outcome.filterReason?.slice(0, 400) ?? null, outcome.label ?? null, id)
  }

  cursor(source: string): string | undefined {
    return text(this.db.prepare('SELECT value FROM trigger_cursors WHERE source = ?').get(source)?.value) ?? undefined
  }

  setCursor(source: string, value: string): void {
    this.db.prepare('INSERT INTO trigger_cursors (source, value) VALUES (?, ?) ON CONFLICT (source) DO UPDATE SET value = excluded.value').run(source, value)
  }
}

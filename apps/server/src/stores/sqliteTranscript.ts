import { randomUUID } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { planProgress, saidByUser, searchWords, type ConfirmRequest, type EventSync, type PlanProgress, type SearchMessageHit, type ThreadEvent, type Usage } from '@manor/contracts'
import type { SkillBundleFile, TurnSweepMark, UnresolvedOutboundSubmission } from '../store.js'
import { previewLine } from './previewLine.js'
import { sumUsage } from '../turnRunner.js'
import { foldUsageEvent, usageRunKey, type UsageRun } from '../usageReport.js'
import { SqliteRecords } from './sqliteDatabase.js'

/**
 * The newest tasks card of a chat: a plan the agent published (`plan`) or Confirm's commit
 * request (`confirm`, whose steps follow Git and are counted when the row is read). One
 * replaces the other, so the row follows whichever card the transcript shows last.
 */
type Metadata = {
  preview: string | null
  fromUser?: boolean
  participants: Record<string, number>
  plan?: PlanProgress
  confirm?: { eventId: string; request: ConfirmRequest }
  usage?: Record<string, Usage>
  userImageRefs?: { eventId: string; count: number }[]
}

/** How many rewrites of one chat stay nameable. A client further behind gets the whole thread. */
const REWRITE_LOG = 256
const MAX_CACHED_THREADS = 12
const MAX_CACHED_BYTES = 10 * 1024 * 1024
const MAX_META_FALLBACK_CACHE = 256

function setLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

export class SqliteTranscript {
  private cache = new Map<string, { events: ThreadEvent[]; bytes: number }>()
  /** Fallback cache for pre-existing DB chats whose metadata row lacks incremental usage/image indexes. */
  private usageCache = new Map<string, Record<string, Usage>>()
  private userImageCache = new Map<string, { eventId: string; count: number }[]>()
  private dataVersion = -1
  private stmtDataVersion: StatementSync
  private stmtGetAll: StatementSync
  private stmtMarkSeq: StatementSync
  private stmtBefore: StatementSync
  private stmtAfter: StatementSync
  private stmtStartedUserBefore: StatementSync
  private stmtNewest: StatementSync
  private stmtLastId: StatementSync
  private stmtUsageRows: StatementSync
  private stmtUserImageRows: StatementSync
  private stmtTail: StatementSync
  private stmtNewestPos: StatementSync
  private stmtStanding: StatementSync
  private stmtChatsAfter: StatementSync
  private stmtInsert: StatementSync
  private stmtReplace: StatementSync
  /**
   * Which events were rewritten in place, per chat, since this process started. A
   * client that was away asks with the position it last saw and gets those events
   * again. Memory only: a restart changes `epoch`, and every older position then
   * reads as unknown.
   */
  private epoch = randomUUID()
  private rewrites = new Map<string, { rev: number; log: { rev: number; id: string }[] }>()
  private metadata: SqliteRecords<Metadata>
  private runs: SqliteRecords<UsageRun>
  private outbound: SqliteRecords<UnresolvedOutboundSubmission>
  constructor(private db: DatabaseSync) {
    this.metadata = new SqliteRecords(db, 'transcriptMetadata')
    this.runs = new SqliteRecords(db, 'usageRuns')
    this.outbound = new SqliteRecords(db, 'outboundSubmissions')
    this.stmtDataVersion = db.prepare('PRAGMA data_version')
    this.stmtGetAll = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq')
    this.stmtMarkSeq = db.prepare('SELECT seq FROM events WHERE chat_id = ? AND event_id = ?')
    this.stmtBefore = db.prepare('SELECT payload FROM events WHERE chat_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?')
    this.stmtAfter = db.prepare('SELECT payload FROM events WHERE chat_id = ? AND seq > ? ORDER BY seq')
    this.stmtStartedUserBefore = db.prepare(`SELECT 1 FROM events WHERE chat_id = ? AND seq < ?
      AND json_extract(payload, '$.type') = 'user_message'
      AND json_extract(payload, '$.dispatchState') = 'started' LIMIT 1`)
    this.stmtNewest = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY seq DESC LIMIT ?')
    this.stmtLastId = db.prepare('SELECT event_id FROM events WHERE chat_id = ? ORDER BY seq DESC LIMIT 1')
    this.stmtUsageRows = db.prepare(`SELECT json_extract(payload, '$.agentId') AS agent_id, json_extract(payload, '$.usage') AS usage
      FROM events WHERE chat_id = ? AND json_extract(payload, '$.type') IN ('agent_message', 'turn_result')
      AND json_extract(payload, '$.usage') IS NOT NULL ORDER BY seq`)
    this.stmtUserImageRows = db.prepare(`SELECT event_id, json_array_length(json_extract(payload, '$.images')) AS count
      FROM events WHERE chat_id = ? AND json_extract(payload, '$.type') = 'user_message'
      AND json_extract(payload, '$.images') IS NOT NULL`)
    this.stmtTail = db.prepare('SELECT payload FROM events WHERE chat_id = ? ORDER BY CAST(substr(event_id, 5) AS INTEGER) DESC LIMIT 1')
    this.stmtNewestPos = db.prepare('SELECT seq, chat_id, event_id FROM events ORDER BY seq DESC LIMIT 1')
    this.stmtStanding = db.prepare('SELECT 1 FROM events WHERE seq = ? AND chat_id = ? AND event_id = ?')
    this.stmtChatsAfter = db.prepare('SELECT DISTINCT chat_id FROM events WHERE seq > ?')
    this.stmtInsert = db.prepare('INSERT INTO events(chat_id, event_id, payload) VALUES (?, ?, ?)')
    this.stmtReplace = db.prepare('UPDATE events SET payload = ? WHERE chat_id = ? AND event_id = ?')
  }
  create(chatId: string): void {
    this.metadata.set(chatId, { preview: null, participants: {}, usage: {}, userImageRefs: [] })
  }
  clearCache(): void {
    this.cache.clear()
    this.usageCache.clear()
    this.userImageCache.clear()
  }
  allMetadata(): Map<string, Metadata> { return this.metadata.asMap() }
  private trimCache(): void {
    let bytes = [...this.cache.values()].reduce((total, row) => total + row.bytes, 0)
    while (this.cache.size > MAX_CACHED_THREADS || bytes > MAX_CACHED_BYTES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      bytes -= this.cache.get(oldest)?.bytes ?? 0
      this.cache.delete(oldest)
    }
  }
  private noticeOutsideWrites(): void {
    const version = Number(this.stmtDataVersion.get()?.data_version)
    // Another connection wrote. What it rewrote is unknown, so no older position holds.
    if (version !== this.dataVersion) {
      this.cache.clear()
      this.usageCache.clear()
      this.userImageCache.clear()
      this.rewrites.clear()
      this.epoch = randomUUID()
      this.dataVersion = version
    }
  }
  get(chatId: string): ThreadEvent[] {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)
    if (held !== undefined) {
      this.cache.delete(chatId)
      this.cache.set(chatId, held)
      return held.events
    }
    const rows = this.stmtGetAll.all(chatId)
    const events = rows.map((row) => JSON.parse(String(row.payload)) as ThreadEvent)
    // UTF-16 plus object overhead is estimated conservatively; large transcripts are not retained.
    const bytes = rows.reduce((total, row) => total + String(row.payload).length * 4, 0)
    if (bytes <= MAX_CACHED_BYTES) {
      this.cache.set(chatId, { events, bytes })
      this.trimCache()
    }
    return events
  }
  /**
   * Up to `limit` newest events of a chat, oldest first, plus whether older events exist
   * and the chat's current rewrite position. Avoids reading and parsing a huge transcript
   * whole when serving a `newestFirst` snapshot.
   */
  newest(chatId: string, limit: number): { events: ThreadEvent[]; more: boolean; sync: EventSync } {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      const start = Math.max(0, held.length - limit)
      return { events: held.slice(start), more: start > 0, sync: this.sync(chatId) }
    }
    const rows = this.stmtNewest.all(chatId, limit + 1)
    const more = rows.length > limit
    const events = rows.slice(0, limit).reverse().map((row) => JSON.parse(String(row.payload)) as ThreadEvent)
    return { events, more, sync: this.sync(chatId) }
  }
  /** The newest stored event id in this chat, or undefined when empty. */
  lastEventId(chatId: string): string | undefined {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) return held.at(-1)?.id
    const row = this.stmtLastId.get(chatId)
    return row === undefined ? undefined : String(row.event_id)
  }
  /** Cumulative per-agent usage in O(1) from metadata, falling back to a one-time SQL scan for older rows. */
  usage(chatId: string): Record<string, Usage> {
    this.noticeOutsideWrites()
    const metaUsage = this.metadata.get(chatId)?.usage
    if (metaUsage !== undefined) return metaUsage
    const cachedUsage = this.usageCache.get(chatId)
    if (cachedUsage !== undefined) return cachedUsage
    const perAgent = new Map<string, Usage>()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      for (const event of held) {
        if (event.type !== 'agent_message' && event.type !== 'turn_result') continue
        const total = sumUsage(perAgent.get(event.agentId), event.usage)
        if (total !== undefined) perAgent.set(event.agentId, total)
      }
      const computed = Object.fromEntries(perAgent)
      setLru(this.usageCache, chatId, computed, MAX_META_FALLBACK_CACHE)
      return computed
    }
    for (const row of this.stmtUsageRows.all(chatId)) {
      if (typeof row.agent_id !== 'string' || typeof row.usage !== 'string') continue
      const total = sumUsage(perAgent.get(row.agent_id), JSON.parse(row.usage) as Usage)
      if (total !== undefined) perAgent.set(row.agent_id, total)
    }
    const computed = Object.fromEntries(perAgent)
    setLru(this.usageCache, chatId, computed, MAX_META_FALLBACK_CACHE)
    return computed
  }
  /** Event id and image count for user messages with images, O(1) from metadata with fallback cache. */
  userImageRefs(chatId: string): { eventId: string; count: number }[] {
    this.noticeOutsideWrites()
    const metaRefs = this.metadata.get(chatId)?.userImageRefs
    if (metaRefs !== undefined) return metaRefs
    const cachedRefs = this.userImageCache.get(chatId)
    if (cachedRefs !== undefined) return cachedRefs
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      const refs: { eventId: string; count: number }[] = []
      for (const event of held) {
        if (event.type === 'user_message' && event.images !== undefined && event.images.length > 0) {
          refs.push({ eventId: event.id, count: event.images.length })
        }
      }
      setLru(this.userImageCache, chatId, refs, MAX_META_FALLBACK_CACHE)
      return refs
    }
    const refs: { eventId: string; count: number }[] = []
    for (const row of this.stmtUserImageRows.all(chatId)) {
      const count = Number(row.count)
      if (count > 0) refs.push({ eventId: String(row.event_id), count })
    }
    setLru(this.userImageCache, chatId, refs, MAX_META_FALLBACK_CACHE)
    return refs
  }
  /**
   * Up to `limit` events right before `eventId`, oldest first, and whether the chat holds
   * any before them; undefined when it does not hold `eventId`. A thread too long for the
   * cache is read only that far back, not whole.
   */
  before(chatId: string, eventId: string, limit: number): { events: ThreadEvent[]; more: boolean } | undefined {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      const end = held.map((event) => event.id).lastIndexOf(eventId)
      if (end < 0) return undefined
      const start = Math.max(0, end - limit)
      return { events: held.slice(start, end), more: start > 0 }
    }
    const mark = this.stmtMarkSeq.get(chatId, eventId)
    if (mark === undefined) return undefined
    const rows = this.stmtBefore.all(chatId, Number(mark.seq), limit + 1)
    return { events: rows.slice(0, limit).reverse().map((row) => JSON.parse(String(row.payload)) as ThreadEvent), more: rows.length > limit }
  }
  /**
   * Every event strictly after `eventId`, oldest first; undefined when the chat does not
   * hold `eventId`. Reads only the tail on uncached large transcripts.
   */
  after(chatId: string, eventId: string): ThreadEvent[] | undefined {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      const index = held.findIndex((event) => event.id === eventId)
      return index === -1 ? undefined : held.slice(index + 1)
    }
    const mark = this.stmtMarkSeq.get(chatId, eventId)
    if (mark === undefined) return undefined
    return this.stmtAfter.all(chatId, Number(mark.seq)).map((row) => JSON.parse(String(row.payload)) as ThreadEvent)
  }
  /**
   * True when any user message strictly before `eventId` still has `dispatchState: 'started'`,
   * or when `eventId` is unknown (conservative fallback to a full transcript read).
   */
  hasStartedUserBefore(chatId: string, eventId: string): boolean {
    this.noticeOutsideWrites()
    const held = this.cache.get(chatId)?.events
    if (held !== undefined) {
      const index = held.findIndex((event) => event.id === eventId)
      if (index === -1) return true
      for (let i = 0; i < index; i += 1) {
        const event = held[i]
        if (event?.type === 'user_message' && event.dispatchState === 'started') return true
      }
      return false
    }
    const mark = this.stmtMarkSeq.get(chatId, eventId)
    if (mark === undefined) return true
    return this.stmtStartedUserBefore.get(chatId, Number(mark.seq)) !== undefined
  }
  tail(chatId: string): ThreadEvent[] {
    const row = this.stmtTail.get(chatId)
    return row === undefined ? [] : [JSON.parse(String(row.payload)) as ThreadEvent]
  }
  newestPosition(): TurnSweepMark | undefined {
    const row = this.stmtNewestPos.get()
    return row === undefined ? undefined : { seq: Number(row.seq), chatId: String(row.chat_id), eventId: String(row.event_id) }
  }
  /**
   * Chats with an event after `mark`, or undefined once the marked event is gone: a new row
   * takes the highest seq plus one, so only a standing mark proves later rows sort after it.
   * Event ids restart in every chat, so the chat id tells a reused seq from the marked row.
   */
  chatsAfter(mark: TurnSweepMark): string[] | undefined {
    const standing = this.stmtStanding.get(mark.seq, mark.chatId, mark.eventId)
    if (standing === undefined) return undefined
    return this.stmtChatsAfter.all(mark.seq).map((row) => String(row.chat_id))
  }
  append(chatId: string, event: ThreadEvent): void {
    const payload = JSON.stringify(event)
    this.stmtInsert.run(chatId, event.id, payload)
    const cached = this.cache.get(chatId)
    if (cached !== undefined) { cached.events.push(event); cached.bytes += payload.length * 4; this.trimCache() }
    const meta = this.metadata.get(chatId) ?? { preview: null, participants: {} }
    if ('agentId' in event && event.agentId !== undefined) meta.participants[event.agentId] = Math.max(meta.participants[event.agentId] ?? 0, event.ts)
    const line = previewLine(event)
    if (line !== undefined) {
      meta.preview = line
      const fromUser = line === null ? undefined : saidByUser(event)
      if (fromUser === undefined) delete meta.fromUser
      else meta.fromUser = fromUser
    }
    // A card with no lines draws nothing, so it leaves no count either.
    // A blank plan draws no card, so Confirm's stays the newest one that shows.
    if (event.type === 'todo_update') {
      if (event.todos.length === 0) delete meta.plan
      else { meta.plan = planProgress(event.todos); delete meta.confirm }
    }
    if (event.type === 'user_message' && event.confirmRequest !== undefined) {
      delete meta.plan
      meta.confirm = { eventId: event.id, request: event.confirmRequest }
    }
    if ((event.type === 'agent_message' || event.type === 'turn_result') && event.usage !== undefined) {
      if (meta.usage !== undefined) {
        const total = sumUsage(meta.usage[event.agentId], event.usage)
        if (total !== undefined) meta.usage[event.agentId] = total
      } else {
        this.usageCache.delete(chatId)
      }
    }
    if (event.type === 'user_message' && event.images !== undefined && event.images.length > 0) {
      if (meta.userImageRefs !== undefined) {
        meta.userImageRefs.push({ eventId: event.id, count: event.images.length })
      } else {
        this.userImageCache.delete(chatId)
      }
    }
    this.metadata.set(chatId, meta)
    if (event.type === 'outbound_draft_submission') this.outbound.set(JSON.stringify([chatId, event.draftId]), { chatId, event })
    if (event.type !== 'turn_result' && event.type !== 'agent_message') return
    const key = usageRunKey(chatId, event.turnId, event.agentId)
    const run = foldUsageEvent(this.runs.get(key), chatId, event)
    if (run !== undefined) this.runs.set(key, run)
  }
  replace(chatId: string, event: ThreadEvent): void {
    const payload = JSON.stringify(event)
    const result = this.stmtReplace.run(payload, chatId, event.id)
    if (result.changes === 0) throw new Error(`unknown event ${event.id}`)
    // Counted before anything can return early. A rewrite that is rolled back stays
    // counted, which only sends that event once more.
    const rewritten = this.rewrites.get(chatId) ?? { rev: 0, log: [] }
    rewritten.rev += 1
    rewritten.log.push({ rev: rewritten.rev, id: event.id })
    if (rewritten.log.length > REWRITE_LOG) rewritten.log.shift()
    this.rewrites.set(chatId, rewritten)
    if (event.type === 'agent_message' || event.type === 'turn_result') {
      this.usageCache.delete(chatId)
      const meta = this.metadata.get(chatId)
      if (meta?.usage !== undefined) {
        delete meta.usage
        this.metadata.set(chatId, meta)
      }
    }
    if (event.type === 'user_message') {
      this.userImageCache.delete(chatId)
      const meta = this.metadata.get(chatId)
      if (meta?.userImageRefs !== undefined) {
        delete meta.userImageRefs
        this.metadata.set(chatId, meta)
      }
    }
    const cached = this.cache.get(chatId)
    if (cached === undefined) return
    const index = cached.events.findIndex((held) => held.id === event.id)
    if (index === -1) return
    cached.bytes += payload.length * 4 - JSON.stringify(cached.events[index]).length * 4
    cached.events[index] = event
  }
  /** Where this chat's rewrites stand. Read it together with `get`, which can start a new epoch. */
  sync(chatId: string): EventSync {
    return { epoch: this.epoch, rev: this.rewrites.get(chatId)?.rev ?? 0 }
  }
  /**
   * Ids rewritten after `since`, or undefined when that cannot be told: the position
   * is from another run, was never handed out, or lies before what the log still holds.
   */
  rewrittenSince(chatId: string, since: EventSync): string[] | undefined {
    if (since.epoch !== this.epoch) return undefined
    const held = this.rewrites.get(chatId)
    const rev = held?.rev ?? 0
    if (since.rev === rev) return []
    if (held === undefined || since.rev > rev) return undefined
    const oldest = held.log[0]?.rev ?? rev + 1
    if (since.rev < oldest - 1) return undefined
    return [...new Set(held.log.filter((entry) => entry.rev > since.rev).map((entry) => entry.id))]
  }
  participants(chatId: string): string[] {
    return Object.entries(this.metadata.get(chatId)?.participants ?? {}).sort(([, a], [, b]) => b - a).map(([id]) => id)
  }
  /** What a chat's listing row says about its transcript, from one metadata read. */
  summary(chatId: string): { preview: string | null; fromUser?: boolean; plan?: PlanProgress; confirm?: { eventId: string; request: ConfirmRequest } } {
    const meta = this.metadata.get(chatId)
    return {
      preview: meta?.preview ?? null,
      ...(meta?.fromUser === undefined ? {} : { fromUser: meta.fromUser }),
      ...(meta?.plan === undefined ? {} : { plan: meta.plan }),
      ...(meta?.confirm === undefined ? {} : { confirm: meta.confirm }),
    }
  }
  unresolved(): UnresolvedOutboundSubmission[] { return [...this.outbound.values()].filter(({ event }) => event.status === 'started') }
  usageRuns(): UsageRun[] { return [...this.runs.values()] }
  /**
   * Reads the `message_search` index that migration 010's triggers keep. Every query
   * word must match the start of a word in the message; a message holding the words
   * together in order is a phrase hit. Order is phrase hits first, then newest, both
   * for which two of a chat's hits survive the cap and for the overall cut.
   */
  searchMessages(query: string, options: { chatIds: readonly string[]; perChat: number; limit: number }): SearchMessageHit[] {
    const expressions = messageSearchExpressions(query)
    if (expressions === null || options.chatIds.length === 0) return []
    const rows = this.db.prepare(`
      WITH hits AS (
        SELECT rowid AS seq, chat_id,
          ${expressions.phrase === null ? '1' : 'rowid IN (SELECT rowid FROM message_search WHERE message_search MATCH :phrase)'} AS phrase
        FROM message_search
        WHERE message_search MATCH :match AND chat_id IN (SELECT value FROM json_each(:chats))
      ), ranked AS (
        SELECT seq, chat_id, phrase, row_number() OVER (PARTITION BY chat_id ORDER BY phrase DESC, seq DESC) AS nth FROM hits
      )
      SELECT ranked.seq, ranked.chat_id, ranked.phrase, events.event_id,
        json_extract(events.payload, '$.ts') AS ts, json_extract(events.payload, '$.agentId') AS agent_id
      FROM ranked JOIN events ON events.seq = ranked.seq
      WHERE ranked.nth <= :perChat
      ORDER BY ranked.phrase DESC, ranked.seq DESC
      LIMIT :limit
    `).all({
      match: expressions.match,
      ...(expressions.phrase === null ? {} : { phrase: expressions.phrase }),
      chats: JSON.stringify(options.chatIds),
      perChat: options.perChat,
      limit: options.limit,
    })
    // FTS picks the excerpt around the matched words; its markers are stripped because
    // the client marks words itself, the same way for every kind of result. The cast is
    // needed: node:sqlite binds a number as REAL, and FTS5 then ignores the rowid and
    // answers with its first match, so every hit would show the same excerpt.
    const excerpt = this.db.prepare(`SELECT snippet(message_search, 1, '', '', '…', 16) AS text
      FROM message_search WHERE message_search MATCH ? AND rowid = CAST(? AS INTEGER)`)
    return rows.map((row) => {
      const agentId = row.agent_id
      return {
        chatId: String(row.chat_id),
        eventId: String(row.event_id),
        ...(typeof agentId === 'string' ? { agentId } : {}),
        ts: Number(row.ts),
        snippet: String(excerpt.get(expressions.match, Number(row.seq))?.text ?? '').replace(/\s+/g, ' ').trim(),
        phrase: Number(row.phrase) === 1,
      }
    })
  }
  /** One chat's matching event ids, oldest first: the newest `limit` of them, put back in order. */
  findInChat(chatId: string, query: string, limit: number): string[] {
    const expressions = messageSearchExpressions(query)
    if (expressions === null) return []
    return this.db.prepare(`
      SELECT event_id FROM (
        SELECT events.seq, events.event_id FROM message_search JOIN events ON events.seq = message_search.rowid
        WHERE message_search MATCH :match AND message_search.chat_id = :chat
        ORDER BY events.seq DESC LIMIT :limit
      ) ORDER BY seq
    `).all({ match: expressions.match, chat: chatId, limit }).map((row) => String(row.event_id))
  }
  saveDocument(chatId: string, documentId: string, bytes: Uint8Array): void {
    this.db.prepare('INSERT OR REPLACE INTO documents(chat_id, document_id, bytes) VALUES (?, ?, ?)').run(chatId, documentId, bytes)
  }
  loadDocument(chatId: string, documentId: string): Uint8Array | undefined {
    const row = this.db.prepare('SELECT bytes FROM documents WHERE chat_id = ? AND document_id = ?').get(chatId, documentId)
    return row?.bytes instanceof Uint8Array ? row.bytes : undefined
  }
  documentIds(chatId: string): Set<string> {
    const rows = this.db.prepare('SELECT document_id FROM documents WHERE chat_id = ?').all(chatId)
    return new Set(rows.map((row) => String(row.document_id)))
  }
  delete(chatId: string): void {
    this.cache.delete(chatId)
    this.usageCache.delete(chatId)
    this.userImageCache.delete(chatId)
    this.db.prepare('DELETE FROM events WHERE chat_id = ?').run(chatId)
    this.db.prepare('DELETE FROM documents WHERE chat_id = ?').run(chatId)
    this.metadata.delete(chatId)
    this.rewrites.delete(chatId)
    this.db.prepare("DELETE FROM records WHERE collection IN ('usageRuns', 'outboundSubmissions') AND json_extract(value, '$.chatId') = ?").run(chatId)
  }
}

/**
 * The FTS5 expressions for one typed query: `match` wants every word as a word prefix
 * anywhere in the message, `phrase` wants them adjacent and in order (null for a
 * single word, where the two are the same). Each word is quoted, so nothing typed can
 * be read as FTS syntax (`OR`, `NEAR`, a column filter).
 */
export function messageSearchExpressions(query: string): { match: string; phrase: string | null } | null {
  const words = searchWords(query)
  if (words.length === 0) return null
  return {
    match: words.map((word) => `"${word}"*`).join(' '),
    phrase: words.length === 1 ? null : `"${words.join(' ')}"*`,
  }
}

export class SqliteBundles {
  constructor(private db: DatabaseSync) {}
  get(skillId: string): SkillBundleFile[] {
    return this.db.prepare('SELECT path, bytes, sha256, mode FROM skill_files WHERE skill_id = ? ORDER BY path').all(skillId).map((row) => {
      if (!(row.bytes instanceof Uint8Array)) throw new Error('invalid stored skill bytes')
      return { path: String(row.path), bytes: row.bytes, sha256: String(row.sha256), mode: Number(row.mode) }
    })
  }
  set(skillId: string, files: readonly SkillBundleFile[]): void {
    this.delete(skillId)
    const insert = this.db.prepare('INSERT INTO skill_files(skill_id, path, bytes, sha256, mode) VALUES (?, ?, ?, ?, ?)')
    for (const file of files) insert.run(skillId, file.path, file.bytes, file.sha256, file.mode)
  }
  delete(skillId: string): void { this.db.prepare('DELETE FROM skill_files WHERE skill_id = ?').run(skillId) }
}

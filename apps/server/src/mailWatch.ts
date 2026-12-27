import { MAIL_LABEL_NAME, mailAddressLine, type MailAddress, type MailLabel, type MailWatchSettings } from '@manor/contracts'
import { DM_ROUTINE_PUBLISH_MARKER } from './composer.js'
import type { MailModule } from './mailModule.js'
import { untrusted } from './mailPrompt.js'
import { normalAddress, type MailArrival, type MailBulkHeaders, type MailSource } from './mailSource.js'
import type { Store, TriggerEvent, TriggerEventDraft } from './store.js'
import { isRecord } from './isRecord.js'

/** The `source` of the watch's rows in `trigger_events`. */
export const MAIL_WATCH_SOURCE = 'mail'
/** The routine id the report turns carry, so a DM groups them as one routine's runs. */
export const MAIL_WATCH_ROUTINE_ID = 'mail-watch'
/** How often the server that runs routines checks the Inbox while the watch is on. */
export const MAIL_WATCH_INTERVAL_MS = 60_000
/** The most new mails one check records; after a longer gap the newest are kept. */
export const MAIL_WATCH_ARRIVALS_MAX = 200
/** How far back a renumbered Inbox is read before the last check: clocks and IMAP's whole seconds drift. Dedupe drops the overlap. */
const RENUMBERED_OVERLAP_MS = 10 * 60_000
/** A row left in processing this long is taken again: its server died, or its triage failed once. */
export const MAIL_WATCH_PROCESSING_STALE_MS = 20 * 60_000
/** How much of a mail's newest message the report turn sees. */
const REPORT_SNIPPET_CHARS = 400

/** Where the last check left off: the Inbox numbering, the highest uid seen, and when; `startedAt` is when the watch began. */
interface MailWatchCursor {
  uidValidity: string
  lastSeenUid: number
  checkedAt: number
  startedAt: number
}

/** What a row keeps of its mail: headers only, never a body. */
export interface MailWatchSummary {
  threadId: string
  from: MailAddress
  subject: string
  at: number
  bulk: MailBulkHeaders
}

function parseCursor(value: string | undefined): MailWatchCursor | undefined {
  if (value === undefined) return undefined
  try {
    const parsed = JSON.parse(value) as Partial<MailWatchCursor>
    return typeof parsed.uidValidity === 'string' && typeof parsed.lastSeenUid === 'number' && typeof parsed.checkedAt === 'number' && typeof parsed.startedAt === 'number'
      ? { uidValidity: parsed.uidValidity, lastSeenUid: parsed.lastSeenUid, checkedAt: parsed.checkedAt, startedAt: parsed.startedAt }
      : undefined
  } catch {
    return undefined
  }
}

/** Whether `address` is named by one of `rules`: a whole address, or its domain or a parent domain. */
export function senderMatches(address: string, rules: readonly string[]): boolean {
  const bare = normalAddress(address)
  const domain = bare.slice(bare.lastIndexOf('@') + 1)
  return rules.some((rule) => {
    if (!rule.startsWith('@') && rule.includes('@')) return rule === bare
    const wanted = rule.replace(/^@/, '')
    return domain === wanted || domain.endsWith(`.${wanted}`)
  })
}

export type MailRuleVerdict = { pass: true; important: boolean } | { pass: false; reason: string }

/**
 * The first stage of the filter, with no model: an always-important sender passes
 * whatever else is true, a blocked sender and list or bulk mail are noise.
 */
export function mailRuleVerdict(summary: Pick<MailWatchSummary, 'from' | 'bulk'>, settings: Pick<MailWatchSettings, 'important' | 'blocked'>): MailRuleVerdict {
  const from = summary.from.address
  if (senderMatches(from, settings.important)) return { pass: true, important: true }
  if (senderMatches(from, settings.blocked)) return { pass: false, reason: 'Blocked sender' }
  if (summary.bulk.listUnsubscribe) return { pass: false, reason: 'List-Unsubscribe header' }
  if (summary.bulk.listId) return { pass: false, reason: 'List-Id header' }
  const precedence = summary.bulk.precedence
  if (precedence === 'bulk' || precedence === 'list' || precedence === 'junk') return { pass: false, reason: `Precedence: ${precedence}` }
  return { pass: true, important: false }
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

/**
 * Whether the window is open at `now`, read on the wall clock of the window's own time
 * zone, never the host's. `until` is not included; an `until` at or before `from`
 * closes the window after midnight, and those hours belong to the day it opened.
 */
export function mailWatchWindowOpen(now: number, window: Pick<MailWatchSettings, 'days' | 'from' | 'until' | 'timezone'>): boolean {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: window.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now)
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? ''
  const day = WEEKDAYS[part('weekday')] ?? 0
  const minute = Number(part('hour')) * 60 + Number(part('minute'))
  const from = minutesOf(window.from)
  const until = minutesOf(window.until)
  if (from < until) return window.days.includes(day) && minute >= from && minute < until
  if (minute >= from) return window.days.includes(day)
  return minute < until && window.days.includes(day === 1 ? 7 : day - 1)
}

/** One mail the report turn tells the user about. */
interface Passed {
  summary: MailWatchSummary
  label: Exclude<MailLabel, 'other'>
  draft?: 'ready' | 'failed'
}

/**
 * The report turn's message: the instruction, the user's "What is important", then the mails as
 * untrusted JSON. It always has news, so it always ends with the publish marker.
 */
export function mailReportPrompt(passed: readonly { summary: MailWatchSummary; label: MailLabel; draft?: 'ready' | 'failed'; snippet: string }[], important: string): string {
  return [
    passed.length === 1 ? 'A new mail passed the user\'s mail filter.' : `${passed.length} new mails passed the user's mail filter.`,
    'Tell the user in one short message: for each mail who sent it, the subject, what it is in a few words, and anything with a date or deadline in it, such as an interview, an appointment or a due date.',
    'Name the Mail tab each one is in. Where a reply draft is ready, say it waits under Reply in Mail; never paste the draft.',
    'If a mail belongs to another bot\'s area, such as job applications, interview invitations or recruiter replies, pass it to that bot with message_bot and say so.',
    'Answer no mail, send nothing and change nothing in the mailbox.',
    ...(important.trim() === '' ? [] : ['What is important to the user, in their own words, which can also say which bot handles what:', important.trim()]),
    `There is always something to tell here: end with ${DM_ROUTINE_PUBLISH_MARKER}.`,
    '',
    untrusted(passed.map(({ summary, label, draft, snippet }) => ({
      tab: MAIL_LABEL_NAME[label],
      from: mailAddressLine(summary.from),
      subject: summary.subject,
      received: new Date(summary.at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      ...(draft === undefined ? {} : { replyDraft: draft }),
      newestMessageStart: snippet,
    }))),
  ].join('\n')
}

interface MailWatchOptions {
  store: Pick<Store, 'recordTriggerEvents' | 'listTriggerEvents' | 'holdTriggerEvents' | 'claimTriggerEvents' | 'settleTriggerEvent' | 'getTriggerCursor' | 'setTriggerCursor'>
  source: Pick<MailSource, 'account' | 'inboxStatus' | 'arrivals'>
  mail: Pick<MailModule, 'cache' | 'refresh' | 'pollFailed' | 'runTriage' | 'label' | 'setBotLabel' | 'broadcastState' | 'composeDraft' | 'cachedThread'>
  settings: () => MailWatchSettings
  /**
   * Starts the report turn in the bot's DM and notifies the user. Absent, or with no
   * bot picked, the watch labels and drafts without a report.
   */
  report?: (botId: string, text: string) => Promise<void>
  now?: () => number
}

const reason = (error: unknown, fallback: string) => (error instanceof Error && error.message !== '' ? error.message : fallback)

/**
 * The mail watch, on the server that runs routines while Settings → Mail has it on.
 * Each tick asks the Inbox for its UIDNEXT; only when that moved does it read the new
 * mails' headers, and records each once in `trigger_events`. New mail refreshes the
 * Mail door at once. Inside the user's window the recorded mail goes through the rules,
 * then the triage run; Needs attention gets a reply draft kept in Mail, and the picked
 * bot tells the user about everything that landed in a tab in one DM message.
 * Outside the window the rows wait as `held` and go as one batch at the next opening.
 *
 * The rules also run before every triage run, window or not, so list mail and blocked
 * senders go to Other without a model reading them, in the tabs as in the reports.
 *
 * It never sends, archives or flags mail: it has no way to. A row is marked dispatched
 * before its draft and report, so a crash afterwards can drop a report but never repeat one.
 */
export class MailWatch {
  /** A tick is checking or dispatching. */
  private running = false
  /** A screen in progress, which a triage run waits for instead of starting a second check beside it. */
  private screening: Promise<boolean> | undefined
  /** Set by the first tick: only the server that runs the watch screens for triage. */
  private ticking = false
  /** Set once the state of an earlier on period is cleared, so ticks with the watch off write nothing more. */
  private cleared = false

  constructor(private readonly options: MailWatchOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /** One check and dispatch. Never throws; while the watch is off it only forgets the last on period, once. */
  async tick(): Promise<void> {
    const settings = this.options.settings()
    this.ticking = true
    if (this.running || this.screening !== undefined || (!settings.on && this.cleared)) return
    this.running = true
    try {
      if (!settings.on) return await this.clear()
      await this.dispatch(settings, await this.screenOnce(settings))
    } catch (error: unknown) {
      console.warn(`[manor] the mail watch check failed: ${reason(error, 'unknown error')}`)
    } finally {
      this.running = false
    }
  }

  /**
   * Before a triage run: records what is new and labels the noise Other, so the run never
   * offers it to the model. Joins a screen under way, else checks again, also while a tick
   * drafts, since mail may have come in since its own screen. Throws when the Inbox could
   * not be checked, so the run stops before any mail reaches a model.
   */
  async screenForTriage(): Promise<void> {
    const settings = this.options.settings()
    if (!this.ticking || !settings.on) return
    try {
      await (this.screening ?? this.screenOnce(settings))
    } catch (error: unknown) {
      throw new Error(`New mail could not be checked against the mail filter, so nothing was sorted: ${reason(error, 'unknown error')}`)
    }
  }

  /** Turned off: the next check starts from now, and mail still waiting from before is not reported later. */
  private async clear(): Promise<void> {
    const { store } = this.options
    const now = this.now()
    // `now + 1` also takes the rows a crash left in processing: nothing here is dispatching.
    for (const event of await store.claimTriggerEvents(MAIL_WATCH_SOURCE, now, now + 1)) {
      await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: 'The mail watch was turned off' })
    }
    // An empty value reads as no cursor.
    if (await store.getTriggerCursor(MAIL_WATCH_SOURCE)) await store.setTriggerCursor(MAIL_WATCH_SOURCE, '')
    this.cleared = true
  }

  /** One screen at a time: the check reads and saves the cursor, so two beside each other would race. */
  private screenOnce(settings: MailWatchSettings): Promise<boolean> {
    this.cleared = false
    const screening = this.screen(settings).finally(() => {
      if (this.screening === screening) this.screening = undefined
    })
    this.screening = screening
    return screening
  }

  /** Check, refresh on new mail, then the rules on every waiting row. Answers whether the cache was just refreshed. */
  private async screen(settings: MailWatchSettings): Promise<boolean> {
    const { store, mail } = this.options
    const fresh = await this.check() > 0
    if (fresh) await mail.refresh()
    let relabelled = false
    for (const event of await store.listTriggerEvents(MAIL_WATCH_SOURCE, { open: true })) {
      const summary = parseSummary(event.summary)
      // An unreadable row is settled, and reported, when the window opens.
      if (summary === undefined) continue
      const verdict = mailRuleVerdict(summary, settings)
      if (verdict.pass || mail.label(summary.threadId) === 'other') continue
      relabelled = mail.setBotLabel(summary.threadId, 'other', verdict.reason) || relabelled
    }
    if (relabelled) await mail.broadcastState().catch(() => undefined)
    return fresh
  }

  /** Records the mail that is new since the cursor; answers how many rows were new. */
  private async check(): Promise<number> {
    const { store, source } = this.options
    const checkedAt = this.now()
    const status = await source.inboxStatus()
    const cursor = parseCursor(await store.getTriggerCursor(MAIL_WATCH_SOURCE))
    const save = (next: MailWatchCursor) => store.setTriggerCursor(MAIL_WATCH_SOURCE, JSON.stringify(next))
    // The first check after the watch is turned on starts from now: the mail already there is not news.
    if (cursor === undefined) {
      await save({ uidValidity: status.uidValidity, lastSeenUid: status.uidNext - 1, checkedAt, startedAt: checkedAt })
      return 0
    }
    const sameNumbering = cursor.uidValidity === status.uidValidity
    if (sameNumbering && status.uidNext - 1 <= cursor.lastSeenUid) {
      await save({ ...cursor, checkedAt })
      return 0
    }
    // A renumbered Inbox makes every uid meaningless: what the server took in since the last check is new,
    // but never what was there before the watch began.
    const since = Math.max(cursor.startedAt, cursor.checkedAt - RENUMBERED_OVERLAP_MS)
    const arrivals = await source.arrivals(sameNumbering ? { afterUid: cursor.lastSeenUid } : { since }, MAIL_WATCH_ARRIVALS_MAX)
    // Renumbered between STATUS and the read: the uids were asked in the old numbering. The next tick starts over.
    if (arrivals.uidValidity !== status.uidValidity) return 0
    const account = source.account()
    const recorded = await store.recordTriggerEvents(arrivals.messages
      .filter((message) => normalAddress(message.from.address) !== account)
      .map(draftOf))
    const highest = Math.max(0, ...arrivals.messages.map((message) => message.uid))
    await save({ ...cursor, uidValidity: arrivals.uidValidity, lastSeenUid: Math.max(status.uidNext - 1, highest), checkedAt })
    return recorded.length
  }

  /** `refreshed` says the Mail cache was just brought up to date; held mail needs that first. */
  private async dispatch(settings: MailWatchSettings, refreshed: boolean): Promise<void> {
    const { store, mail } = this.options
    const now = this.now()
    if (!mailWatchWindowOpen(now, settings)) {
      await store.holdTriggerEvents(MAIL_WATCH_SOURCE)
      return
    }
    const events = await store.claimTriggerEvents(MAIL_WATCH_SOURCE, now, now - MAIL_WATCH_PROCESSING_STALE_MS)
    if (events.length === 0) return
    if (!refreshed) await mail.refresh()
    // A failed poll leaves the cache as it was: a mail missing from it is not proof it left the Inbox.
    if (mail.pollFailed()) {
      for (const event of events) await store.settleTriggerEvent(event.id, { status: 'pending', filterReason: event.filterReason ?? undefined })
      return
    }
    const kept: { event: TriggerEvent; summary: MailWatchSummary; important: boolean }[] = []
    let relabelled = false
    for (const event of events) {
      const summary = parseSummary(event.summary)
      if (summary === undefined) {
        console.warn(`[manor] mail watch dropped trigger event ${event.id}: its summary could not be read`)
        await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: 'Invalid summary' })
        continue
      }
      // Archived before the window opened, here or on another device: already handled.
      if (mail.cache?.inboxThread(summary.threadId) === undefined) {
        await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: 'Left the Inbox' })
        continue
      }
      const verdict = mailRuleVerdict(summary, settings)
      if (verdict.pass) {
        kept.push({ event, summary, important: verdict.important })
        continue
      }
      // The same filter sorts the Mail tabs: noise goes to Other, which no tab shows.
      relabelled = mail.setBotLabel(summary.threadId, 'other', verdict.reason) || relabelled
      await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: verdict.reason, label: 'other' })
    }
    if (relabelled) await mail.broadcastState().catch(() => undefined)
    if (kept.length === 0) return
    if (kept.some(({ summary }) => mail.label(summary.threadId) === undefined) && !await mail.runTriage()) {
      // Another triage run holds the mailbox; the next tick takes these again.
      for (const { event } of kept) await store.settleTriggerEvent(event.id, { status: 'pending', filterReason: event.filterReason ?? undefined })
      return
    }
    const passed: Passed[] = []
    for (const { event, summary, important } of kept) {
      let label = mail.label(summary.threadId)
      if (important && (label === undefined || label === 'other') && mail.setBotLabel(summary.threadId, 'reply', 'From a sender you marked as always important.')) {
        label = 'reply'
        relabelled = true
      }
      if (label === undefined) {
        // Once more after the stale time, since the next tick would hit the same limit or outage. The kept reason marks the retry.
        await store.settleTriggerEvent(event.id, { status: event.filterReason === null ? 'processing' : 'failed', filterReason: 'The triage run gave this mail no label.' })
      } else if (label === 'other') {
        await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: 'Labelled Other by triage', label })
      } else {
        await store.settleTriggerEvent(event.id, { status: 'dispatched', label })
        passed.push({ summary, label })
      }
    }
    if (relabelled) await mail.broadcastState().catch(() => undefined)
    if (passed.length === 0) return
    // The report shows a thread's newest mail, so another one still waiting for its retry would repeat it.
    for (const event of await store.listTriggerEvents(MAIL_WATCH_SOURCE)) {
      if (event.status !== 'processing' || event.filterReason === null) continue
      const summary = parseSummary(event.summary)
      const entry = passed.find((candidate) => candidate.summary.threadId === summary?.threadId)
      if (summary === undefined || entry === undefined) continue
      if (summary.at > entry.summary.at) entry.summary = summary
      await store.settleTriggerEvent(event.id, { status: 'filtered', filterReason: 'Reported with another mail in its thread' })
    }
    for (const entry of passed) {
      if (entry.label !== 'reply') continue
      try {
        await mail.composeDraft(entry.summary.threadId)
        entry.draft = 'ready'
      } catch (error: unknown) {
        entry.draft = 'failed'
        console.warn(`[manor] the mail watch could not draft a reply: ${reason(error, 'unknown error')}`)
      }
    }
    // The report turn may wait behind a long reply in that DM; the next check does not wait for it.
    void this.reportPassed(passed, settings)
  }

  private async reportPassed(passed: readonly Passed[], settings: MailWatchSettings): Promise<void> {
    const { report, mail } = this.options
    if (report === undefined || settings.reportBotId === null) return
    try {
      const items = passed.map((entry) => ({
        ...entry,
        snippet: (mail.cachedThread(entry.summary.threadId)?.messages.at(-1)?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, REPORT_SNIPPET_CHARS),
      }))
      await report(settings.reportBotId, mailReportPrompt(items, settings.description))
    } catch (error: unknown) {
      console.warn(`[manor] the mail watch report did not run: ${reason(error, 'unknown error')}`)
    }
  }
}

/** The summary a row was recorded with, or undefined when the stored text is not one. */
function parseSummary(raw: string): MailWatchSummary | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  const { threadId, from, subject, at, bulk } = parsed
  if (typeof threadId !== 'string' || typeof subject !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return undefined
  if (!isRecord(from) || !isRecord(bulk)) return undefined
  const { name, address } = from
  const { listUnsubscribe, listId, precedence } = bulk
  if (typeof name !== 'string' || typeof address !== 'string') return undefined
  if (typeof listUnsubscribe !== 'boolean' || typeof listId !== 'boolean') return undefined
  if (precedence !== undefined && typeof precedence !== 'string') return undefined
  return {
    threadId,
    from: { name, address },
    subject,
    at,
    bulk: { listUnsubscribe, listId, ...(precedence === undefined ? {} : { precedence }) },
  }
}

function draftOf(message: MailArrival): TriggerEventDraft {
  const summary: MailWatchSummary = {
    threadId: message.threadId,
    from: message.from,
    subject: message.subject.slice(0, 300),
    at: message.receivedAt ?? message.at,
    bulk: message.bulk,
  }
  return {
    source: MAIL_WATCH_SOURCE,
    sourceKey: message.key,
    receivedAt: message.receivedAt ?? message.at,
    summary: JSON.stringify(summary),
  }
}

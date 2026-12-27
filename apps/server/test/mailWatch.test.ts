import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_HOUSE_SETTINGS, MAIL_FILTER_WRITE_FILE, MAIL_WATCH_DESCRIPTION_DEFAULT, type Driver, type MailWatchSettings, type TurnInput } from '@manor/contracts'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { MailFixtureSource } from '../src/mailFixtureSource.js'
import { UserInputCapabilities } from '../src/interactionCapability.js'
import { MailFilterRequestSchema, MailFilterWriter } from '../src/mailFilterTool.js'
import { MailModule } from '../src/mailModule.js'
import { MAIL_WATCH_PROCESSING_STALE_MS, MAIL_WATCH_SOURCE, MailWatch, mailWatchWindowOpen } from '../src/mailWatch.js'
import { McpHttpHost } from '../src/mcp/httpHost.js'
import type { OutboundSendPort } from '../src/outboundSend.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { marlow } from './helpers.js'

const dirs: string[] = []
const servers: Server[] = []
const stores: ReturnType<typeof createSqliteStore>[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
  vi.restoreAllMocks()
})

/** Thursday 26 November 2026, 13:00 in Amsterdam: inside the default window. */
const THURSDAY_1300 = Date.UTC(2026, 10, 26, 12)
const MINUTE = 60_000

async function toolHost(): Promise<McpHttpHost> {
  let host: McpHttpHost | undefined
  const server = createServer((request, response) => { void host!.handle(request, response) })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  host = new McpHttpHost(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  return host
}

/** A send port that fails the test the moment anything reaches it. */
class TrapSend implements OutboundSendPort {
  touched = false
  send(): never {
    this.touched = true
    throw new Error('The mail watch reached the send port.')
  }
}

async function setup(watch: Partial<MailWatchSettings> = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-mail-watch-'))
  dirs.push(dir)
  const store = createSqliteStore({ filename: path.join(dir, 'manor.db'), seed: true, bots: [marlow] })
  stores.push(store)
  let clock = THURSDAY_1300
  const source = new MailFixtureSource({ now: clock - 60 * MINUTE })
  const inner = createMockDriver({ deltaDelayMs: 0 })
  const turns: TurnInput[] = []
  let failures = 0
  const driver: Driver = {
    startTurn: (input) => {
      turns.push(input)
      if (failures === 0) return inner.startTurn(input)
      failures -= 1
      return { events: (async function* () { yield { type: 'error' as const, message: 'The usage limit is reached.' } })(), stop: () => undefined }
    },
  }
  const settings: MailWatchSettings = { ...DEFAULT_HOUSE_SETTINGS.mailWatch, on: true, reportBotId: marlow.id, ...watch }
  const send = new TrapSend()
  let watcher: MailWatch | undefined
  const mail = new MailModule({
    source,
    cacheFile: path.join(dir, 'mail-cache.db'),
    projectIds: async () => [],
    broadcast: () => undefined,
    now: () => clock,
    runtime: { bots: () => [marlow], resolveDriver: () => driver, ensureScratchDir: async (id) => path.join(dir, id) },
    send,
    toolHost: await toolHost(),
    important: () => (settings.on ? settings.description : ''),
    screen: () => watcher?.screenForTriage() ?? Promise.resolve(),
  })
  await mail.refresh()
  const reports: { botId: string; text: string }[] = []
  watcher = new MailWatch({
    store,
    source,
    mail,
    settings: () => settings,
    report: async (botId, text) => { reports.push({ botId, text }) },
    now: () => clock,
  })
  const deliver = (fields: { subject: string; from: string; text: string; newsletter?: boolean }) => {
    clock += 1_000
    return source.deliver({
      threadId: `t-${fields.subject.toLowerCase().replace(/\W+/g, '-')}`,
      subject: fields.subject,
      from: { name: '', address: fields.from },
      text: fields.text,
      at: clock,
      ...(fields.newsletter === true ? { bulk: { listUnsubscribe: true, listId: false } } : {}),
    })
  }
  const rows = () => store.listTriggerEvents(MAIL_WATCH_SOURCE)
  // A run the user starts from Mail: the watch's rules run first.
  const clickTriage = () => mail.handle({ type: 'mail_triage_run' }, () => undefined)
  const triagePrompts = () => turns.map((input) => input.catchUp[0]).flatMap((first) => first?.type === 'user_message' && first.text.startsWith('Sort the user') ? [first.text] : [])
  return {
    store, source, mail, watcher, settings, send, reports, turns, deliver, rows, triagePrompts, clickTriage,
    at: (time: number) => { clock = time },
    advance: (ms: number) => { clock += ms },
    /** The next `count` turns end on an error. */
    failTriage: (count: number) => { failures = count },
  }
}

describe('trigger events', () => {
  it('keeps one row for one message, however often it is recorded', async () => {
    const { store, rows } = await setup()
    const draft = { source: MAIL_WATCH_SOURCE, sourceKey: '1834567890123', receivedAt: THURSDAY_1300, summary: '{}' }
    expect(await store.recordTriggerEvents([draft])).toHaveLength(1)
    expect(await store.recordTriggerEvents([draft, { ...draft }])).toEqual([])
    expect(await rows()).toHaveLength(1)
  })
})

describe('the mail watch check', () => {
  it('reads nothing and starts no turn while UIDNEXT has not moved', async () => {
    const { source, watcher, turns, rows } = await setup()
    const arrivals = vi.spyOn(source, 'arrivals')
    await watcher.tick()
    await watcher.tick()
    await watcher.tick()
    expect(arrivals).not.toHaveBeenCalled()
    expect(turns).toEqual([])
    expect(await rows()).toEqual([])
  })

  it('picks up ten mails that came in during a gap, each once', async () => {
    const { watcher, deliver, rows, source, advance } = await setup()
    await watcher.tick()
    advance(3 * 60 * MINUTE)
    for (let index = 1; index <= 10; index += 1) deliver({ subject: `Note ${index}`, from: `friend${index}@example.org`, text: 'Just so you know.' })
    const arrivals = vi.spyOn(source, 'arrivals')
    await watcher.tick()
    await watcher.tick()
    const recorded = await rows()
    expect(recorded).toHaveLength(10)
    expect(new Set(recorded.map((row) => row.sourceKey)).size).toBe(10)
    expect(arrivals).toHaveBeenCalledTimes(1)
  })

  it('takes a renumbered Inbox by date instead of by uid, and repeats nothing', async () => {
    const { watcher, deliver, rows, source, advance } = await setup()
    await watcher.tick()
    advance(MINUTE)
    deliver({ subject: 'After the rebuild', from: 'friend@example.org', text: 'Hello again.' })
    source.renumber('2', 1_000)
    await watcher.tick()
    await watcher.tick()
    const recorded = await rows()
    expect(recorded.map((row) => JSON.parse(row.summary).subject)).toEqual(['After the rebuild'])
  })

  it('does nothing at all with the setting off', async () => {
    const { source, watcher, deliver, rows, settings, turns } = await setup({ on: false })
    const status = vi.spyOn(source, 'inboxStatus')
    deliver({ subject: 'Hello', from: 'friend@example.org', text: 'Can you please call me?' })
    await watcher.tick()
    expect(status).not.toHaveBeenCalled()
    expect(await rows()).toEqual([])
    expect(turns).toEqual([])
    expect(settings.on).toBe(false)
  })

  it('starts from now when it is turned on again, and drops what waited from before', async () => {
    const { store, watcher, deliver, rows, settings, reports, at } = await setup()
    const saturday = Date.UTC(2026, 10, 28, 9)
    at(saturday)
    await watcher.tick()
    deliver({ subject: 'Before', from: 'friend@example.org', text: 'Can you please call me?' })
    await watcher.tick()
    expect((await rows()).map((row) => row.status)).toEqual(['held'])

    // A row a server was still dispatching when it died goes too.
    await store.claimTriggerEvents(MAIL_WATCH_SOURCE, saturday, 0)
    settings.on = false
    await watcher.tick()
    deliver({ subject: 'While off', from: 'friend@example.org', text: 'Can you please call me?' })
    await watcher.tick()

    settings.on = true
    at(saturday + 48 * 60 * MINUTE)
    await watcher.tick()
    expect((await rows()).map((row) => row.status)).toEqual(['filtered'])
    deliver({ subject: 'After', from: 'friend@example.org', text: 'Can you please call me?' })
    await watcher.tick()
    expect((await rows()).map((row) => [JSON.parse(row.summary).subject, row.status])).toEqual([['Before', 'filtered'], ['After', 'dispatched']])
    expect(reports).toHaveLength(1)
  })
})

describe('the mail filter', () => {
  it('filters a List-Unsubscribe newsletter before any model sees it, while an always-important sender passes', async () => {
    const { watcher, deliver, rows, triagePrompts, reports } = await setup({ important: ['school.example'] })
    await watcher.tick()
    deliver({ subject: 'Weekly deals', from: 'news@shop.example', text: 'Big savings inside.', newsletter: true })
    deliver({ subject: 'Parent evening', from: 'office@school.example', text: 'Can you please confirm you come?', newsletter: true })
    await watcher.tick()
    const bySubject = new Map((await rows()).map((row) => [JSON.parse(row.summary).subject, row]))
    expect(bySubject.get('Weekly deals')).toMatchObject({ status: 'filtered', filterReason: 'List-Unsubscribe header', label: 'other' })
    expect(bySubject.get('Parent evening')).toMatchObject({ status: 'dispatched', label: 'reply' })
    expect(triagePrompts().join('\n')).not.toContain('Weekly deals')
    expect(reports).toHaveLength(1)
    expect(reports[0]!.text).not.toContain('Weekly deals')
  })

  it('hands the next triage run the saved "What is important", and nothing of it while the watch is off', async () => {
    const { watcher, deliver, triagePrompts, settings, mail, clickTriage } = await setup()
    expect(settings.description).toBe(MAIL_WATCH_DESCRIPTION_DEFAULT)
    settings.description = 'Only mail about the house renovation matters.'
    await watcher.tick()
    deliver({ subject: 'Tiles', from: 'builder@example.org', text: 'Which tiles do you want?' })
    await watcher.tick()
    expect(triagePrompts()).toHaveLength(1)
    expect(triagePrompts()[0]).toContain('What is important to the user, in their own words.')
    expect(triagePrompts()[0]).toContain('Only mail about the house renovation matters.')
    settings.on = false
    deliver({ subject: 'Grout', from: 'builder@example.org', text: 'And the grout colour?' })
    await mail.refresh()
    await clickTriage()
    expect(triagePrompts()).toHaveLength(2)
    expect(triagePrompts()[1]).not.toContain('house renovation')
  })
})

describe('the rules before any triage run', () => {
  it('labels list mail Other before a run the Mail view starts, outside the window too', async () => {
    const { watcher, deliver, mail, triagePrompts, rows, at, clickTriage } = await setup()
    at(Date.UTC(2026, 10, 28, 9))
    await watcher.tick()
    deliver({ subject: 'Weekly deals', from: 'news@shop.example', text: 'Big savings inside.', newsletter: true })
    deliver({ subject: 'Saturday question', from: 'friend@example.org', text: 'Can you please let me know?' })
    await mail.refresh()
    await clickTriage()
    expect(triagePrompts()).toHaveLength(1)
    expect(triagePrompts()[0]).toContain('Saturday question')
    expect(triagePrompts()[0]).not.toContain('Weekly deals')
    expect(mail.label('t-weekly-deals')).toBe('other')
    expect((await rows()).map((row) => row.status)).toEqual(['pending', 'pending'])
  })

  it('waits for a check already under way, and sorts nothing when the Inbox cannot be checked', async () => {
    const { watcher, deliver, mail, source, triagePrompts, at, clickTriage } = await setup()
    at(Date.UTC(2026, 10, 28, 9))
    await watcher.tick()
    deliver({ subject: 'Weekly deals', from: 'news@shop.example', text: 'Big savings inside.', newsletter: true })
    const status = source.inboxStatus.bind(source)
    let release: (() => void) | undefined
    vi.spyOn(source, 'inboxStatus').mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve })
      return status()
    })
    const ticking = watcher.tick()
    await mail.refresh()
    const screening = vi.spyOn(watcher, 'screenForTriage')
    const triage = clickTriage()
    // The run reaches the filter while the tick still waits on the Inbox.
    await vi.waitFor(() => expect(screening).toHaveBeenCalled())
    release!()
    await Promise.all([ticking, triage])
    expect(triagePrompts().join('\n')).not.toContain('Weekly deals')
    expect(mail.label('t-weekly-deals')).toBe('other')

    deliver({ subject: 'Monthly digest', from: 'digest@shop.example', text: 'All the news.', newsletter: true })
    vi.spyOn(source, 'inboxStatus').mockRejectedValueOnce(new Error('The connection dropped.'))
    await mail.refresh()
    await clickTriage()
    expect(triagePrompts().join('\n')).not.toContain('Monthly digest')
  })

  it('checks again for a run that starts while a tick drafts, so mail that came in meanwhile is screened too', async () => {
    const { watcher, deliver, mail, triagePrompts, clickTriage } = await setup()
    await watcher.tick()
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    const compose = mail.composeDraft.bind(mail)
    vi.spyOn(mail, 'composeDraft').mockImplementationOnce(async (threadId) => {
      deliver({ subject: 'Weekly deals', from: 'news@shop.example', text: 'Big savings inside.', newsletter: true })
      await mail.refresh()
      await clickTriage()
      return compose(threadId)
    })
    await watcher.tick()
    expect(triagePrompts().join('\n')).toContain('Dinner Friday')
    expect(triagePrompts().join('\n')).not.toContain('Weekly deals')
    expect(mail.label('t-weekly-deals')).toBe('other')
  })

  it('does not check again for the tick\'s own triage run, so a dropped connection then cannot lose the mail', async () => {
    const { watcher, deliver, source, rows } = await setup()
    await watcher.tick()
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    const status = source.inboxStatus.bind(source)
    vi.spyOn(source, 'inboxStatus').mockImplementationOnce(status).mockRejectedValueOnce(new Error('The connection dropped.'))
    await watcher.tick()
    expect((await rows())[0]).toMatchObject({ status: 'dispatched', label: 'reply' })
  })

  it('keeps the mail waiting when the poll fails, instead of taking it for archived', async () => {
    const { watcher, deliver, source, rows, reports } = await setup()
    await watcher.tick()
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    vi.spyOn(source, 'listInbox').mockRejectedValueOnce(new Error('The connection dropped.'))
    await watcher.tick()
    expect((await rows())[0]).toMatchObject({ status: 'pending' })
    expect(reports).toEqual([])
    await watcher.tick()
    expect((await rows())[0]).toMatchObject({ status: 'dispatched', label: 'reply' })
    expect(reports).toHaveLength(1)
  })
})

describe('a failed sort', () => {
  it('is tried once more after a while, and then reported', async () => {
    const { watcher, deliver, rows, reports, failTriage, advance, triagePrompts } = await setup()
    await watcher.tick()
    failTriage(1)
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    await watcher.tick()
    expect(reports).toEqual([])
    // Not a minute later, when the same limit would still stand.
    advance(MINUTE)
    await watcher.tick()
    expect(triagePrompts()).toHaveLength(1)
    advance(MAIL_WATCH_PROCESSING_STALE_MS)
    await watcher.tick()
    expect((await rows())[0]).toMatchObject({ status: 'dispatched', label: 'reply' })
    expect(reports).toHaveLength(1)
  })

  it('is not reported again when a newer mail in the same thread already was', async () => {
    const { watcher, deliver, rows, reports, failTriage, advance } = await setup()
    await watcher.tick()
    failTriage(1)
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    await watcher.tick()
    advance(5 * MINUTE)
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at eight?' })
    await watcher.tick()
    expect(reports).toHaveLength(1)
    advance(MAIL_WATCH_PROCESSING_STALE_MS + MINUTE)
    await watcher.tick()
    expect(reports).toHaveLength(1)
    expect((await rows()).map((row) => row.status)).toEqual(['filtered', 'dispatched'])
  })

  it('names the newest mail when two in one thread waited', async () => {
    const { watcher, deliver, rows, reports, failTriage, advance } = await setup()
    await watcher.tick()
    failTriage(2)
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    await watcher.tick()
    advance(10 * MINUTE)
    deliver({ subject: 'Dinner Friday', from: 'other@example.org', text: 'Can you please confirm Friday at eight?' })
    await watcher.tick()
    advance(MAIL_WATCH_PROCESSING_STALE_MS - 5 * MINUTE)
    await watcher.tick()
    expect(reports).toHaveLength(1)
    expect(reports[0]!.text).toContain('other@example.org')
    expect(reports[0]!.text).not.toContain('friend@example.org')
    expect((await rows()).map((row) => row.status)).toEqual(['dispatched', 'filtered'])
  })

  it('ends after the second failure', async () => {
    const { watcher, deliver, rows, reports, failTriage, advance, triagePrompts } = await setup()
    await watcher.tick()
    failTriage(2)
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    await watcher.tick()
    for (let round = 0; round < 3; round += 1) {
      advance(MAIL_WATCH_PROCESSING_STALE_MS + MINUTE)
      await watcher.tick()
    }
    expect((await rows())[0]).toMatchObject({ status: 'failed' })
    expect(triagePrompts()).toHaveLength(2)
    expect(reports).toEqual([])
  })
})

describe('the work window', () => {
  const window = DEFAULT_HOUSE_SETTINGS.mailWatch
  it('is shut on Saturday 10:00 and Friday 19:00 in Amsterdam, and open on Monday 08:00', () => {
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 28, 9), window)).toBe(false)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 27, 18), window)).toBe(false)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 27, 17, 59), window)).toBe(true)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 30, 7), window)).toBe(true)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 30, 6, 59), window)).toBe(false)
  })

  it('counts the hours after midnight of an overnight window to the day it opened', () => {
    const friday = { ...window, days: [5], from: '22:00', until: '02:00' }
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 27, 22), friday)).toBe(true)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 28, 0), friday)).toBe(true)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 27, 0), friday)).toBe(false)
    expect(mailWatchWindowOpen(Date.UTC(2026, 10, 30, 0), { ...friday, days: [7] })).toBe(true)
  })

  it('holds weekend mail and reports it as one batch at Monday 08:00', async () => {
    const { watcher, deliver, rows, reports, at } = await setup()
    at(Date.UTC(2026, 10, 28, 9))
    await watcher.tick()
    deliver({ subject: 'Saturday question', from: 'friend@example.org', text: 'Can you please let me know?' })
    deliver({ subject: 'Saturday note', from: 'noreply@bank.example', text: 'Automatic message: your statement is ready.' })
    await watcher.tick()
    expect((await rows()).map((row) => row.status)).toEqual(['held', 'held'])
    expect(reports).toEqual([])
    at(Date.UTC(2026, 10, 30, 7))
    await watcher.tick()
    expect((await rows()).map((row) => row.status)).toEqual(['dispatched', 'dispatched'])
    expect(reports).toHaveLength(1)
    expect(reports[0]!.text).toContain('2 new mails passed')
  })
})

describe('a fixture run', () => {
  it('drafts a reply kept in Mail and reports in the bot\'s DM, without ever touching the send port', async () => {
    const { watcher, deliver, mail, reports, send, rows } = await setup()
    await watcher.tick()
    deliver({ subject: 'Dinner Friday', from: 'friend@example.org', text: 'Can you please confirm Friday at seven?' })
    await watcher.tick()
    expect((await rows())[0]).toMatchObject({ status: 'dispatched', label: 'reply' })
    expect(mail.cache?.draft('t-dinner-friday')?.length).toBeGreaterThan(0)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ botId: marlow.id })
    expect(reports[0]!.text).toContain('Dinner Friday')
    expect(reports[0]!.text).toContain('"replyDraft": "ready"')
    expect(send.touched).toBe(false)
  })
})

describe('update_mail_filter', () => {
  async function filterSetup() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-mail-filter-'))
    dirs.push(dir)
    const store = createSqliteStore({ filename: path.join(dir, 'manor.db'), seed: true, bots: [marlow] })
    stores.push(store)
    let settings = await store.saveHouseSettings({ ...DEFAULT_HOUSE_SETTINGS, mailWatch: { ...DEFAULT_HOUSE_SETTINGS.mailWatch, on: true, reportBotId: marlow.id } })
    const dm = await store.createChat({ kind: 'dm', memberIds: [marlow.id], title: marlow.name })
    const writer = new MailFilterWriter({
      store,
      settings: () => settings,
      saved: (next) => { settings = next },
      bots: () => [marlow],
      emit: () => undefined,
      isActiveTurn: () => true,
    })
    const context = { chatId: dm.id, botId: marlow.id, turnId: 'turn-1', canApprove: true, mayEditMailFilter: true as const }
    return { store, writer, context, dm, current: () => settings }
  }

  it('replaces the stored description and records a change with Undo', async () => {
    const { store, writer, context, dm, current } = await filterSetup()
    expect(await writer.call(context)).toContain(MAIL_WATCH_DESCRIPTION_DEFAULT)
    await writer.call(context, 'Invoices and anything from the school.')
    expect((await store.getHouseSettings()).mailWatch.description).toBe('Invoices and anything from the school.')
    const note = (await store.loadEvents(dm.id)).find((event) => event.type === 'system_note' && event.projectFileWrite !== undefined)
    const write = note?.type === 'system_note' ? note.projectFileWrite : undefined
    expect(write).toMatchObject({ file: MAIL_FILTER_WRITE_FILE, action: 'replace', line: 'Invoices and anything from the school.', old: MAIL_WATCH_DESCRIPTION_DEFAULT, turnId: 'turn-1' })
    expect(write?.writeId).toBeTruthy()
    expect(await writer.undoWrite(write!)).toBeUndefined()
    expect(current().mailWatch.description).toBe(MAIL_WATCH_DESCRIPTION_DEFAULT)
    expect((await store.getHouseSettings()).mailWatch.description).toBe(MAIL_WATCH_DESCRIPTION_DEFAULT)
  })

  it('refuses a call that names any other setting, and every turn but the reporter\'s own', async () => {
    const { writer, context, current } = await filterSetup()
    for (const extra of [{ on: false }, { blocked: ['bank.example'] }, { important: [] }, { days: [6, 7] }, { reportBotId: null }]) {
      expect(MailFilterRequestSchema.safeParse({ action: 'mail_filter', description: 'Anything.', ...extra }).success).toBe(false)
    }
    expect(MailFilterRequestSchema.safeParse({ action: 'mail_filter', description: 'Anything.' }).success).toBe(true)
    const capabilities = new UserInputCapabilities()
    expect(capabilities.take(capabilities.issue(context), 'project').mayEditMailFilter).toBe(true)
    expect(capabilities.take(capabilities.issue({ ...context, mayEditMailFilter: undefined }), 'project').mayEditMailFilter).toBeUndefined()
    const { mayEditMailFilter: _off, ...unattended } = context
    await expect(writer.call(unattended, 'Anything.')).rejects.toThrow('Only a turn the user started')
    await expect(writer.call({ ...context, botId: 'someone-else' }, 'Anything.')).rejects.toThrow('another bot reports')
    expect(current().mailWatch).toMatchObject({ on: true, description: MAIL_WATCH_DESCRIPTION_DEFAULT, blocked: [], reportBotId: marlow.id })
  })

  it('drops a row whose summary cannot be read and still reports the mail beside it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { store, watcher, deliver, rows, reports } = await setup()
    // The first check only sets the cursor.
    await watcher.tick()
    const unreadable = { source: MAIL_WATCH_SOURCE, receivedAt: THURSDAY_1300 }
    await store.recordTriggerEvents([
      { ...unreadable, sourceKey: 'not-json', summary: '{not valid json' },
      { ...unreadable, sourceKey: 'half-a-summary', summary: JSON.stringify({ threadId: 't-partial' }) },
    ])
    deliver({ subject: 'Invoice 42', from: 'billing@client.example', text: 'Please pay by Friday.' })
    await watcher.tick()
    const all = await rows()
    for (const sourceKey of ['not-json', 'half-a-summary']) {
      expect(all.find((row) => row.sourceKey === sourceKey)).toMatchObject({ status: 'filtered', filterReason: 'Invalid summary' })
    }
    expect(all.filter((row) => row.status === 'dispatched')).toHaveLength(1)
    expect(reports).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

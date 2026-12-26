import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { foldForSearch, foldedText, searchExcerpt, searchMatchKind, searchWords, type ServerMessage } from '@manor/contracts'
import { SQLITE_SCHEMA_VERSION } from '../src/stores/sqliteDatabase.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { messageSearchExpressions } from '../src/stores/sqliteTranscript.js'
import { noteTitle, readableNote, SearchModule } from '../src/searchModule.js'
import { openVault } from '../src/vault.js'
import { sage } from './helpers.js'
import { asOlderManor } from './olderDatabase.js'

const opened: string[] = []
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: (...args: Parameters<typeof fs.open>) => { opened.push(String(args[0])); return fs.open(...args) } }
})

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
const tempDir = (prefix: string) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix))
  directories.push(directory)
  return directory
}

const say = (text: string) => ({ type: 'user_message' as const, text, mentions: [] })
const reply = (text: string) => ({ type: 'bot_message' as const, botId: 'sage', turnId: 't1', text })
const options = (chatIds: string[], limit = 40) => ({ chatIds, perChat: 2, limit })

async function storeWithChats(count: number) {
  const store = createMemoryStore({ bots: [sage] })
  const chats = []
  for (let index = 0; index < count; index += 1) chats.push(await store.createChat({ kind: 'project', projectId: (await store.listProjects())[0]!.id, title: `Chat ${index}` }))
  return { store, chats }
}

describe('message search', () => {
  it('finds word prefixes across diacritics in what the user and personas wrote, and says who wrote it', async () => {
    const { store, chats } = await storeWithChats(1)
    const chat = chats[0]!
    const mine = await store.appendEvent(chat.id, say('Shall we meet at the Café Brandstof?'))
    const theirs = await store.appendEvent(chat.id, reply('Planning the offsite for Thursday.'))
    await store.appendEvent(chat.id, { type: 'system_note', kind: 'info', text: 'cafe planning note' })

    const cafe = await store.searchMessages('cafe', options([chat.id]))
    expect(cafe).toEqual([expect.objectContaining({ chatId: chat.id, eventId: mine.id, phrase: true })])
    expect(cafe[0]).not.toHaveProperty('botId')
    expect(cafe[0]?.snippet).toContain('Café Brandstof')

    expect(await store.searchMessages('plan', options([chat.id]))).toEqual([
      expect.objectContaining({ eventId: theirs.id, botId: 'sage', ts: theirs.ts }),
    ])
    // A word that only appears inside another word is not a prefix match.
    expect(await store.searchMessages('ning', options([chat.id]))).toEqual([])
  })

  it('ranks phrase hits first, keeps at most two per chat, and searches only the chats it is given', async () => {
    const { store, chats } = await storeWithChats(3)
    const [long, other, hidden] = chats as [typeof chats[0], typeof chats[0], typeof chats[0]]
    const phrase = await store.appendEvent(long.id, say('the release notes are ready'))
    await store.appendEvent(long.id, say('notes about the release'))
    const newest = await store.appendEvent(long.id, say('release day, notes later'))
    const scattered = await store.appendEvent(other.id, say('notes first, then the release'))
    await store.appendEvent(hidden.id, say('release notes in a side chat'))

    const hits = await store.searchMessages('release notes', options([long.id, other.id]))
    // The phrase hit leads; the long chat's two survivors are its phrase hit and its newest.
    expect(hits.map((hit) => [hit.eventId, hit.chatId, hit.phrase])).toEqual([
      [phrase.id, long.id, true],
      [scattered.id, other.id, false],
      [newest.id, long.id, false],
    ])
    // Each hit's excerpt comes from its own message.
    expect(hits.map((hit) => hit.snippet)).toEqual(['the release notes are ready', 'notes first, then the release', 'release day, notes later'])
    expect(await store.searchMessages('release notes', options([long.id, other.id], 1))).toHaveLength(1)
  })

  it('follows replaced and deleted events, and leaves Manor wake rows out', async () => {
    const { store, chats } = await storeWithChats(1)
    const chat = chats[0]!
    const event = await store.appendEvent(chat.id, reply('draft answer'))
    await store.appendEvent(chat.id, { ...say('Background work ended: draft'), source: 'background_wake' })
    expect(await store.searchMessages('draft', options([chat.id]))).toEqual([expect.objectContaining({ eventId: event.id })])

    if (event.type !== 'bot_message') throw new Error('expected a reply')
    await store.replaceEvent(chat.id, { ...event, text: 'final answer' })
    expect(await store.searchMessages('draft', options([chat.id]))).toEqual([])
    expect(await store.searchMessages('final', options([chat.id]))).toHaveLength(1)

    await store.deleteChat(chat.id)
    expect(await store.searchMessages('final', options([chat.id]))).toEqual([])
  })

  it('reads typed FTS syntax as plain words', async () => {
    const { store, chats } = await storeWithChats(1)
    await store.appendEvent(chats[0]!.id, say('cats OR dogs'))
    expect(messageSearchExpressions('"cats" OR NEAR(dogs')).toEqual({ match: '"cats"* "or"* "near"* "dogs"*', phrase: '"cats or near dogs"*' })
    expect(messageSearchExpressions('  — ')).toBeNull()
    expect(await store.searchMessages('cats OR', options([chats[0]!.id]))).toHaveLength(1)
    expect(await store.searchMessages('"', options([chats[0]!.id]))).toEqual([])
  })

  it('indexes the messages a database already held when it migrates', async () => {
    const filename = path.join(tempDir('manor-search-'), 'manor.db')
    const store = createSqliteStore({ filename, seed: true, bots: [sage] })
    const chat = (await store.listChats())[0]!
    await store.appendEvent(chat.id, say('remember the quarterly budget'))
    // Back to the version before the index, as a live database is today.
    asOlderManor(store.db, 9)
    store.db.exec(`DROP TRIGGER message_search_insert; DROP TRIGGER message_search_update; DROP TRIGGER message_search_delete;
      DROP TABLE message_search;`)
    store.close()
    const reopened = createSqliteStore({ filename })
    try {
      expect(reopened.db.prepare('PRAGMA user_version').get()?.user_version).toBe(SQLITE_SCHEMA_VERSION)
      expect(await reopened.searchMessages('quarterly budget', options([chat.id]))).toEqual([expect.objectContaining({ phrase: true })])
    } finally {
      reopened.close()
    }
  })
})

/** A house of made-up words, common ones often, so queries match many messages, few or none. */
const LEXICON = ['plan', 'planning', 'Café', 'cafes', 'release', 'notes', 'note', 'the', 'garden', 'ΟΔΟΣ', 'straße', 'rarest']
function lexiconText(random: () => number, words: number): string {
  return Array.from({ length: words }, () => LEXICON[Math.floor(LEXICON.length * random() ** 2)]).join(' ')
}
const seeded = () => {
  let state = 7
  return () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648)
}
const QUERIES = ['p', 'plan', 'cafe', 'the plan', 'plan the', 'release notes', 'note release plan', 'οδος', 'rarest', 'rarest garden', 'nowhere', 'n']

describe('the same answers as reading every hit', () => {
  it('gives the message hits, order and excerpts that ranking all matches gives', async () => {
    const random = seeded()
    const store = createSqliteStore({ filename: ':memory:', seed: true, bots: [sage] })
    const projectId = (await store.listProjects())[0]!.id
    const chats = []
    for (let index = 0; index < 30; index += 1) chats.push(await store.createChat({ kind: 'project', projectId, title: `Chat ${index}` }))
    for (let index = 0; index < 1_500; index += 1) {
      const text = lexiconText(random, 1 + Math.floor(random() * 30))
      // Some chats hold most of the messages.
      await store.appendEvent(chats[Math.floor(chats.length * random() ** 3)]!.id, index % 3 === 0 ? say(text) : reply(text))
    }
    const most = chats.slice(2).map((chat) => chat.id)
    // Every match ranked in SQL, as the store did before it stopped at the cut.
    const ranked = store.db.prepare(`
      WITH hits AS (
        SELECT rowid AS seq, chat_id, rowid IN (SELECT rowid FROM message_search WHERE message_search MATCH :phrase) AS phrase
        FROM message_search WHERE message_search MATCH :match AND chat_id IN (SELECT value FROM json_each(:chats))
      ), ranked AS (
        SELECT seq, chat_id, phrase, row_number() OVER (PARTITION BY chat_id ORDER BY phrase DESC, seq DESC) AS nth FROM hits
      )
      SELECT events.event_id, ranked.chat_id, ranked.phrase, events.seq FROM ranked JOIN events ON events.seq = ranked.seq
      WHERE ranked.nth <= :perChat ORDER BY ranked.phrase DESC, ranked.seq DESC LIMIT :limit`)
    const excerpt = store.db.prepare("SELECT snippet(message_search, 1, '', '', '…', 16) AS text FROM message_search WHERE message_search MATCH ? AND rowid = CAST(? AS INTEGER)")
    const inChat = store.db.prepare(`SELECT events.event_id FROM message_search JOIN events ON events.seq = message_search.rowid
      WHERE message_search MATCH ? AND message_search.chat_id = ? ORDER BY events.seq DESC LIMIT 100`)
    let found = 0
    for (const query of QUERIES) for (const [listed, limit] of [[most, 5], [most, 40], [most.slice(0, 3), 40]] as const) {
      const { match, phrase } = messageSearchExpressions(query)!
      const expected = ranked.all({ match, phrase: phrase ?? match, chats: JSON.stringify(listed), perChat: 2, limit }).map((row) => ({
        eventId: row.event_id, chatId: row.chat_id, phrase: row.phrase === 1, snippet: String(excerpt.get(match, Number(row.seq))!.text),
      }))
      const hits = await store.searchMessages(query, options([...listed], limit))
      expect(hits.map(({ eventId, chatId, phrase, snippet }) => ({ eventId, chatId, phrase, snippet })), query).toEqual(expected)
      expect(await store.findInChat(chats[0]!.id, query, 100), query).toEqual(inChat.all(match, chats[0]!.id).map((row) => row.event_id).reverse())
      found += hits.length
    }
    expect(found).toBeGreaterThan(200)
    // A search that stopped early holds nothing open: the next message is found at once.
    const latest = await store.appendEvent(chats[3]!.id, say('plan of today'))
    expect((await store.searchMessages('plan', options(most)))[0]?.eventId).toBe(latest.id)
  })

  it('gives the note hits, order and excerpts that reading every matching note gives', async () => {
    const random = seeded()
    const { store } = await storeWithChats(1)
    const root = tempDir('manor-vault-')
    const files: Array<{ file: string; body: string; modifiedAt: number }> = []
    for (let index = 0; index < 120; index += 1) {
      const file = `${lexiconText(random, 1 + Math.floor(random() * 2))} ${index}.md`
      const body = `---\ntags: [${lexiconText(random, 1)}]\n---\n# ${lexiconText(random, 2)}\n- [ ] ${lexiconText(random, 1 + Math.floor(random() * 60))}`
      writeFileSync(path.join(root, file), body)
      utimesSync(path.join(root, file), 1_700_000_000 + index * 60, 1_700_000_000 + index * 60)
      files.push({ file, body, modifiedAt: (1_700_000_000 + index * 60) * 1000 })
    }
    const opened = await openVault(root)
    if (!opened.ok) throw new Error(opened.message)
    const module = new SearchModule({ store, vault: opened.vault })
    for (const query of QUERIES) {
      const words = searchWords(query)
      const expected = files.flatMap(({ file, body: text, modifiedAt }) => {
        const title = searchMatchKind(noteTitle(file), words)
        const body = searchMatchKind(text, words)
        if (title === null && body === null) return []
        const snippet = body === null ? undefined : searchExcerpt(readableNote(text), words)
        const phrase = body !== null && body !== 'words'
        return [{ rank: title === 'exact' ? 0 : title === 'prefix' ? 1 : title !== null ? 2 : phrase ? 3 : 4,
          hit: { path: file, title: noteTitle(file), ...(snippet === undefined ? {} : { snippet }), phrase, modifiedAt } }]
      }).sort((a, b) => a.rank - b.rank || b.hit.modifiedAt - a.hit.modifiedAt).slice(0, 20).map(({ hit }) => hit)
      let notes: unknown
      await module.handle({ type: 'search', requestId: 'r', query }, (message) => { if (message.type === 'search_results') notes = message.notes })
      expect(notes, query).toEqual(expected)
    }
  })

  it('folds a whole text as it folds each letter', () => {
    const letters: string[] = []
    for (let code = 1; code < 0x11000; code += 1) if (code < 0xd800 || code > 0xdfff) letters.push(String.fromCodePoint(code))
    for (const separator of ['', ' ', 'a']) {
      const text = letters.join(separator)
      expect(foldedText(text) === foldForSearch(text).folded).toBe(true)
    }
    expect(foldedText('ΟΔΟΣ Café İstanbul')).toBe('οδοσ cafe istanbul')
  })

  it.each([
    ['Release notes!', 'release notes', 'exact'], ['  release — NOTES', 'release notes', 'exact'], ['Release notes 2', 'release notes', 'prefix'],
    ['release notesbook', 'release notes', 'prefix'], ['the release notes', 'release notes', 'phrase'], ['notes, release', 'release notes', 'words'], ['prerelease notes', 'release notes', null],
  ])('reads %j for %j as %s', (text, query, kind) => {
    expect(searchMatchKind(text, searchWords(query))).toBe(kind)
  })
})

describe('find in thread', () => {
  it('returns one chat\'s matching message ids oldest first, any case, without tool rows or wording for the model', async () => {
    const { store, chats } = await storeWithChats(2)
    const [chat, other] = chats as [typeof chats[0], typeof chats[0]]
    const first = await store.appendEvent(chat.id, say('The Budget for March'))
    await store.appendEvent(chat.id, { type: 'tool_use', botId: 'sage', turnId: 't1', toolCallId: 'c1', tool: 'Bash', command: 'echo budget' })
    await store.appendEvent(chat.id, { type: 'user_message', text: '', instruction: '[Manor] budget instruction', mentions: [] })
    const second = await store.appendEvent(chat.id, reply('BUDGETS look fine'))
    await store.appendEvent(chat.id, say('nothing here'))
    const third = await store.appendEvent(chat.id, say('final budget sent'))
    await store.appendEvent(other.id, say('budget in another chat'))

    expect(await store.findInChat(chat.id, 'budget', 1000)).toEqual([first.id, second.id, third.id])
    expect(await store.findInChat(chat.id, 'BUDGET MARCH', 1000)).toEqual([first.id])
    // Over the cap, the newest matches stay, still oldest first.
    expect(await store.findInChat(chat.id, 'budget', 2)).toEqual([second.id, third.id])
    expect(await store.findInChat(chat.id, '"', 1000)).toEqual([])
  })

  it('answers the asker with the chat and the query it asked for', async () => {
    const { store, chats } = await storeWithChats(1)
    const hit = await store.appendEvent(chats[0]!.id, say('the garden plan'))
    const replies: ServerMessage[] = []
    await new SearchModule({ store }).find({ type: 'find_in_chat', requestId: 'r1', chatId: chats[0]!.id, query: 'garden' }, (message) => replies.push(message))
    expect(replies).toEqual([{ type: 'chat_find_results', requestId: 'r1', chatId: chats[0]!.id, query: 'garden', eventIds: [hit.id] }])
  })
})

describe('search module', () => {
  it('answers with message hits from listed chats and note hits, titles before bodies', async () => {
    const { store, chats } = await storeWithChats(1)
    await store.appendEvent(chats[0]!.id, say('the garden plan is due'))
    const root = tempDir('manor-vault-')
    mkdirSync(path.join(root, 'projects'))
    writeFileSync(path.join(root, 'projects', 'Garden plan.md'), '# Garden\nBeds and seeds.')
    writeFileSync(path.join(root, 'Weekly review.md'), '---\ntags: [week]\n---\n# Week\n- [x] Spent the morning on the **garden plan** with Anna.')
    writeFileSync(path.join(root, 'Recipes.md'), 'Nothing about it here.')
    // The body hit is newer, and still ranks under the title hit.
    utimesSync(path.join(root, 'projects', 'Garden plan.md'), new Date(2026, 0, 1), new Date(2026, 0, 1))
    const opened = await openVault(root)
    if (!opened.ok) throw new Error(opened.message)

    const replies: ServerMessage[] = []
    await new SearchModule({ store, vault: opened.vault }).handle({ type: 'search', requestId: 'r1', query: 'garden plan' }, (message) => replies.push(message))

    expect(replies).toEqual([{
      type: 'search_results',
      requestId: 'r1',
      query: 'garden plan',
      messages: [expect.objectContaining({ chatId: chats[0]!.id, phrase: true })],
      notes: [
        expect.objectContaining({ path: 'projects/Garden plan.md', title: 'Garden plan' }),
        expect.objectContaining({ path: 'Weekly review.md', title: 'Weekly review', phrase: true, snippet: 'Week Spent the morning on the garden plan with Anna.' }),
      ],
    }])
  })

  it('opens each note once for its text, and none again while the notes stay as they were', async () => {
    const { store } = await storeWithChats(1)
    const root = tempDir('manor-vault-')
    for (const name of ['a', 'b', 'c']) writeFileSync(path.join(root, `${name}.md`), 'Garden.')
    const vault = await openVault(root)
    if (!vault.ok) throw new Error(vault.message)
    let now = 0
    const module = new SearchModule({ store, vault: vault.vault, now: () => now })
    const search = async () => {
      opened.length = 0
      const replies: ServerMessage[] = []
      await module.handle({ type: 'search', requestId: 'r1', query: 'garden' }, (message) => replies.push(message))
      expect(replies).toEqual([expect.objectContaining({ notes: [expect.anything(), expect.anything(), expect.anything()] })])
      return opened.map((file) => path.basename(file)).sort()
    }
    expect(await search()).toEqual(['a.md', 'b.md', 'c.md'])
    // Past the time a listing is reused.
    now = 60_000
    expect(await search()).toEqual([])
  })

  it('keeps an older exact title above twenty newer titles that only start with it', async () => {
    const { store } = await storeWithChats(1)
    const root = tempDir('manor-vault-')
    writeFileSync(path.join(root, 'Budget.md'), 'Old.')
    utimesSync(path.join(root, 'Budget.md'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    for (let index = 0; index < 21; index += 1) writeFileSync(path.join(root, `Budget review ${index}.md`), 'New.')
    const opened = await openVault(root)
    if (!opened.ok) throw new Error(opened.message)

    const replies: ServerMessage[] = []
    await new SearchModule({ store, vault: opened.vault }).handle({ type: 'search', requestId: 'r1', query: 'budget' }, (message) => replies.push(message))

    const reply = replies[0]
    if (reply?.type !== 'search_results') throw new Error('no results')
    expect(reply.notes).toHaveLength(20)
    expect(reply.notes[0]).toEqual(expect.objectContaining({ path: 'Budget.md' }))
  })
})

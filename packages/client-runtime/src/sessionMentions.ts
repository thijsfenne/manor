import { formatSessionRef, MAX_MESSAGE_SESSIONS, MAX_SESSION_REF, sessionRefSpans, type RefSpan, type SessionMention } from '@manor/contracts'
import type { MentionQuery } from './mentions'
import type { Chat } from '@manor/contracts'
import { projectSessionOverview, withSessionTitle } from './workspaceSelectors'

/** One Session a project thread's `@` picker offers. */
export interface SessionMentionRow extends SessionMention {
  settled: boolean
}

/**
 * The Sessions a project thread's `@` can name: the ones it started, open first, then
 * settled, newest first in each; archived Sessions and unaccepted proposals stay out.
 * The server accepts exactly these (`placedSessions`).
 */
export function projectSessionMentions(
  state: Parameters<typeof projectSessionOverview>[0],
  threadChatId: string,
): SessionMentionRow[] {
  const overview = projectSessionOverview(state, threadChatId)
  const row = (settled: boolean) => (entry: { chat: Chat | null }): SessionMentionRow[] =>
    entry.chat === null ? [] : [{ chatId: entry.chat.id, title: withSessionTitle(entry.chat).title, settled }]
  const open = [...overview.waiting, ...overview.working, ...overview.background].sort((a, b) => b.at - a.at)
  return [...open.flatMap(row(false)), ...overview.settled.flatMap(row(true))]
}

/** How far a Session title search may reach from its `@`, spaces included. */
const SESSION_QUERY_MAX = 80
const WORD_BEFORE = /[\p{L}\p{N}_-]/u

/**
 * The `@` query the caret sits in, where a Session title may hold spaces: everything after
 * the nearest `@` at a word boundary on the same line. Callers offer Session rows only while
 * a title still matches, so prose after an `@mention` closes the menu by itself.
 */
export function activeSessionMention(text: string, caret: number): MentionQuery | null {
  const upto = text.slice(0, caret)
  const start = upto.lastIndexOf('@')
  if (start === -1) return null
  if (start > 0 && WORD_BEFORE.test(upto[start - 1] ?? '')) return null
  const query = upto.slice(start + 1)
  if (query.length > SESSION_QUERY_MAX || /[\n@]/.test(query) || /^\s/.test(query)) return null
  return { start, query }
}

/** Titles holding every typed word, those that start with the query first, in list order. */
export function matchSessions<Row extends SessionMention>(rows: readonly Row[], query: string): Row[] {
  const needle = query.toLowerCase().trim()
  if (needle === '') return [...rows]
  const words = needle.split(/\s+/)
  const matches = rows.filter((row) => words.every((word) => row.title.toLowerCase().includes(word)))
  return [
    ...matches.filter((row) => row.title.toLowerCase().startsWith(needle)),
    ...matches.filter((row) => !row.title.toLowerCase().startsWith(needle)),
  ]
}

/**
 * The desktop draft with the partial `@query` replaced by the Session's reference, like a
 * quote: the Session joins the end of the draft's list, or keeps its number when the
 * draft already names it. Null when the message has no room for another Session.
 */
export function insertSessionRef(
  text: string,
  sessions: readonly SessionMention[],
  session: SessionMention,
  caret: number,
  start: number,
): { text: string; sessions: SessionMention[]; caret: number } | null {
  const known = sessions.findIndex((entry) => entry.chatId === session.chatId)
  const live = new Set(sessionRefSpans(text, sessions.length).map((span) => sessions[span.number - 1]!.chatId))
  if (known === -1 && (live.size >= MAX_MESSAGE_SESSIONS || sessions.length >= MAX_SESSION_REF)) return null
  const list = known === -1 ? [...sessions, { chatId: session.chatId, title: session.title }] : [...sessions]
  const inserted = `${formatSessionRef(known === -1 ? list.length : known + 1)} `
  return { text: text.slice(0, start) + inserted + text.slice(caret), sessions: list, caret: start + inserted.length }
}

/**
 * Where the phone's draft names a staged Session: `@<title>` as typed by the picker. The
 * phone keeps native text input, so the title itself is the token; editing inside it makes
 * it prose. Longer titles win where one title starts another.
 */
export function sessionDraftSpans(text: string, staged: readonly SessionMention[]): RefSpan[] {
  const order = staged.map((session, index) => ({ token: `@${session.title}`, number: index + 1 }))
    .sort((a, b) => b.token.length - a.token.length)
  const spans: RefSpan[] = []
  for (const { token, number } of order) {
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
      const end = at + token.length
      const boundary = (at === 0 || !WORD_BEFORE.test(text[at - 1] ?? '')) && !WORD_BEFORE.test(text[end] ?? '')
      if (boundary && !spans.some((span) => at < span.end && end > span.start)) spans.push({ start: at, end, number })
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}

/** The phone draft with the partial `@query` replaced by `@<title> `, and the Session staged once. */
export function applySessionTitle(
  text: string,
  staged: readonly SessionMention[],
  session: SessionMention,
  caret: number,
  start: number,
): { text: string; staged: SessionMention[]; caret: number } {
  const inserted = `@${session.title} `
  const list = staged.some((entry) => entry.chatId === session.chatId) ? [...staged] : [...staged, { chatId: session.chatId, title: session.title }]
  return { text: text.slice(0, start) + inserted + text.slice(caret), staged: list, caret: start + inserted.length }
}

/** The phone draft as it goes out: each intact `@<title>` becomes `[Session #n]`, numbered in reading order. */
export function sessionDraftToWire(text: string, staged: readonly SessionMention[]): { text: string; sessions: SessionMention[] } {
  const numbers = new Map<string, number>()
  const sessions: SessionMention[] = []
  let out = ''
  let at = 0
  for (const span of sessionDraftSpans(text, staged)) {
    const session = staged[span.number - 1]!
    let number = numbers.get(session.chatId)
    if (number === undefined) {
      if (sessions.length >= MAX_MESSAGE_SESSIONS) continue
      sessions.push({ chatId: session.chatId, title: session.title })
      number = sessions.length
      numbers.set(session.chatId, number)
    }
    out += text.slice(at, span.start) + formatSessionRef(number)
    at = span.end
  }
  return { text: out + text.slice(at), sessions }
}

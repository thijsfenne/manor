import { z } from 'zod/v4'
import type { RefSpan } from './imageRefs.js'

/**
 * One Session a project thread message names, `[Session #2]`: the second entry of the
 * message's `sessions`. Built like `[Quote #n]`: the composer and the sent bubble draw it
 * as a pill with the title, while the id travels in the list, so the thread's agent gets
 * an unambiguous reference however many Sessions share a title. The server takes the
 * title from the Session itself and accepts only Sessions of the thread's own project.
 */
export const SessionMentionSchema = z.object({
  chatId: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
})
export type SessionMention = z.infer<typeof SessionMentionSchema>

/** More than one message names by hand, and a bound on what it can carry. */
export const MAX_MESSAGE_SESSIONS = 10
export const SessionMentionsSchema = z.array(SessionMentionSchema).max(MAX_MESSAGE_SESSIONS)

export const formatSessionRef = (number: number): string => `[Session #${number}]`

const SESSION_REF = /\[Session #([1-9]\d?)\]/g

/** The highest number a reference can carry, so a draft's list stops growing there. */
export const MAX_SESSION_REF = 99

/**
 * The references in `text` that name one of `count` Sessions. A number past the last
 * names nothing and stays prose, so a message that merely holds these words is unchanged.
 */
export function sessionRefSpans(text: string, count: number): RefSpan[] {
  if (count <= 0 || !text.includes('[Session #')) return []
  const spans: RefSpan[] = []
  for (const match of text.matchAll(new RegExp(SESSION_REF.source, 'g'))) {
    const number = Number(match[1])
    if (number > count) continue
    spans.push({ start: match.index, end: match.index + match[0].length, number })
  }
  return spans
}

/**
 * The draft as it goes out: only the Sessions whose pill is still in the text, numbered
 * in reading order, one entry per Session however often it is named. A draft keeps a
 * removed pill's Session so undo can bring it back; that never reaches the message.
 */
export function compactSessionRefs(text: string, sessions: readonly SessionMention[]): { text: string; sessions: SessionMention[] } {
  const numbers = new Map<string, number>()
  const kept: SessionMention[] = []
  let out = ''
  let at = 0
  for (const span of sessionRefSpans(text, sessions.length)) {
    const session = sessions[span.number - 1]!
    let number = numbers.get(session.chatId)
    if (number === undefined) {
      kept.push(session)
      number = kept.length
      numbers.set(session.chatId, number)
    }
    out += text.slice(at, span.start) + formatSessionRef(number)
    at = span.end
  }
  return { text: out + text.slice(at), sessions: kept }
}

/** A message read as one line, for a surface that draws no pills: `@Title` for each reference. */
export function withSessionTitles(text: string, sessions: readonly SessionMention[] = []): string {
  const spans = sessionRefSpans(text, sessions.length)
  if (spans.length === 0) return text
  let out = ''
  let at = 0
  for (const span of spans) {
    out += `${text.slice(at, span.start)}@${sessions[span.number - 1]!.title}`
    at = span.end
  }
  return out + text.slice(at)
}

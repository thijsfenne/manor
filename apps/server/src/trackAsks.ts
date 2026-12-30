import type { ThreadEvent, Track } from '@manor/contracts'
import type { Store } from './store.js'

/**
 * The user's word in a running Track (2026-12-30). What they write there approves the work
 * it asks for, without a new goal card. This module finds the messages one turn carries,
 * checks a quote against them, and keeps what was taken up for the later Sessions.
 */

type UserMessage = Extract<ThreadEvent, { type: 'user_message' }>

const ASKS_MAX = 40
const ASK_CHARS = 4_000

/** Typed by the user in this chat: not a wake, a message sent on, a reaction or Manor's own instruction. */
const typed = (event: ThreadEvent): event is UserMessage =>
  event.type === 'user_message' && event.source === undefined && event.forwardedFrom === undefined && event.reactionTo === undefined &&
  (event.text.trim() !== '' || (event.images?.length ?? 0) > 0 || (event.files?.length ?? 0) > 0)

/**
 * The user's own messages this turn works on, oldest first: the one that started it, when
 * one did, and what they added while it ran. Empty in a turn Manor started and they left alone.
 */
export async function turnMessages(store: Store, turn: { chatId: string; turnId: string }, userStarted: boolean): Promise<UserMessage[]> {
  const own = (await store.loadEvents(turn.chatId)).filter(typed)
    // One still queued belongs to a later turn, one that may not have arrived to none.
    .filter((event) => event.dispatchState !== 'pending' && event.dispatchState !== 'uncertain')
  const started = userStarted ? own.filter((event) => event.steersTurnId === undefined).at(-1) : undefined
  return [...(started === undefined ? [] : [started]), ...own.filter((event) => event.steersTurnId === turn.turnId)]
}

const words = (text: string): string => ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `

/** The message `quote` was really copied from. */
export function quotedMessage(messages: readonly UserMessage[], quote: string | undefined): UserMessage | undefined {
  const wanted = words(quote ?? '')
  return wanted.trim() === '' ? undefined : messages.filter((message) => words(message.text).includes(wanted)).at(-1)
}

/** Keeps what the user asked for with the Track, each message once. */
export async function keepAsks(store: Store, trackId: string, messages: readonly UserMessage[]): Promise<void> {
  const fresh = messages.filter((message) => message.text.trim() !== '')
  await store.updateTrack(trackId, (track) => {
    const asks = track.asks ?? []
    const added = fresh.filter((message) => !asks.some((ask) => ask.eventId === message.id))
      .map(({ id, ts, text }) => ({ eventId: id, at: ts, text: text.trim().length > ASK_CHARS ? `${text.trim().slice(0, ASK_CHARS - 1)}…` : text.trim() }))
    return added.length === 0 ? undefined : { ...track, asks: [...asks, ...added].slice(-ASKS_MAX) }
  })
}

/** Their words as every later Session, the Track and the final check read them; empty before the first. */
export function askedText(track: Track): string {
  const { asks = [], approved } = track
  if (asks.length === 0) return ''
  return [
    'What the user asked for in this Track since the goal was approved, oldest first. It counts beside the goal, and a later word replaces an earlier one:',
    ...asks.map(({ text, at }) => `- ${at < (approved?.acceptedAt ?? 0) ? '(before this version of the goal) ' : ''}${JSON.stringify(text)}`),
  ].join('\n')
}

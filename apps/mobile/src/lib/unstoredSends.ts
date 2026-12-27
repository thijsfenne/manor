import { chatCommandOf, type ServerMessage } from '@manor/contracts'

import { EMPTY_DRAFT, readDraft, writeDraft, type ComposerDraft } from '@/lib/drafts'

interface UnstoredSend {
  chatId: string
  /** The words as they went out, which the stored message repeats. */
  text: string
  /** What the composer held, to put back when the message never arrived. */
  draft: ComposerDraft
  /** The chat's newest event at the send: only what comes after it can be this message. */
  after: string | undefined
}

interface Held extends UnstoredSend {
  /** It went out on a socket that is gone, so only the chat's next snapshot can tell. */
  doubtful: boolean
}

interface PutBack {
  chatId: string
  text: string
  after: string | undefined
  /** What the composer held before, and with the lost message in front of it. */
  before: ComposerDraft
  draft: ComposerDraft
}

interface Stored {
  id: string
  text?: string
}

/** The lost words come first, since they were written first. */
function joined(lost: ComposerDraft, current: ComposerDraft): ComposerDraft {
  if (current === EMPTY_DRAFT) return lost
  return {
    ...lost,
    ...current,
    text: [lost.text, current.text].filter((text) => text !== '').join('\n\n'),
    images: [...lost.images, ...current.images],
    files: [...lost.files, ...current.files],
  }
}

/** The words the Mac stores for a send: a goal's own, and none for the other commands. */
function storedText(send: UnstoredSend): string | undefined {
  const command = chatCommandOf({ ...send.draft, text: send.text })
  if (command === undefined) return send.text
  return command.name === 'goal_set' ? command.objective : undefined
}

/**
 * Messages the socket took and the Mac has not stored yet. A socket whose network is gone
 * still takes a message, and the snapshot after the reconnect then removes its bubble. A
 * message that snapshot does not hold goes back into its chat's composer, as a refused
 * send stays there. Never sent again by itself: the Mac could still have it, twice.
 */
export function createUnstoredSends() {
  let held: Held[] = []
  /** Kept so a message stored late after all leaves the composer again. */
  let returned: PutBack[] = []

  const takeBack = (late: PutBack) => {
    returned = returned.filter((entry) => entry !== late)
    // Changed since, the words are the user's again.
    if (readDraft(late.chatId) === late.draft) writeDraft(late.chatId, late.before)
  }

  const settle = (chatId: string, stored: readonly Stored[], partial: boolean) => {
    const taken = new Set<string>()
    const find = (send: { text: string; after: string | undefined }): 'stored' | 'missing' | 'unknown' => {
      const start = stored.findIndex((event) => event.id === send.after)
      const found = stored.slice(start + 1).find((event) => event.text === send.text && !taken.has(event.id))
      if (found !== undefined) taken.add(found.id)
      // The stretch may start after the message, and then says nothing about it.
      return found !== undefined ? 'stored' : partial && start === -1 ? 'unknown' : 'missing'
    }
    for (const entry of [...returned].reverse()) {
      if (entry.chatId === chatId && find(entry) === 'stored') takeBack(entry)
    }
    const lost: Held[] = []
    held = held.filter((send) => {
      if (send.chatId !== chatId) return true
      const place = find(send)
      if (place === 'missing' && send.doubtful) lost.push(send)
      return place === 'missing' && !send.doubtful
    })
    for (const send of lost.reverse()) {
      const before = readDraft(chatId)
      const draft = joined(send.draft, before)
      returned = [...returned, { chatId, text: send.text, after: send.after, before, draft }]
      writeDraft(chatId, draft)
    }
  }

  return {
    sent(send: UnstoredSend) {
      const text = storedText(send)
      if (text === undefined) return
      // The same words again replace a send the Mac refused, which nothing else settles, and
      // one that was put back. Pictures without words are each their own.
      const other = (entry: { chatId: string; text: string }) => text === '' || entry.chatId !== send.chatId || entry.text !== text
      returned = returned.filter(other)
      held = [...held.filter(other), { ...send, text, doubtful: false }]
    },
    reconnected() {
      held = held.map((send) => ({ ...send, doubtful: true }))
    },
    heard(message: ServerMessage) {
      if (message.type === 'snapshot') {
        // With `after` the events follow what this phone held, so none is missing between.
        settle(message.chatId, message.events.map((event) => event.type === 'user_message' ? { id: event.id, text: event.text } : { id: event.id }), message.older === true && message.after === undefined)
        return
      }
      if (message.type !== 'event' || message.event.type !== 'user_message') return
      const { chatId, event: { text } } = message
      const waiting = held.find((send) => send.chatId === chatId && send.text === text)
      if (waiting !== undefined) {
        held = held.filter((send) => send !== waiting)
        return
      }
      const late = returned.findLast((entry) => entry.chatId === chatId && entry.text === text)
      if (late !== undefined) takeBack(late)
    },
    clear() {
      held = []
      returned = []
    },
  }
}

export const unstoredSends = createUnstoredSends()

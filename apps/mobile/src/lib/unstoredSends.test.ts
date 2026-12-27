import type { ServerMessage } from '@manor/contracts'
import { beforeEach, describe, expect, it } from 'vitest'

import { EMPTY_DRAFT, readDraft, writeDraft, type ComposerDraft } from './drafts'
import { createUnstoredSends } from './unstoredSends'

const CHAT = 'chat'
const draftOf = (text: string): ComposerDraft => ({ text, images: [{ mime: 'image/png', data: 'AA' } as never], files: [] })
const user = (id: string, text: string) => ({ id, type: 'user_message', text })
const snapshot = (...events: object[]) => ({ type: 'snapshot', chatId: CHAT, events }) as unknown as ServerMessage
const arrives = (id: string, text: string) => ({ type: 'event', chatId: CHAT, event: user(id, text) }) as unknown as ServerMessage

describe('unstoredSends', () => {
  beforeEach(() => writeDraft(CHAT, EMPTY_DRAFT))
  const send = (text: string, after?: string) => {
    const sends = createUnstoredSends()
    const draft = draftOf(text)
    sends.sent({ chatId: CHAT, text, draft, after })
    return { sends, draft }
  }

  it('puts a message back in the composer when the reconnected chat does not hold it', () => {
    const { sends, draft } = send('hello', 'e1')
    sends.reconnected()
    sends.heard(snapshot({ id: 'e1', type: 'bot_message' }))
    expect(readDraft(CHAT)).toBe(draft)
  })

  it('leaves the composer alone when the message was stored', () => {
    const { sends } = send('hello', 'e1')
    sends.reconnected()
    sends.heard(snapshot({ id: 'e1', type: 'bot_message' }, user('e2', 'hello')))
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
    const heard = send('hello')
    heard.sends.heard(arrives('e2', 'hello'))
    heard.sends.reconnected()
    heard.sends.heard(snapshot())
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
  })

  it('does not take the same words from before the send for the message', () => {
    const { sends, draft } = send('ok', 'e2')
    sends.reconnected()
    sends.heard(snapshot(user('e1', 'ok'), { id: 'e2', type: 'bot_message' }))
    expect(readDraft(CHAT)).toBe(draft)
  })

  it('waits for a snapshot of a new socket, and of its own chat', () => {
    const { sends } = send('hello')
    sends.heard(snapshot())
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
    sends.reconnected()
    sends.heard({ ...snapshot(), chatId: 'other' } as ServerMessage)
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
  })

  it('keeps what was typed since, after the lost messages in the order they were sent', () => {
    const sends = createUnstoredSends()
    sends.sent({ chatId: CHAT, text: 'one', draft: draftOf('one'), after: undefined })
    sends.sent({ chatId: CHAT, text: 'two', draft: draftOf('two'), after: undefined })
    writeDraft(CHAT, { text: 'three', images: [], files: [] })
    sends.reconnected()
    sends.heard(snapshot())
    expect(readDraft(CHAT).text).toBe('one\n\ntwo\n\nthree')
    expect(readDraft(CHAT).images).toHaveLength(2)
  })

  it('takes the words away again when the Mac stored the message late, unless they were edited', () => {
    const { sends } = send('hello')
    sends.reconnected()
    sends.heard(snapshot())
    sends.heard(arrives('e2', 'hello'))
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)

    const edited = send('hello')
    edited.sends.reconnected()
    edited.sends.heard(snapshot())
    writeDraft(CHAT, { ...readDraft(CHAT), text: 'hello there' })
    edited.sends.heard(arrives('e2', 'hello'))
    expect(readDraft(CHAT).text).toBe('hello there')
  })

  it('leaves what was typed, and another lost message, when one turns out stored after all', () => {
    const sends = createUnstoredSends()
    sends.sent({ chatId: CHAT, text: 'one', draft: draftOf('one'), after: undefined })
    sends.sent({ chatId: CHAT, text: 'two', draft: draftOf('two'), after: undefined })
    writeDraft(CHAT, { text: 'three', images: [], files: [] })
    sends.reconnected()
    sends.heard(snapshot())
    sends.heard(arrives('e1', 'one'))
    expect(readDraft(CHAT).text).toBe('two\n\nthree')
    // The next one comes in the snapshot of yet another socket.
    sends.reconnected()
    sends.heard(snapshot(user('e1', 'one'), user('e2', 'two')))
    expect(readDraft(CHAT).text).toBe('three')
  })

  it('takes a stretch that starts after the message for no answer about it', () => {
    const { sends } = send('hello', 'e1')
    sends.reconnected()
    sends.heard({ ...snapshot({ id: 'e9', type: 'bot_message' }), older: true } as ServerMessage)
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
  })

  it('does not bring back a refused message that was sent again', () => {
    const { sends } = send('hello')
    sends.sent({ chatId: CHAT, text: 'hello', draft: draftOf('hello'), after: undefined })
    sends.heard(arrives('e2', 'hello'))
    sends.reconnected()
    sends.heard(snapshot(user('e2', 'hello')))
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
  })

  it('brings back a lost goal, and no other command', () => {
    const sends = createUnstoredSends()
    const command = (text: string) => {
      const draft: ComposerDraft = { text, images: [], files: [] }
      sends.sent({ chatId: CHAT, text, draft, after: undefined })
      sends.reconnected()
    }
    command('/goal Ship it')
    sends.heard(snapshot(user('e1', 'Ship it')))
    command('/compact')
    sends.heard(snapshot())
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
    command('/goal Ship it')
    sends.heard(snapshot())
    expect(readDraft(CHAT).text).toBe('/goal Ship it')
  })

  it('brings a message back when a partly loaded chat gets only what it missed', () => {
    const { sends, draft } = send('hello', 'e1')
    sends.reconnected()
    sends.heard({ ...snapshot(), after: 'e1', older: true } as ServerMessage)
    expect(readDraft(CHAT)).toBe(draft)
  })

  it('forgets a message put back once it is sent again', () => {
    const { sends, draft } = send('one')
    sends.reconnected()
    sends.heard(snapshot())
    sends.sent({ chatId: CHAT, text: 'one', draft, after: undefined })
    writeDraft(CHAT, EMPTY_DRAFT)
    sends.reconnected()
    sends.heard(snapshot(user('e1', 'one')))
    expect(readDraft(CHAT)).toBe(EMPTY_DRAFT)
  })

  it('brings back every picture sent without words', () => {
    const { sends } = send('')
    sends.sent({ chatId: CHAT, text: '', draft: draftOf(''), after: undefined })
    sends.reconnected()
    sends.heard(snapshot())
    expect(readDraft(CHAT).images).toHaveLength(2)
  })
})

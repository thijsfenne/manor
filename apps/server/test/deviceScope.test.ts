import { describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@manor/contracts'
import { InteractionBroker } from '../src/interactionBroker.js'
import { MAC_ONLY_REFUSAL, SCOPE_REFUSAL, guestMessage, macOnlyRefusal, OWNER_ONLY_REFUSAL, ownerOnlyRefusal, scopeOutbound, scopeRefusal, senderFromInstruction, type ScopedSocket } from '../src/deviceScope.js'

const scoped = (): ScopedSocket => ({ botId: 'bot-1', chatId: 'dm-1', personName: 'Guest', turns: new Set() })

describe('a paired phone', () => {
  it('cannot answer a card whose approval acts on the Mac, and still answers any other', async () => {
    const requests: string[] = []
    const interactions = new InteractionBroker({
      request: async (_context, requestId) => { requests.push(requestId); return true },
      response: async () => true,
    })
    const context = { chatId: 'dm-1', botId: 'bot-1', turnId: 'turn-1' }
    const options = [{ label: 'Fill' }, { label: "Don't fill" }]
    void interactions.request(context, [{ id: 'allow_effect', question: 'Fill the saved login?', options, desktopOnly: true }]).catch(() => undefined)
    void interactions.request({ ...context, turnId: 'turn-2' }, [{ id: 'direction', question: 'Which?', options }]).catch(() => undefined)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    const answer = (requestId: string) => ({ type: 'answer_user_input' as const, chatId: 'dm-1', requestId, answers: { allow_effect: 'Fill' } })
    expect(macOnlyRefusal(interactions, answer(requests[0]!))).toBe(MAC_ONLY_REFUSAL)
    expect(macOnlyRefusal(interactions, answer(requests[1]!))).toBeUndefined()
    expect(macOnlyRefusal(interactions, { type: 'stop', turnId: 'turn-1' })).toBeUndefined()
  })
})

describe('a limited device', () => {
  it('may stop only a turn it saw running in its DM', () => {
    const scope = scoped()
    expect(scopeRefusal(scope, { type: 'stop', turnId: 'turn-1' })).toBe(SCOPE_REFUSAL)
    scopeOutbound(scope, { type: 'turn_state', chatId: 'dm-2', turnId: 'turn-2', botId: 'bot-2', state: 'running' }, false)
    expect(scopeRefusal(scope, { type: 'stop', turnId: 'turn-2' })).toBe(SCOPE_REFUSAL)
    scopeOutbound(scope, { type: 'turn_state', chatId: 'dm-1', turnId: 'turn-1', botId: 'bot-1', state: 'running' }, false)
    expect(scopeRefusal(scope, { type: 'stop', turnId: 'turn-1' })).toBeUndefined()
    scopeOutbound(scope, { type: 'turn_state', chatId: 'dm-1', turnId: 'turn-1', botId: 'bot-1', state: 'done' }, false)
    expect(scopeRefusal(scope, { type: 'stop', turnId: 'turn-1' })).toBe(SCOPE_REFUSAL)
  })

  it('may ask page titles for its links, and hears the answer only as its own', () => {
    const scope = scoped()
    expect(scopeRefusal(scope, { type: 'get_link_titles', urls: ['https://uwv.nl/'] })).toBeUndefined()
    const titles: ServerMessage = { type: 'link_titles', titles: [{ url: 'https://uwv.nl/', title: 'UWV' }] }
    expect(scopeOutbound(scope, titles, true)).toEqual(titles)
    expect(scopeOutbound(scope, titles, false)).toBeUndefined()
  })

  it('sees only its DM in a listing, and a notice only as an answer to itself', () => {
    const scope = scoped()
    const listing = scopeOutbound(scope, {
      type: 'directory',
      projects: [{ id: 'p', name: 'Private project' }] as never,
      chats: [{ id: 'dm-1' }, { id: 'dm-2' }] as never,
      workHandoffs: [{ id: 'w' }] as never,
      awaitingInput: { 'dm-1': ['ask-1'], 'dm-2': ['ask-2'] },
      runningTurns: { 'dm-2': ['turn-2'] },
      backgroundChatIds: ['dm-1', 'dm-2'],
    }, false)
    expect(listing).toEqual({
      type: 'directory', projects: [], chats: [{ id: 'dm-1' }], workHandoffs: [],
      awaitingInput: { 'dm-1': ['ask-1'] }, backgroundChatIds: ['dm-1'],
    })
    const notice: ServerMessage = { type: 'notice', kind: 'error', text: 'Mail could not sync' }
    expect(scopeOutbound(scope, notice, false)).toBeUndefined()
    expect(scopeOutbound(scope, notice, true)).toEqual(notice)
    expect(scopeOutbound(scope, { type: 'profile', profile: { name: 'Owner' } } as never, false)).toBeUndefined()
  })

  it('sees its DM with the breadcrumbs of its bot asking another bot, but not who or what', () => {
    const scope = scoped()
    const said = { id: 'e1', ts: 1, type: 'bot_message', botId: 'bot-1', text: 'Hello' }
    const relay = { id: 'e2', ts: 2, type: 'bot_relay', botId: 'bot-1', peerBotId: 'bot-2', pairChatId: 'pair-1', turnId: 't', relayId: 'r', phase: 'sent', preview: 'Private question' }
    const { preview: _preview, ...unnamed } = relay
    const blank = { ...unnamed, peerBotId: '', pairChatId: '' }
    const snapshot = scopeOutbound(scope, { type: 'snapshot', chatId: 'dm-1', events: [said, relay], replaced: [relay], usage: {} } as never, false)
    // Same count as the transcript, so a reconnect resumes where it was.
    expect(snapshot).toMatchObject({ events: [said, blank], replaced: [blank] })
    expect(JSON.stringify(snapshot)).not.toMatch(/bot-2|pair-1|Private question/)
    expect(JSON.stringify(scopeOutbound(scope, { type: 'event', chatId: 'dm-1', event: relay } as never, false))).not.toMatch(/bot-2|pair-1|Private question/)
    expect(scopeOutbound(scope, { type: 'event', chatId: 'dm-2', event: said } as never, false)).toBeUndefined()
  })

  it('may answer a question but not a request for approval, which it sees without its options', async () => {
    const requests: string[] = []
    const interactions = new InteractionBroker({
      request: async (_context, requestId) => { requests.push(requestId); return true },
      response: async () => true,
    })
    const context = { chatId: 'dm-1', botId: 'bot-1', turnId: 'turn-1' }
    const options = [{ label: 'Allow once' }, { label: 'Deny' }]
    const permission = { id: 'allow_effect', question: 'Allow this call?', options, optionsOnly: true }
    const question = { id: 'direction', question: 'Which?', options }
    void interactions.request(context, [permission]).catch(() => undefined)
    void interactions.request(context, [question]).catch(() => undefined)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    const answer = (requestId: string) => ({ type: 'answer_user_input' as const, chatId: 'dm-1', requestId, answers: { allow_effect: 'Allow once' } })
    expect(ownerOnlyRefusal(interactions, answer(requests[0]!))).toBe(OWNER_ONLY_REFUSAL)
    expect(ownerOnlyRefusal(interactions, answer(requests[1]!))).toBeUndefined()

    const asked = (questions: object[]) => ({ id: 'e', ts: 1, type: 'user_input_request', botId: 'bot-1', turnId: 'turn-1', requestId: 'r', questions })
    const shown = asked([{ ...permission, desktopOnly: true }])
    const scope = scoped()
    expect(scopeOutbound(scope, { type: 'event', chatId: 'dm-1', event: asked([permission]) } as never, false)).toMatchObject({ event: shown })
    expect(scopeOutbound(scope, { type: 'snapshot', chatId: 'dm-1', events: [asked([permission]), asked([question])], usage: {} } as never, false))
      .toMatchObject({ events: [shown, asked([question])] })
    expect(scopeOutbound(scope, { type: 'event', chatId: 'dm-1', event: asked([question]) } as never, false)).toEqual({ type: 'event', chatId: 'dm-1', event: asked([question]) })
  })

  it('hears what its own bot is doing, and nothing of another chat', () => {
    const scope = scoped()
    const status = (chatId: string): ServerMessage => ({ type: 'turn_status', chatId, turnId: 'turn', botId: 'bot', status: { text: 'Comparing flights', at: 1 } })
    expect(scopeOutbound(scope, status('dm-1'), false)).toEqual(status('dm-1'))
    expect(scopeOutbound(scope, status('dm-2'), false)).toBeUndefined()
  })

  it('names who wrote, to the model in a line and to the transcript as the sender', () => {
    const named = guestMessage({ personName: 'Guest\nPerson' })
    expect(named.instruction).toContain('Guest Person wrote this message')
    expect(named.sender).toEqual({ name: 'Guest Person', guest: true })
    const unnamed = guestMessage({})
    expect(unnamed.instruction).toContain('Someone other than the user wrote this message')
    expect(unnamed.sender).toEqual({ name: 'Guest', guest: true })
  })

  it('reads the sender back from a message stored before it carried one', () => {
    for (const scope of [{ personName: 'Guest Person' }, {}]) {
      const { instruction, sender } = guestMessage(scope)
      // A reaction told with the message stands in front of the line.
      expect(senderFromInstruction(`[Manor] Sam reacted 👍 to your message.\n\n${instruction}`)).toEqual(sender)
    }
    expect(senderFromInstruction('[Manor] Sam reacted 👍 to your message.')).toBeUndefined()
  })
})

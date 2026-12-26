import type { BotConfig, ThreadEvent } from '@manor/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { placeConsultedMenu, Transcript } from '../src/components/Transcript'
import { emptyThread, finishedSilent, rowsOf, type ThreadState } from '../src/state'

const persona = (id: string, name: string, color: string): BotConfig => ({
  id, name, color, character: '', driver: 'mock', effort: 'medium', allowedTools: [],
  mcpServers: [], memoryScope: false, description: '', role: '', isCos: false,
})
const marlow = persona('marlow', 'Jeeves', '#8B7EC8')
const sage = persona('sage', 'Sage', '#6FA8A0')
const smith = persona('smith', 'Smith', '#D08A3E')
const bots = [marlow, sage, smith]

const thread = (events: ThreadEvent[]): ThreadState => ({
  ...emptyThread,
  events, usage: {}, overrides: {}, liveTurns: [], pending: [], hasSnapshot: true,
})

describe('bot relay transcript surfaces', () => {
  it('places a consulted-bot menu above a turn near the transcript floor', () => {
    const placement = placeConsultedMenu(
      { left: 500, right: 700, top: 700, bottom: 730 },
      { left: 100, right: 760, top: 100, bottom: 760 },
      { width: 900, height: 800 },
      3,
    )

    expect(placement).toEqual({ left: 480, width: 220, maxHeight: 594, upward: true, bottom: 106 })
  })

  it('keeps the consulted-bot menu below when the names fit there', () => {
    const placement = placeConsultedMenu(
      { left: 500, right: 700, top: 120, bottom: 150 },
      { left: 100, right: 760, top: 100, bottom: 760 },
      { width: 900, height: 800 },
      2,
    )

    expect(placement).toEqual({ left: 480, width: 220, maxHeight: 604, upward: false, top: 156 })
  })

  it('renders both durable DM marker phases as quiet links to the pair', () => {
    const events: ThreadEvent[] = [
      {
        id: 'sent', ts: 1, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_1', turnId: 'turn_1', relayId: 'relay_1', phase: 'sent',
      },
      {
        id: 'received', ts: 2, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_1', turnId: 'turn_1', relayId: 'relay_1', phase: 'received', preview: 'Not now.',
      },
    ]
    const html = renderToStaticMarkup(
      <Transcript
        rows={rowsOf(thread(events))}
        bots={bots}
        skills={[]}
        hasSnapshot
        onOpenRelay={() => undefined}
      />,
    )

    expect(html).toContain('Messaged')
    expect(html).toContain('Message from')
    expect(html).toContain('Sage')
    expect(html).toContain('title="Not now."')
    expect(html).not.toContain('disabled=""')
  })

  it('merges each bot\'s exchange into one counted line and still stacks one-way sends', () => {
    const events: ThreadEvent[] = [
      {
        id: 'answer', ts: 1, type: 'bot_message', botId: 'marlow', turnId: 'turn_1', text: '',
      },
      {
        id: 'sent-sage', ts: 2, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_sage', turnId: 'turn_1', relayId: 'relay_sage', phase: 'sent', preview: 'Sage?',
      },
      {
        id: 'sent-smith', ts: 3, type: 'bot_relay', botId: 'marlow', peerBotId: 'smith',
        pairChatId: 'pair_smith', turnId: 'turn_1', relayId: 'relay_smith', phase: 'sent', preview: 'Smith?',
      },
      {
        id: 'received-sage', ts: 4, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_sage', turnId: 'turn_1', relayId: 'relay_sage', phase: 'received',
      },
      {
        id: 'received-smith', ts: 5, type: 'bot_relay', botId: 'marlow', peerBotId: 'smith',
        pairChatId: 'pair_smith', turnId: 'turn_1', relayId: 'relay_smith', phase: 'received',
      },
      { id: 'result', ts: 6, type: 'turn_result', botId: 'marlow', turnId: 'turn_1' },
    ]
    const html = renderToStaticMarkup(
      <Transcript
        rows={rowsOf(thread(events), 'dm')}
        bots={bots}
        skills={[]}
        hasSnapshot
        bubbleReplies
        onOpenRelay={() => undefined}
      />,
    )

    expect(html.match(/>2 messages with</g)).toHaveLength(2)
    expect(html).toContain('2 messages with Sage')
    expect(html).toContain('2 messages with Smith')
    expect(html).not.toContain('>Messaged<')
    expect(html).not.toContain('>Message from<')
    expect(html).not.toContain('self-end')

    const oneWay = renderToStaticMarkup(
      <Transcript
        rows={rowsOf(thread(events.filter((event) => event.type !== 'bot_relay' || event.phase === 'sent')), 'dm')}
        bots={bots}
        skills={[]}
        hasSnapshot
        bubbleReplies
        onOpenRelay={() => undefined}
      />,
    )
    expect(oneWay).toContain('aria-label="Messaged Sage, Smith"')
    expect(oneWay).toContain('2 bots')
    // The asking turn said nothing, and the stacked marker still adds no word of its own.
    expect(oneWay).not.toContain('replies follow')
    expect(oneWay.match(/>Messaged</g)).toHaveLength(1)
    expect(html).not.toContain('finished without a reply')
    const turn = rowsOf(thread(events), 'dm').find((row) => row.kind === 'turn')
    expect(turn?.kind === 'turn' && finishedSilent(turn)).toBe(false)
    const silent = rowsOf(thread(events.filter((event) => event.type !== 'bot_relay')), 'dm')
      .find((row) => row.kind === 'turn')
    expect(silent?.kind === 'turn' && finishedSilent(silent)).toBe(true)
  })

  it('leaves no face under a finished DM turn that only messaged another bot', () => {
    const events: ThreadEvent[] = [
      { id: 'ask', ts: 1, type: 'user_message', text: 'Stuur maar door naar Sage', mentions: [] },
      {
        id: 'sent', ts: 2, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_1', turnId: 'turn_1', relayId: 'relay_1', phase: 'sent',
      },
      { id: 'result', ts: 3, type: 'turn_result', botId: 'marlow', turnId: 'turn_1' },
    ]
    const html = renderToStaticMarkup(
      // Sage has answered: the pair chat no longer runs, so no working indicator either.
      <Transcript rows={rowsOf(thread(events), 'dm')} bots={bots} skills={[]} hasSnapshot bubbleReplies runningChatIds={new Set()} />,
    )

    expect(html).toContain('Messaged')
    expect(html).not.toContain('Jeeves')
  })

  it('draws only the marker when the asking turn ended silent', () => {
    const events: ThreadEvent[] = [
      { id: 'ask', ts: 1, type: 'user_message', text: 'Vraag het Sage', mentions: [] },
      { id: 'tool', ts: 2, type: 'tool_use', turnId: 'turn_1', botId: 'marlow', tool: 'message_bot' },
      {
        id: 'sent', ts: 3, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
        pairChatId: 'pair_1', turnId: 'turn_1', relayId: 'relay_1', phase: 'sent', preview: 'Which change is smallest?',
      },
      { id: 'result', ts: 4, type: 'turn_result', botId: 'marlow', turnId: 'turn_1' },
    ]
    const render = (list: ThreadEvent[]) => renderToStaticMarkup(
      <Transcript rows={rowsOf(thread(list), 'dm')} bots={bots} skills={[]} hasSnapshot bubbleReplies onOpenRelay={() => undefined} />,
    )

    const waiting = render(events)
    expect(waiting).toContain('>Messaged<')
    expect(waiting).toContain('title="Which change is smallest?"')
    expect(waiting).not.toContain('“Which change is smallest?”')
    expect(waiting).not.toContain('reply follows')
    // The silent turn draws nothing, so its row leaves the list instead of leaving a gap.
    expect(waiting).not.toContain('data-transcript-row="turn:')

    const replied = render([...events, {
      id: 'received', ts: 5, type: 'bot_relay', botId: 'marlow', peerBotId: 'sage',
      pairChatId: 'pair_1', turnId: 'turn_1', relayId: 'relay_1', phase: 'received', preview: 'The first.',
    }])
    expect(replied).toContain('>2 messages with<')
    expect(replied).not.toContain('“Which change is smallest?”')
  })

  it('renders the asker as a bot in the pair and separates calendar days', () => {
    const events: ThreadEvent[] = [
      {
        id: 'ask', ts: Date.parse('2026-09-01T09:00:00Z'), type: 'user_message', source: 'bot_relay',
        text: 'What is your verdict?', mentions: [], authorBotId: 'marlow', originChatId: 'dm_1',
        originTurnId: 'root_1', relayId: 'relay_1', relayDepth: 1,
      },
      {
        id: 'answer', ts: Date.parse('2026-09-02T09:00:00Z'), type: 'bot_message',
        botId: 'sage', turnId: 'sage_turn', text: 'Keep the smaller change.',
      },
      {
        id: 'result', ts: Date.parse('2026-09-02T09:00:01Z'), type: 'turn_result',
        botId: 'sage', turnId: 'sage_turn',
      },
    ]
    const html = renderToStaticMarkup(
      <Transcript rows={rowsOf(thread(events))} bots={bots} skills={[]} hasSnapshot showDates />,
    )

    expect(html).toContain('Jeeves')
    expect(html).toContain('What is your verdict?')
    expect(html).toContain('Sage')
    expect(html).toContain('Keep the smaller change.')
    expect(html).toContain('1 Sept 2026')
    expect(html).toContain('2 Sept 2026')
    expect(html).not.toContain('bg-user-bg')
    expect(html).not.toContain('bg-user-bubble')
    expect(html).not.toContain('bg-bubble')
  })
})

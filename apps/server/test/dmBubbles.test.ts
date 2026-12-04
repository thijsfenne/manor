import { describe, expect, it } from 'vitest'
import type { AgentConfig, RuntimeEvent } from '@manor/contracts'
import { DM_BUBBLE_BREAK, dmBubbles } from '../src/composer.js'
import type { DraftEvent } from '../src/store.js'
import { createTurnStream } from '../src/turnStream.js'

const agent = { id: 'sage', name: 'Sage' } as AgentConfig

async function run(events: RuntimeEvent[], dm: boolean) {
  const stored: DraftEvent[] = []
  const outcome = await createTurnStream({
    chatId: 'chat', turnId: 'turn', agent, liveMessages: new Map(), emit: () => {}, dm,
    append: async (draft) => { stored.push(draft) },
  }).consume({ events: (async function* () { yield* events })(), stop() {} }, 'attempt')
  return { outcome, stored }
}

const said = (stored: DraftEvent[]) => stored.flatMap((draft) =>
  draft.type === 'agent_message' ? [{ messageId: draft.messageId, text: draft.text }] : [])

describe('dmBubbles', () => {
  it('cuts only at a line that holds the break alone', () => {
    expect(dmBubbles(`Done.\n\n${DM_BUBBLE_BREAK}\n\nShall I book it?`)).toEqual(['Done.', 'Shall I book it?'])
    expect(dmBubbles(`One.\n  ${DM_BUBBLE_BREAK.toUpperCase()}  \nTwo.\n${DM_BUBBLE_BREAK}\n`)).toEqual(['One.', 'Two.'])
    expect(dmBubbles(`Write ${DM_BUBBLE_BREAK} on its own line.\n\nSecond paragraph.`))
      .toEqual([`Write ${DM_BUBBLE_BREAK} on its own line.\n\nSecond paragraph.`])
  })
})

describe('DM bubbles in the turn stream', () => {
  const twoPieces = `The train leaves at 9:12.\n${DM_BUBBLE_BREAK}\nShall I add it to your calendar?`

  it('stores each piece of a DM message as its own message and keeps the break out of the result', async () => {
    const { outcome, stored } = await run([
      { type: 'message', messageId: 'message_1', text: twoPieces },
      { type: 'result', text: twoPieces },
    ], true)
    expect(said(stored)).toEqual([
      { messageId: 'attempt:message_1', text: 'The train leaves at 9:12.' },
      { messageId: 'attempt:message_1:bubble_2', text: 'Shall I add it to your calendar?' },
    ])
    expect(outcome).toMatchObject({ kind: 'result', text: 'The train leaves at 9:12.\n\nShall I add it to your calendar?' })
  })

  it('leaves a message outside a DM whole, and one coherent DM answer in one bubble', async () => {
    const outside = await run([{ type: 'message', messageId: 'message_1', text: twoPieces }, { type: 'result', text: twoPieces }], false)
    expect(said(outside.stored)).toEqual([{ messageId: 'attempt:message_1', text: twoPieces }])
    expect(outside.outcome).toMatchObject({ text: twoPieces })

    const answer = 'It is at 9:12.\n\nThe later one skips the coast.'
    const whole = await run([{ type: 'message', messageId: 'message_1', text: answer }, { type: 'result', text: answer }], true)
    expect(said(whole.stored)).toEqual([{ messageId: 'attempt:message_1', text: answer }])
  })

  it('stores the sentence before the work ahead of the tool call, and the result after it', async () => {
    const { outcome, stored } = await run([
      { type: 'message', messageId: 'message_1', text: "I'll look at the timetable." },
      { type: 'tool_use', tool: 'Read', toolCallId: 'call' },
      { type: 'tool_result', toolCallId: 'call', outcome: 'success' },
      { type: 'message', messageId: 'message_2', text: 'The train leaves at 9:12.' },
      { type: 'result', text: 'The train leaves at 9:12.' },
    ], true)
    expect(stored.map((draft) => draft.type)).toEqual(['agent_message', 'tool_use', 'tool_result', 'agent_message'])
    expect(outcome).toMatchObject({ usedTools: true, reportedAfterTools: true })
  })

  it('holds the pieces of a deferred DM message apart as well', async () => {
    const stored: DraftEvent[] = []
    const outcome = await createTurnStream({
      chatId: 'chat', turnId: 'turn', agent, liveMessages: new Map(), emit: () => {}, dm: true,
      append: async (draft) => { stored.push(draft) },
    }).consume({
      events: (async function* (): AsyncGenerator<RuntimeEvent> {
        yield { type: 'message', messageId: 'message_1', text: twoPieces }
        yield { type: 'result', text: twoPieces }
      })(),
      stop() {},
    }, 'attempt', undefined, undefined, true)
    expect(stored).toEqual([])
    expect(outcome.kind === 'result' ? outcome.deferredMessages?.map((message) => message.text) : undefined)
      .toEqual(['The train leaves at 9:12.', 'Shall I add it to your calendar?'])
  })
})

import { describe, expect, it } from 'vitest'
import { AGENT_STATUS_MAX_CHARS, type AgentConfig, type AgentStatus, type RuntimeEvent, type ServerMessage } from '@manor/contracts'
import { DM_BUBBLE_BREAK, DM_HOUSE_STYLE_BLOCK, DM_STATUS_MARK, agentStatusText, dmStatusLine } from '../src/composer.js'
import type { DraftEvent } from '../src/store.js'
import { createTurnStream } from '../src/turnStream.js'

const agent = { id: 'sage', name: 'Sage' } as AgentConfig

function stream(dm: boolean, liveMessages = new Map<string, string>()) {
  const stored: DraftEvent[] = []
  const emitted: ServerMessage[] = []
  const held: (AgentStatus | undefined)[] = []
  const turn = createTurnStream({
    chatId: 'chat', turnId: 'turn', agent, liveMessages, dm,
    emit: (message) => { emitted.push(message) },
    append: async (draft) => { stored.push(draft) },
    onStatus: (status) => { held.push(status) },
  })
  const statuses = () => emitted.flatMap((message) => (message.type === 'turn_status' ? [message.status?.text ?? null] : []))
  const said = () => stored.flatMap((draft) => (draft.type === 'agent_message' ? [draft.text] : []))
  return { turn, stored, held, statuses, said }
}

async function run(events: RuntimeEvent[], dm = true, defer = false) {
  const made = stream(dm)
  const outcome = await made.turn.consume({ events: (async function* () { yield* events })(), stop() {} }, 'attempt', undefined, undefined, defer)
  return { ...made, outcome }
}

const opening = `I'll compare the two trips.\n${DM_STATUS_MARK} Comparing flights`
const answer = 'The morning flight is cheaper.'
const work: RuntimeEvent[] = [
  { type: 'tool_use', tool: 'Read', toolCallId: 'call' },
  { type: 'tool_result', toolCallId: 'call', outcome: 'success' },
]

describe('agentStatusText', () => {
  it('takes two or three plain words and tidies how they were written', () => {
    expect(agentStatusText(' Comparing flights ')).toBe('Comparing flights')
    expect(agentStatusText('comparing flights…')).toBe('Comparing flights')
    expect(agentStatusText('"Checking the trains."')).toBe('Checking the trains')
    expect(agentStatusText('Booking   the train')).toBe('Booking the train')
    expect(agentStatusText('Reading today’s mail')).toBe("Reading today's mail")
    expect(agentStatusText('Double-checking prices')).toBe('Double-checking prices')
  })

  it('refuses a status past the length or the word limit', () => {
    const longest = 'Comparing flight options'
    expect(longest).toHaveLength(AGENT_STATUS_MAX_CHARS)
    expect(agentStatusText(longest)).toBe(longest)
    expect(agentStatusText(`${longest}s`)).toBeUndefined()
    expect(agentStatusText('Comparing the two flights')).toBeUndefined()
    expect(agentStatusText('')).toBeUndefined()
    expect(agentStatusText('…')).toBeUndefined()
  })

  it('refuses anything that is not plain words', () => {
    for (const leak of [
      'Reading src/index.ts',
      'Reading notes.md',
      'Running pnpm test --ci',
      'Calling mail_search',
      'Mailing a@example.com',
      'Opening https://example.com',
      'Re: your invoice',
      'Checking 3 invoices',
      'Reading `the file`',
      'Thinking (hard)',
    ]) expect(agentStatusText(leak), leak).toBeUndefined()
  })

  it('takes English letters only, like the fixed words it shares a place with', () => {
    expect(agentStatusText('Réserver un vol')).toBeUndefined()
    // A letter that grows when capitalised would pass the limit and then break it.
    expect(agentStatusText('ßearching flight options')).toBeUndefined()
  })
})

describe('dmStatusLine', () => {
  it('takes the status line out of the message and names the status', () => {
    expect(dmStatusLine(opening)).toEqual({ text: "I'll compare the two trips.", status: 'Comparing flights' })
    expect(dmStatusLine(`  ${DM_STATUS_MARK.toUpperCase()} comparing flights…\nI'll compare the two trips.`))
      .toEqual({ text: "I'll compare the two trips.", status: 'Comparing flights' })
  })

  it('leaves a message without a status line untouched, the mark inside a sentence included', () => {
    expect(dmStatusLine(answer)).toEqual({ text: answer })
    const inline = `End it with ${DM_STATUS_MARK} and two words.\n\nSecond paragraph.`
    expect(dmStatusLine(inline)).toEqual({ text: inline })
  })

  it('drops a refused status line too, and keeps the last valid one of several', () => {
    expect(dmStatusLine(`I'll read it.\n${DM_STATUS_MARK} Reading src/index.ts`)).toEqual({ text: "I'll read it." })
    expect(dmStatusLine(`${DM_STATUS_MARK} Reading\nOne.\n${DM_STATUS_MARK} Comparing flights\n${DM_STATUS_MARK} Reading notes.md`))
      .toEqual({ text: 'One.', status: 'Comparing flights' })
  })

  it('reads a status line that ends on a carriage return', () => {
    expect(dmStatusLine(`I'll compare the two trips.\r\n${DM_STATUS_MARK} Comparing flights\r\n`))
      .toEqual({ text: "I'll compare the two trips.", status: 'Comparing flights' })
  })

  it('leaves a line inside a code block alone', () => {
    const config = `Add this to the file.\n\`\`\`ini\n${DM_STATUS_MARK}\n  short = true\n\`\`\``
    expect(dmStatusLine(config)).toEqual({ text: config })
    expect(dmStatusLine(`${config}\n${DM_STATUS_MARK} Comparing flights`)).toEqual({ text: config, status: 'Comparing flights' })
  })
})

describe('the house style', () => {
  it('asks for the status on the opening sentence, with its limits', () => {
    expect(DM_HOUSE_STYLE_BLOCK).toContain(`a line that holds only ${DM_STATUS_MARK} and two or three plain words`)
    expect(DM_HOUSE_STYLE_BLOCK).toContain(`At most ${AGENT_STATUS_MAX_CHARS} characters, always in English`)
    expect(DM_HOUSE_STYLE_BLOCK).toContain('no file names, commands, tool names, numbers or private details')
  })
})

describe('an agent status in the turn stream', () => {
  it('sends the status to the header and keeps the line out of the transcript and the result', async () => {
    const { statuses, said, held, outcome } = await run([
      { type: 'message', messageId: 'message_1', text: opening },
      ...work,
      { type: 'message', messageId: 'message_2', text: answer },
      { type: 'result', text: answer },
    ])
    expect(said()).toEqual(["I'll compare the two trips.", answer])
    // The answer came without a status, so the one before it no longer stands.
    expect(statuses()).toEqual(['Comparing flights', null])
    expect(held.map((status) => status?.text)).toEqual(['Comparing flights', undefined])
    expect(held[0]?.at).toBeTypeOf('number')
    expect(outcome).toMatchObject({ kind: 'result', text: answer })
  })

  it('says nothing when the agent names no status or one that breaks a limit: the fixed words stand', async () => {
    const plain = await run([{ type: 'message', messageId: 'message_1', text: "I'll compare the two trips." }, ...work, { type: 'result', text: answer }])
    expect(plain.statuses()).toEqual([])
    const refused = await run([{ type: 'message', messageId: 'message_1', text: `I'll read it.\n${DM_STATUS_MARK} Reading src/index.ts` }, ...work, { type: 'result', text: answer }])
    expect(refused.statuses()).toEqual([])
    expect(refused.said()).toEqual(["I'll read it."])
  })

  it('replaces a status with the next one', async () => {
    const { statuses } = await run([
      { type: 'message', messageId: 'message_1', text: opening },
      ...work,
      { type: 'message', messageId: 'message_2', text: `Now the trains.\n${DM_STATUS_MARK} Checking trains` },
      { type: 'result', text: answer },
    ])
    expect(statuses()).toEqual(['Comparing flights', 'Checking trains'])
  })

  it('strips the line from a result that is the only message, and from a bubble of its own', async () => {
    const only = await run([{ type: 'result', text: `${answer}\n${DM_STATUS_MARK} Comparing flights` }])
    expect(only.outcome).toMatchObject({ kind: 'result', text: answer })
    const pieces = await run([
      { type: 'message', messageId: 'message_1', text: `One.\n${DM_BUBBLE_BREAK}\n${DM_STATUS_MARK} Comparing flights` },
      { type: 'result', text: 'One.' },
    ])
    expect(pieces.said()).toEqual(['One.'])
  })

  it('reads no status outside a DM, and shows none for a routine whose messages are held', async () => {
    const outside = await run([{ type: 'message', messageId: 'message_1', text: opening }, { type: 'result', text: opening }], false)
    expect(outside.said()).toEqual([opening])
    expect(outside.statuses()).toEqual([])
    const routine = await run([{ type: 'message', messageId: 'message_1', text: opening }, { type: 'result', text: answer }], true, true)
    expect(routine.statuses()).toEqual([])
    expect(routine.outcome.kind === 'result' ? routine.outcome.deferredMessages?.map((message) => message.text) : undefined)
      .toEqual(["I'll compare the two trips."])
  })

  it('keeps the line out of a message that was cut off', async () => {
    const live = new Map([['attempt:message_1', opening], ['attempt:message_2', `${DM_STATUS_MARK} Comparing flights`]])
    const { turn, stored } = stream(true, live)
    await turn.persistInterrupted()
    expect(stored).toEqual([expect.objectContaining({ type: 'agent_message', text: "I'll compare the two trips.", interrupted: true })])
    expect(live.size).toBe(0)
  })
})

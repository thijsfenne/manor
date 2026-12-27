import { describe, expect, it } from 'vitest'

import type { Row, SessionMark, WorkHandoffRow } from '@manor/client-runtime/state'

import { cardAboveThreadEnd, cardsShownInThread, holdsWorkCard, workCardOut } from './workDock'

// The visible part of the thread: under the header, above the bar or composer.
const view = { top: 112, bottom: 600 }

describe('cardsShownInThread', () => {
  it('keeps a card that has not been measured yet out of the bar', () => {
    const shown = cardsShownInThread(['work:old', 'work:new'], new Set(['work:old']))
    expect([...shown]).toEqual(['work:new'])
  })
})

describe('workCardOut', () => {
  it('lists a card the list has not rendered, which sits in history', () => {
    expect(workCardOut(undefined, view, true)).toBe(true)
  })

  it('does not list a card below the visible part while the list brings its end in', () => {
    expect(workCardOut({ top: 640, bottom: 780 }, view, true)).toBe(false)
    expect(workCardOut({ top: 560, bottom: 700 }, view, true)).toBe(false)
  })

  it('lists that card when measured after a scroll, also with the user stopped near the end', () => {
    expect(workCardOut({ top: 640, bottom: 780 }, view, false)).toBe(true)
  })

  it('lists a card scrolled out above the visible part, even at the end', () => {
    expect(workCardOut({ top: -200, bottom: 120 }, view, true)).toBe(true)
  })

  it('does not list a card that shows', () => {
    expect(workCardOut({ top: 300, bottom: 440 }, view, false)).toBe(false)
  })
})

const card = (fields: Partial<WorkHandoffRow>) => ({ kind: 'work_handoff', key: 'work:a', status: 'Working', acceptedAt: 1, ...fields }) as WorkHandoffRow
const list = (...marks: SessionMark[]): Row => ({ kind: 'session_list', key: 'list', sessions: marks.map((mark) => ({ chatId: mark, title: mark, mark, at: 0, cardKeys: [] })) })
const result = (decision: 'open' | 'accepted') => ({ decision }) as WorkHandoffRow['report']

describe('holdsWorkCard', () => {
  it('keeps the room the same when a running Session becomes ready', () => {
    expect(holdsWorkCard(list('done', 'working'))).toBe(true)
    expect(holdsWorkCard({ kind: 'card_stack', key: 'cards', cards: [card({ report: result('open') })] })).toBe(true)
    expect(holdsWorkCard(card({}))).toBe(true)
    expect(holdsWorkCard(card({ report: result('open') }))).toBe(true)
  })

  it('counts a proposal', () => {
    expect(holdsWorkCard(card({ acceptedAt: null }))).toBe(true)
  })

  it('asks no room for what is finished, or gets its card elsewhere', () => {
    expect(holdsWorkCard(list('done', 'rejected'))).toBe(false)
    expect(holdsWorkCard(card({ report: result('accepted') }))).toBe(false)
    expect(holdsWorkCard(card({ status: 'Settled' }))).toBe(false)
    expect(holdsWorkCard(card({ followUp: { sessionChatId: 'chat', title: 'Session', sent: true } }))).toBe(false)
    expect(holdsWorkCard(card({ forwarded: { threadChatId: null, phase: 'working' } }))).toBe(false)
  })
})

describe('cardAboveThreadEnd', () => {
  const stack: Row = { kind: 'card_stack', key: 'cards', cards: [card({ report: result('open') })] }

  it('stays the same when a Session of the last list becomes ready and its card comes in above that list', () => {
    expect(cardAboveThreadEnd([list('working')])).toBe(true)
    expect(cardAboveThreadEnd([stack, list('waiting')])).toBe(true)
  })

  it('leaves out a card that is itself the last row', () => {
    expect(cardAboveThreadEnd([list('done'), stack])).toBe(false)
    expect(cardAboveThreadEnd([])).toBe(false)
  })
})

import { type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@manor/contracts'
import type { RequestEvents } from '../useRequest'
import { SearchDialog } from './SearchDialog'
import { ThreadFindBar } from './ThreadFindBar'

vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }))

let view: ReactTestRenderer
let asked: Array<{ query: string; requestId: string }>
let listeners: Set<(response: never) => boolean | void>
const requestEvents: RequestEvents = {
  subscribe: (listener) => {
    listeners.add(listener as never)
    return () => listeners.delete(listener as never)
  },
}
const answer = (message: ServerMessage) => act(() => { for (const listener of listeners) listener(message as never) })
const textOf = (node: ReactTestInstance): string => node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
const type = (query: string) => {
  act(() => view.root.findByType('input').props.onChange({ target: { value: query } }))
  act(() => { vi.advanceTimersByTime(200) })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  vi.stubGlobal('document', { activeElement: null, body: {}, addEventListener: () => {}, removeEventListener: () => {} })
  asked = []
  listeners = new Set()
})
afterEach(() => {
  act(() => view.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('an answer to an older query', () => {
  it('never replaces the newer results in the palette', () => {
    const inbox = { unsettled: [], settled: [], archived: [] } as never
    act(() => {
      view = create(<SearchDialog chats={[]} inbox={inbox} searchInbox={inbox} threadRows={[]} runs={{}} agents={[]}
        reminders={{ available: false, snapshot: null } as never} connected search={(query, requestId) => { asked.push({ query, requestId }); return true }}
        requestEvents={requestEvents} onLoadReminders={() => {}} canStartChat={false} canOpenNoteBeside={false} onStartChat={() => {}}
        onOpenChat={() => {}} onOpenMessage={() => {}} onOpenNote={() => {}} onOpenReminder={() => {}} onClose={() => {}} />)
    })
    const note = (title: string) => ({ path: `${title}.md`, title, phrase: true, modifiedAt: 1 })
    type('plan')
    type('plan b')
    expect(asked.map((request) => request.query)).toEqual(['plan', 'plan b'])
    answer({ type: 'search_results', requestId: asked[1]!.requestId, query: 'plan b', messages: [], notes: [note('Plan B new')] })
    answer({ type: 'search_results', requestId: asked[0]!.requestId, query: 'plan', messages: [], notes: [note('Plan B old')] })
    expect(textOf(view.root)).toContain('Plan B new')
    expect(textOf(view.root)).not.toContain('Plan B old')
  })

  it('never moves or counts in the find bar', () => {
    const show = vi.fn(() => true)
    act(() => {
      view = create(<ThreadFindBar chatId="c1" connected findInChat={(_chatId, query, requestId) => { asked.push({ query, requestId }); return true }}
        requestEvents={requestEvents} transcript={{ current: { show, clear: () => {} } }} summon={0} onClose={() => {}} />)
    })
    type('plan')
    type('plan b')
    answer({ type: 'chat_find_results', requestId: asked[0]!.requestId, chatId: 'c1', query: 'plan', eventIds: ['e1', 'e2', 'e3'] })
    expect(show).not.toHaveBeenCalled()
    answer({ type: 'chat_find_results', requestId: asked[1]!.requestId, chatId: 'c1', query: 'plan b', eventIds: ['e2'] })
    answer({ type: 'chat_find_results', requestId: asked[0]!.requestId, chatId: 'c1', query: 'plan', eventIds: ['e1', 'e2', 'e3'] })
    expect(textOf(view.root)).toContain('1 of 1')
    expect(show.mock.calls).toEqual([['e2', ['plan', 'b']]])
  })
})

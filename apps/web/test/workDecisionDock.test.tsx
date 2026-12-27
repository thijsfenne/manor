// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkDecisionDock } from '../src/components/WorkDecisionDock'
import { LOST_ANSWER, lostAnswer } from '../src/lostConnection'
import type { RequestResponse } from '../src/useRequest'
import type { WorkHandoffRow } from '../src/state'

const ready: WorkHandoffRow = {
  kind: 'work_handoff', key: 'work:h1', handoffId: 'h1', projectId: 'p1', workChatId: 'w1', title: 'Session panel',
  projectName: 'Manor', projectIcon: 'home', projectColor: '#388B83', leadBotId: 'wren', leadBotName: 'Wren',
  supportingBotIds: [], supportingBotNames: [], status: 'Working', session: 'ready', result: null, acceptedAt: 1,
  report: {
    handoffId: 'h1', workChatId: 'w1', version: 4, result: 'Done.', leadBotName: 'Wren', files: 12, reviewer: 'Argus',
    operation: 'commit', worktree: false, decision: 'open', evidence: [],
  },
}
const actions = { requestEvents: { subscribe: () => () => undefined }, connected: true, accept: () => true, revise: () => true, retry: () => true, askCheckout: () => undefined }
const footerRef = { current: null }
const dock = (excluded: number | undefined) => renderToStaticMarkup(
  <WorkDecisionDock rows={[ready]} inView={new Set()} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
    resultActions={actions} readiness={{ excluded: () => excluded, ask: () => undefined, updatedAt: () => 1 }} footerRef={footerRef} onReveal={() => undefined} />,
)

describe('the list above the composer', () => {
  it('names a waiting result Ready, says what Confirm commits, and adds text only when Confirm leaves files out', () => {
    // The mark says it instead of a word in the row.
    expect(dock(undefined)).toContain('aria-label="Ready"')
    expect(dock(undefined)).not.toContain('>Ready<')
    expect(dock(undefined)).not.toContain('>Result<')
    expect(dock(undefined)).not.toContain('not included')
    expect(dock(0)).not.toContain('not included')
    expect(dock(1)).toContain('>1 file not included</span>')
    expect(dock(2)).toContain('>2 files not included</span>')
    expect(dock(undefined)).toContain('title="Commits the 12 reviewed files."')
  })
})

describe('the bar in a Session', () => {
  const report = { ...ready, session: 'ready' as const, report: { ...ready.report!, files: 0, reviewer: undefined, operation: 'none' as const } }
  it('uses the card’s labels: Follow up and Close for a report, never a pointer to the project thread', () => {
    const markup = renderToStaticMarkup(
      <WorkDecisionDock direct rows={[report]} inView={new Set()} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
        resultActions={actions} footerRef={footerRef} onReveal={() => undefined} />)
    // One result and nothing to open first: a plain row, no pill.
    expect(markup).toContain('>Ready</span>')
    expect(markup).not.toContain('aria-expanded')
    expect(markup).toContain('aria-label="Follow up Session panel"')
    expect(markup).toContain('aria-label="Close Session panel"')
    expect(markup).not.toContain('Confirm in the project thread')
    expect(markup).not.toContain('>Confirm<')
  })
  it('drops a result whose Session works again', () => {
    const markup = renderToStaticMarkup(
      <WorkDecisionDock rows={[{ ...report, session: 'working' }]} inView={new Set()} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
        resultActions={actions} footerRef={footerRef} onReveal={() => undefined} />)
    expect(markup).toBe('')
  })
})

describe('a Confirm whose connection dropped', () => {
  it('takes the line off the row once Manor is back', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const listeners = new Set<(response: RequestResponse) => boolean | void>()
    let sentAs = ''
    const live = { ...actions, requestEvents: { subscribe: (listener: (response: RequestResponse) => boolean | void) => { listeners.add(listener); return () => { listeners.delete(listener) } } },
      accept: (_handoffId: string, _mergeInto?: string, _version?: number, requestId?: string) => { sentAs = requestId!; return true } }
    const host = document.createElement('div')
    const root = createRoot(host)
    const show = (connected: boolean) => root.render(
      <WorkDecisionDock rows={[ready]} inView={new Set()} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
        resultActions={{ ...live, connected }} footerRef={footerRef} onReveal={() => undefined} />)
    act(() => show(true))
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Confirm"]')!.click())
    expect(sentAs).not.toBe('')
    act(() => { for (const listener of listeners) listener(lostAnswer(sentAs)); show(false) })
    expect(host.textContent).toContain(LOST_ANSWER)
    act(() => show(true))
    expect(host.textContent).not.toContain(LOST_ANSWER)
    act(() => root.unmount())
    vi.unstubAllGlobals()
  })
})

describe('a follow-up for a running Session', () => {
  it('names the Session it goes to and sends instead of accepting', () => {
    const followUp: WorkHandoffRow = {
      ...ready, key: 'work:h2', handoffId: 'h2', workChatId: null, title: 'Shorter export label', status: 'Working',
      session: 'proposed', acceptedAt: null, report: undefined, followUp: { sessionChatId: 'w1', title: 'Export button', sent: false },
    }
    const markup = renderToStaticMarkup(
      <WorkDecisionDock rows={[followUp]} inView={new Set()} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
        resultActions={actions} footerRef={footerRef} onReveal={() => undefined} />)
    expect(markup).toContain('aria-label="Follow-up"')
    expect(markup).toContain('>to “Export button”</span>')
    expect(markup).toContain('aria-label="Send to Session Shorter export label to “Export button”"')
    expect(markup).not.toContain('>Accept<')
  })
})

describe('the pill', () => {
  let unmount: (() => void) | undefined
  afterEach(async () => {
    await act(async () => unmount?.())
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  const proposal = (id: string): WorkHandoffRow => ({ ...ready, key: `work:${id}`, handoffId: id, workChatId: null, title: `Task ${id}`, session: 'proposed', acceptedAt: null, report: undefined })

  const mount = async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const chat = document.body.appendChild(document.createElement('main'))
    const footer = document.body.appendChild(document.createElement('footer'))
    const root = createRoot(footer)
    unmount = () => root.unmount()
    const onReveal = vi.fn()
    const show = (rows: WorkHandoffRow[], inView: string[] = []) => act(async () => root.render(
      <WorkDecisionDock rows={rows} inView={new Set(inView)} bots={[]} onAcceptProposal={() => undefined} onRejectProposal={() => undefined}
        resultActions={actions} footerRef={{ current: footer }} onReveal={onReveal} />))
    const pill = () => footer.querySelector<HTMLButtonElement>('[aria-expanded]')!
    const expanded = () => pill().getAttribute('aria-expanded')
    const button = (name: string) => footer.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
    const press = (element: Element) => act(async () => {
      element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      ;(element as HTMLElement).click()
    })
    return { chat, footer, onReveal, show, pill, expanded, button, press }
  }

  it('starts closed, counts every card, and never opens for a new one', async () => {
    const { show, pill, expanded, press } = await mount()
    await show([proposal('a')])
    expect(pill().getAttribute('aria-label')).toBe('1 proposal')
    await show([ready, proposal('a'), proposal('b')], ['work:a'])
    expect(pill().getAttribute('aria-label')).toBe('1 ready, 2 proposals')
    expect(expanded()).toBe('false')
    // Emptied while open, the next arrival finds it closed again.
    await press(pill())
    expect(expanded()).toBe('true')
    await show([])
    await show([proposal('c')])
    expect(expanded()).toBe('false')
  })

  it('closes on the pill, Escape, a press in the chat and a jump to a card, not on a press in the composer', async () => {
    const { chat, footer, onReveal, show, pill, expanded, button, press } = await mount()
    await show([proposal('a'), proposal('b')])
    await press(pill())
    await press(footer)
    expect(expanded()).toBe('true')
    await press(pill())
    expect(expanded()).toBe('false')

    await press(pill())
    button('Reject Task a').focus()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
    expect(expanded()).toBe('false')
    expect(document.activeElement).toBe(pill())

    await press(pill())
    await press(chat)
    expect(expanded()).toBe('false')

    await press(pill())
    await press([...footer.querySelectorAll('li button')].find((element) => element.textContent === 'Task b')!)
    expect(expanded()).toBe('false')
    expect(onReveal).toHaveBeenCalledWith('work:b', undefined)
  })

  it('keeps an open list while its cards scroll into view', async () => {
    const { show, pill, expanded, press } = await mount()
    await show([proposal('a')])
    await press(pill())
    await show([proposal('a')], ['work:a'])
    expect(expanded()).toBe('true')
  })
})

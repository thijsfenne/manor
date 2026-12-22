import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { Transcript, type TranscriptFind } from '../src/components/Transcript'
import type { ThreadEvent } from '@manor/contracts'
import { HISTORY_PAGE_SIZE } from '@manor/client-runtime/history-window'
import { emptyThread, rowsOf, type Row } from '../src/state'

const rows: Row[] = Array.from({ length: 100 }, (_, index) => ({
  kind: 'pending', key: `message-${index}`, text: `Message ${index}`, images: [], files: [], pageContexts: [],
}))
let view: ReactTestRenderer
const render = (data: Row[], key = 'a') => <Transcript key={key} rows={data} agents={[]} skills={[]} hasSnapshot />
const rendered = () => JSON.stringify(view.toJSON())
const oldestDrawn = () => Number(/Message (\d+)/.exec(rendered())?.[1] ?? rows.length)
afterEach(() => { act(() => view?.unmount()); vi.unstubAllGlobals() })

describe('reading transcript history', () => {
  it('draws the first frame of a rich thread with fewer rows than a page, then fills the page above it', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    try {
      const events: ThreadEvent[] = Array.from({ length: 60 }, (_, index): ThreadEvent[] => [
        { id: `u-${index}`, ts: index * 2000, type: 'user_message', text: `Question ${index} with enough detail to take two lines on screen.`, mentions: [] },
        { id: `a-${index}`, ts: index * 2000 + 500, type: 'agent_message', agentId: 'smith', turnId: `t-${index}`, messageId: `m-${index}`, text: `Answer ${index} with enough explanation to wrap across lines.\nA second line.\nA third line.` },
        { id: `r-${index}`, ts: index * 2000 + 900, type: 'turn_result', agentId: 'smith', turnId: `t-${index}` },
      ]).flat()
      act(() => { view = create(render(rowsOf({ ...emptyThread, events }, 'project'))) })
      const drawn = () => view.root.findAll((node) => node.type === 'div' && typeof node.props['data-transcript-row'] === 'string').length
      expect(drawn()).toBeGreaterThanOrEqual(10)
      expect(drawn()).toBeLessThan(HISTORY_PAGE_SIZE)
      act(() => { vi.advanceTimersByTime(100) })
      expect(drawn()).toBe(HISTORY_PAGE_SIZE)
    } finally {
      vi.useRealTimers()
    }
  })

  /** A scroller whose first drawn row starts `above` px over its top, less the px `added` by the rows drawn. */
  const scrollerOver = (above: { px: number }, added = () => 0) => {
    let top = 0
    const row = { getBoundingClientRect: () => ({ top: added() - above.px }) }
    return {
      scrollHeight: 3_000,
      clientHeight: 400,
      get scrollTop() { return top },
      set scrollTop(next: number) { top = Math.max(0, Math.min(next, this.scrollHeight - this.clientHeight)) },
      querySelector: () => ({ ...row, firstElementChild: row }),
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
      contains: () => false,
    }
  }

  it('opens at the latest page, loads older rows on a scroll up, and keeps new messages without evicting history', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const scroller = scrollerOver({ px: 2_000 }, () => rows.length - oldestDrawn())
    const mount = (data: Row[], key = 'a') => create(render(data, key), { createNodeMock: (element) => (element.props.onScroll === undefined ? null : scroller) })
    try {
      act(() => { view = mount(rows) })
      expect(rendered()).toContain('Message 99')
      expect(rendered()).not.toContain('Message 69')
      // After first paint settles, the rest of the 30-row page prepends off-screen.
      act(() => { vi.advanceTimersByTime(100) })
      expect(rendered()).toContain('Message 70')
      expect(rendered()).not.toContain('Message 69')
      // No button: a scroll up to near the top puts older rows in, a few per scroll event.
      expect(view.root.findAllByType('button').some((button) => button.props.children === 'Load earlier messages')).toBe(false)
      const scroll = () => act(() => view.root.find((node) => node.props.onScroll !== undefined).props.onScroll())
      scroll()
      scroller.scrollTop = 1_000
      scroll()
      expect(rendered()).not.toContain('Message 69')
      scroller.scrollTop = 700
      scroll()
      expect(rendered()).toContain('Message 66')
      expect(rendered()).not.toContain('Message 65')
      for (let step = 0; step < 6; step += 1) scroll()
      expect(rendered()).toContain('Message 42')
      expect(rendered()).not.toContain('Message 41')
      act(() => view.update(render([...rows, { ...rows[99]!, key: 'new', kind: 'pending', text: 'New reply', images: [], files: [], pageContexts: [] }])))
      expect(rendered()).toContain('Message 42')
      expect(rendered()).toContain('New reply')
      act(() => { view.unmount(); view = mount(rows, 'b') })
      act(() => { vi.advanceTimersByTime(100) })
      expect(rendered()).not.toContain('Message 69')
      expect(rendered()).toContain('Message 70')
    } finally {
      vi.useRealTimers()
    }
  })

  it('goes on past older rows that draw nothing, which bring no scroll event of their own', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    // The four rows before the newest page take no room.
    const scroller = scrollerOver({ px: 2_000 }, () => (oldestDrawn() >= 66 ? 0 : 100))
    try {
      act(() => { view = create(render(rows), { createNodeMock: (element) => (element.props.onScroll === undefined ? null : scroller) }) })
      act(() => { vi.advanceTimersByTime(100) })
      const scroll = () => act(() => view.root.find((node) => node.props.onScroll !== undefined).props.onScroll())
      scroll()
      scroller.scrollTop = 0
      scroll()
      expect(oldestDrawn()).toBe(36)
      expect(scroller.scrollTop).toBe(100)
    } finally {
      vi.useRealTimers()
    }
  })

  it('grows a page that opened on a short newest stretch once older rows fill in, so there is history to scroll up into', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const above = { px: 2_000 }
    const scroller = scrollerOver(above)
    const mount = (data: Row[]) => create(render(data), { createNodeMock: (element) => (element.props.onScroll === undefined ? null : scroller) })
    try {
      // The open delivered only the newest three rows; the page pins to the first of them.
      act(() => { view = mount(rows.slice(97)) })
      act(() => { vi.advanceTimersByTime(100) })
      expect(rendered()).toContain('Message 97')
      // The rest of the thread fills in behind it: the page reaches back a whole first frame.
      act(() => view.update(render(rows)))
      expect(rendered()).toContain('Message 70')
      expect(rendered()).not.toContain('Message 69')
      // A page still short of a screen of history above the reader takes the page before it.
      above.px = 100
      act(() => view.update(render([...rows, { kind: 'pending', key: 'new', text: 'New reply', images: [], files: [], pageContexts: [] }])))
      expect(rendered()).toContain('Message 40')
      expect(rendered()).toContain('New reply')
      expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('staying at the bottom', () => {
  it('keeps the pill of waiting cards out of the room under the thread, so its leaving moves nothing', () => {
    const room = () => view.root.find((node) => typeof node.type === 'string' && node.props['data-reading-column'] !== undefined).props.className as string
    act(() => { view = create(render(rows)) })
    expect(room()).toContain('pb-[calc(var(--composer-dock,0px)+3.5rem)]')
    // A Session's own result bar never leaves, so the thread ends above it.
    act(() => view.update(<Transcript key="a" rows={rows} agents={[]} skills={[]} hasSnapshot workBarStands />))
    expect(room()).toContain('var(--work-dock,0px)')
  })

  it('follows a composer or Session bar that grew before the pin\'s own scroll event, and lets go on a scroll up', () => {
    let top = 0
    const scroller = {
      scrollHeight: 1_000,
      clientHeight: 400,
      get scrollTop() { return top },
      set scrollTop(next: number) { top = Math.max(0, Math.min(next, this.scrollHeight - this.clientHeight)) },
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
      contains: () => false,
    }
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    act(() => {
      view = create(render(rows), { createNodeMock: (element) => (element.props.onScroll === undefined ? null : scroller) })
    })
    const scroll = () => act(() => view.root.find((node) => node.props.onScroll !== undefined).props.onScroll())
    const jumpShown = () => view.root.findAll((node) => node.props['data-jump-latest'] !== undefined).length > 0
    expect(scroller.scrollTop).toBe(600)
    // The Session bar and the composer settle 60px taller, then the pin's scroll event arrives.
    scroller.scrollHeight = 1_060
    scroll()
    expect(jumpShown()).toBe(false)
    expect(scroller.scrollTop).toBe(660)
    // The reader scrolls up past the slack: the thread lets go and offers the way back.
    scroller.scrollTop = 500
    scroll()
    expect(jumpShown()).toBe(true)
    // Back at the bottom it follows again; a move up inside the slack lets go at once,
    // so a reply growing every frame cannot pull the reader back down.
    const following = () => !view.root.find((node) => node.props.onJump !== undefined && node.props.shown !== undefined).props.shown
    scroller.scrollTop = 660
    scroll()
    expect(following()).toBe(true)
    scroller.scrollTop = 640
    scroll()
    expect(following()).toBe(false)
    // Content shrinking under a pinned thread lowers the top but stays at the bottom.
    scroller.scrollTop = 660
    scroll()
    scroller.scrollHeight = 1_040
    scroller.scrollTop = 660
    scroll()
    expect(following()).toBe(true)
    // A wheel up lets go before its scroll event, which a growing reply could beat.
    const NodeLike = class { scrollTop = 0; scrollHeight = 20; clientHeight = 20; parentElement = scroller }
    vi.stubGlobal('Element', NodeLike)
    const wheel = () => act(() => view.root.find((node) => node.props.onWheel !== undefined)
      .props.onWheel({ deltaY: -10, target: new NodeLike() }))
    // One from a portal the row opened (the file viewer) leaves the thread alone.
    scroller.contains = () => false
    wheel()
    expect(following()).toBe(true)
    scroller.contains = () => true
    wheel()
    expect(following()).toBe(false)
    // Coming back part of the way does not follow yet; the bottom itself does.
    scroller.scrollTop = 600
    scroll()
    scroller.scrollTop = 620
    scroll()
    expect(following()).toBe(false)
    scroller.scrollTop = 9_999
    scroll()
    expect(following()).toBe(true)
  })
})

describe('jumping to a find match', () => {
  it('renders only a page around an old match, pages down from there, and returns to the newest page', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    try {
      const said: Row[] = Array.from({ length: 200 }, (_, index) => ({
        kind: 'event', key: `e-${index}`, event: { id: `e-${index}`, ts: index, type: 'user_message', text: `Message ${index}.`, mentions: [] },
      }))
      const find = createRef<TranscriptFind>() as { current: TranscriptFind | null }
      vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
      const firstRow = { getBoundingClientRect: () => ({ top: -600 }) }
      const scroller = { scrollHeight: 1_000, clientHeight: 400, scrollTop: 600, querySelector: () => ({ ...firstRow, firstElementChild: firstRow }), querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 400 }), contains: () => false }
      act(() => {
        view = create(<Transcript rows={said} agents={[]} skills={[]} hasSnapshot findRef={find} />, { createNodeMock: (element) => (element.props.onScroll === undefined ? null : scroller) })
      })
      act(() => { vi.advanceTimersByTime(100) })
      const has = (index: number) => rendered().includes(`Message ${index}.`)
      const button = (label: string) => view.root.findAllByType('button').find((node) => node.props.children === label)
      expect(has(170) && !has(169)).toBe(true)

      expect(find.current?.show('missing', ['message'])).toBe(false)
      let shown = false
      act(() => { shown = find.current!.show('e-20', ['message']) })
      expect(shown).toBe(true)
      // A page either side of the match, and none of the history between it and the newest page.
      expect([has(0), has(20), has(50)]).toEqual([true, true, true])
      expect([has(51), has(120), has(199)]).toEqual([false, false, false])

      act(() => button('Load later messages')!.props.onClick())
      expect([has(80), has(81)]).toEqual([true, false])

      act(() => view.root.findAll((node) => node.props['data-jump-latest'] !== undefined)[0]!.props.onClick())
      expect([has(199), has(170), has(169), has(20)]).toEqual([true, true, false, false])
      expect(button('Load later messages')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

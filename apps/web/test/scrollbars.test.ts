import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOverlayBars, installScrollbarReveal, thumbSpan } from '../src/scrollbars'

// The fade's end state, without running motion in a test with no DOM.
vi.mock('motion/react', () => ({
  animate: (thumb: { style: Record<string, string> }) => {
    thumb.style.opacity = '0'
    return { stop() {} }
  },
}))

type Fake = {
  contains(node: unknown): boolean
  closest(selector: string): unknown
}

/** A scroller, or a node inside `parent`; `field` stands for a text field. */
function node(parent?: Fake, field = false): Fake {
  const self: Fake = {
    contains: (other) => other === self || (other as { inside?: Fake }).inside === self,
    closest: () => (field ? self : null),
  }
  return Object.assign(self, { inside: parent })
}

function page() {
  const shown = new Set<Fake>()
  const listeners = new Map<string, (event: { target: unknown; key?: string }) => void>()
  let clock = 0
  const root = {
    documentElement: node(),
    body: {},
    addEventListener: (type: string, listener: (event: { target: unknown; key?: string }) => void) => void listeners.set(type, listener),
  }
  installScrollbarReveal(root, (scroller) => void shown.add(scroller), () => clock)
  return {
    root,
    shown: (scroller: Fake) => shown.has(scroller),
    fire: (type: string, event: { target: unknown; key?: string }) => listeners.get(type)?.(event),
    wait: (ms: number) => void (clock += ms),
  }
}

describe('installScrollbarReveal', () => {
  it('shows the thumb on a wheel scroll inside the scroller', () => {
    const { fire, shown } = page()
    const list = node()
    fire('wheel', { target: node(list) })
    fire('scroll', { target: list })
    expect(shown(list)).toBe(true)
  })

  it('leaves the thumb hidden for a scroll no user input caused', () => {
    const { fire, wait, shown } = page()
    const transcript = node()
    fire('wheel', { target: node(transcript) })
    wait(600)
    fire('scroll', { target: transcript })
    expect(shown(transcript)).toBe(false)
  })

  it('keeps another pane hidden while the user scrolls this one', () => {
    const { fire, shown } = page()
    const files = node()
    const transcript = node()
    fire('wheel', { target: node(files) })
    fire('scroll', { target: files })
    fire('scroll', { target: transcript })
    expect(shown(files)).toBe(true)
    expect(shown(transcript)).toBe(false)
  })

  it('ignores scroll keys typed into a text field', () => {
    const { fire, shown } = page()
    const transcript = node()
    fire('keydown', { target: node(transcript, true), key: 'ArrowDown' })
    fire('scroll', { target: transcript })
    expect(shown(transcript)).toBe(false)
    fire('keydown', { target: node(transcript), key: 'PageDown' })
    fire('scroll', { target: transcript })
    expect(shown(transcript)).toBe(true)
  })

  it('counts a press still held in the content, as a drag that selects text', () => {
    const { fire, wait, shown } = page()
    const list = node()
    fire('pointerdown', { target: node(list) })
    wait(2000)
    fire('scroll', { target: list })
    expect(shown(list)).toBe(true)
  })

  it('keeps the thumb hidden when a released click on the content precedes a scroll', () => {
    const { fire, shown } = page()
    const transcript = node()
    fire('pointerdown', { target: node(transcript) })
    fire('pointerup', { target: node(transcript) })
    fire('scroll', { target: transcript })
    expect(shown(transcript)).toBe(false)
  })

  it('sends scroll keys with nothing focused to the pane pressed last', () => {
    const { root, fire, shown } = page()
    const transcript = node()
    const files = node()
    fire('pointerdown', { target: node(transcript) })
    fire('pointerup', { target: node(transcript) })
    fire('wheel', { target: node(files) })
    fire('keydown', { target: root.body, key: 'PageDown' })
    fire('scroll', { target: transcript })
    expect(shown(transcript)).toBe(true)
  })

  it("shows the page's own thumb when the document scrolls", () => {
    const { root, fire, shown } = page()
    fire('wheel', { target: root.documentElement })
    fire('scroll', { target: root })
    expect(shown(root.documentElement)).toBe(true)
  })
})

describe('thumbSpan', () => {
  it('sizes the thumb to the visible share of the content and moves it along the track', () => {
    expect(thumbSpan(100, 100, 400, 0)).toEqual({ length: 25, offset: 0 })
    expect(thumbSpan(100, 100, 400, 300)).toEqual({ length: 25, offset: 75 })
    expect(thumbSpan(100, 100, 400, 150)).toEqual({ length: 25, offset: 37.5 })
  })

  it("keeps a long list's thumb at least 24px and clamps an overscrolled position", () => {
    expect(thumbSpan(100, 100, 10_000, 99_999)).toEqual({ length: 24, offset: 76 })
    expect(thumbSpan(100, 100, 10_000, -50)?.offset).toBe(0)
  })

  it('draws nothing when the content fits', () => {
    expect(thumbSpan(96, 100, 100, 0)).toBeNull()
  })
})

describe('createOverlayBars', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function setup() {
    const appended: { style: Record<string, string>; isConnected: boolean }[] = []
    const doc = {
      scrollingElement: null,
      createElement: () => ({ style: {}, isConnected: false, setAttribute() {} }),
      body: { append: (thumb: (typeof appended)[number]) => void appended.push(Object.assign(thumb, { isConnected: true })) },
    }
    const list = {
      matches: () => false,
      getBoundingClientRect: () => ({ left: 100, top: 50 }),
      clientLeft: 0, clientTop: 0, clientWidth: 300, clientHeight: 204,
      scrollWidth: 300, scrollHeight: 800, scrollLeft: 0, scrollTop: 0,
    }
    return { show: createOverlayBars(doc as unknown as Document), list, appended }
  }

  it('floats a vertical thumb over the right edge and hides it a second after the last scroll', () => {
    const { show, list, appended } = setup()
    show(list as unknown as Element)
    expect(appended).toHaveLength(1)
    const [thumb] = appended
    expect(thumb?.style).toEqual({ transform: 'translate(392px, 52px)', width: '6px', height: '51px', opacity: '1' })
    vi.advanceTimersByTime(900)
    show(list as unknown as Element)
    vi.advanceTimersByTime(900)
    expect(thumb?.style.opacity).toBe('1')
    vi.advanceTimersByTime(100)
    expect(thumb?.style.opacity).toBe('0')
  })

  it('draws nothing for a strip marked scrollbar-hidden', () => {
    const { show, list, appended } = setup()
    show({ ...list, matches: () => true } as unknown as Element)
    expect(appended).toHaveLength(0)
  })
})

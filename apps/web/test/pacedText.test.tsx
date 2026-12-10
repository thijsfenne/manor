// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PACE_COMMIT_MS, createTextPacer, usePacedText } from '../src/pacedText'

const FRAME_MS = 1000 / 60

/**
 * Feeds `arrivals` (time in ms, total length) to a pacer frame by frame, as the hook does:
 * frames only run while something is left to reveal. Returns the length shown at each frame.
 */
function play(arrivals: [number, number][], untilMs: number) {
  const pacer = createTextPacer()
  const shown: number[] = []
  let next = 0
  let target = 0
  let length = 0
  for (let now = 0; now <= untilMs; now += FRAME_MS) {
    while (next < arrivals.length && arrivals[next]![0] <= now) {
      target = arrivals[next]![1]
      pacer.receive(target, arrivals[next]![0])
      next += 1
    }
    if (length < target) length = pacer.advance(now)
    shown.push(length)
  }
  return shown
}

/** `size` characters every `everyMs`, from the first frame. */
const bursts = (size: number, everyMs: number, untilMs: number): [number, number][] =>
  Array.from({ length: Math.floor(untilMs / everyMs) + 1 }, (_, index) => [index * everyMs, (index + 1) * size])

describe('pacing a bursty stream', () => {
  it('reveals regular bursts as an even flow, without stalls', () => {
    // 120 characters every 300 ms: 400 per second, arriving in visible lumps.
    const shown = play(bursts(120, 300, 8_000), 8_000)
    // Once the rate is learned, the second half of the stream.
    const steps = shown.slice(240, 480).map((length, index, all) => (index === 0 ? undefined : length - all[index - 1]!)).slice(1) as number[]
    const perFrame = 400 / 60
    expect(Math.min(...steps)).toBeGreaterThan(0)
    expect(Math.max(...steps)).toBeLessThanOrEqual(Math.ceil(perFrame * 1.5))
    // The raw stream would jump 120 characters in one frame.
    expect(Math.max(...steps)).toBeLessThan(120 / 4)
  })

  it('catches up quickly when a large burst lands, so the lag does not grow', () => {
    const arrivals: [number, number][] = [...bursts(40, 100, 2_000), [2_050, 840 + 3_000]]
    const shown = play(arrivals, 6_000)
    const at = (ms: number) => shown[Math.round(ms / FRAME_MS)]!
    // Three thousand characters at the steady 400 per second would take 7.5 s; it is nearly drained in 2.
    expect(3_840 - at(4_050)).toBeLessThan(150)
    expect(shown.at(-1)).toBe(3_840)
  })

  it('keeps a bounded lag over a long, jittery stream', () => {
    let total = 0
    const arrivals: [number, number][] = []
    for (let now = 0; now < 20_000; now += 40 + ((now * 7) % 90)) {
      total += 10 + ((now * 13) % 70)
      arrivals.push([now, total])
    }
    const shown = play(arrivals, 20_000)
    const lagAt = (ms: number) => {
      const arrived = arrivals.filter(([time]) => time <= ms).at(-1)![1]
      return arrived - shown[Math.round(ms / FRAME_MS)]!
    }
    const late = [5_000, 10_000, 15_000, 19_900].map(lagAt)
    expect(Math.max(...late)).toBeLessThan(lagAt(5_000) + 400)
    expect(Math.max(...late)).toBeLessThan(1_000)
  })

  it('paces a burst that follows an idle stretch instead of showing it in one frame', () => {
    const shown = play([[0, 40], [3_000, 340]], 5_000)
    const at = (ms: number) => shown[Math.round(ms / FRAME_MS)]!
    expect(at(2_000)).toBe(40)
    expect(at(3_000 + FRAME_MS * 2)).toBeLessThan(80)
    expect(shown.at(-1)).toBe(340)
  })
})

const frames = new Map<number, (now: number) => void>()
let frameId = 0
let clock = 0
/** One screen frame: the timers that came due, then the frames they asked for. */
const tick = (count = 1) => {
  for (let index = 0; index < count; index += 1) {
    clock += FRAME_MS
    act(() => {
      vi.advanceTimersByTime(FRAME_MS)
      const run = [...frames.values()]
      frames.clear()
      run.forEach((frame) => frame(clock))
    })
  }
}

let reduced = false
vi.mock('motion/react', () => ({ useReducedMotion: () => reduced }))

function Shown({ text, live }: { text: string; live: boolean }) {
  return <>{usePacedText(text, live)}</>
}

let view: ReactTestRenderer
const shownText = () => (view.toJSON() as string | null) ?? ''
const render = (text: string, live: boolean) => <Shown text={text} live={live} />

describe('the paced reply on screen', () => {
  afterEach(() => {
    act(() => view?.unmount())
    vi.unstubAllGlobals()
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
    frames.clear()
    reduced = false
  })
  const stubClock = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('requestAnimationFrame', (run: (now: number) => void) => {
      frames.set(++frameId, run)
      return frameId
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.stubGlobal('performance', { now: () => clock })
  }
  const nothingScheduled = () => frames.size === 0 && vi.getTimerCount() === 0
  const opening = 'Hello '
  const burst = `${opening}${'word '.repeat(60)}`

  it('shows what is there on mount, reveals a later burst over several frames, and shows it all once the turn ends', () => {
    stubClock()
    act(() => { view = create(render(opening, true)) })
    expect(shownText()).toBe(opening)
    act(() => view.update(render(burst, true)))
    expect(shownText()).toBe(opening)
    tick(6)
    const partway = shownText()
    expect(partway.length).toBeGreaterThan(opening.length)
    expect(partway.length).toBeLessThan(burst.length)
    act(() => view.update(render(burst, false)))
    expect(shownText()).toBe(burst)
  })

  it('steps at most once per PACE_COMMIT_MS while deltas keep arriving, and schedules nothing once it has caught up', () => {
    stubClock()
    act(() => { view = create(render(opening, true)) })
    const ticks = 30
    let steps = 0
    let last = shownText()
    for (let index = 1; index <= ticks; index += 1) {
      act(() => view.update(render(burst.slice(0, opening.length + index * 10), true)))
      tick()
      if (shownText() !== last) steps += 1
      last = shownText()
    }
    // A step on every frame would be 30 of them.
    expect(steps).toBeGreaterThan(5)
    expect(steps).toBeLessThanOrEqual(Math.ceil((ticks * FRAME_MS) / PACE_COMMIT_MS) + 1)
    tick(120)
    expect(shownText()).toBe(burst)
    expect(nothingScheduled()).toBe(true)
  })

  it('holds the reveal in a hidden window and lands on the whole text when it is back', () => {
    stubClock()
    act(() => { view = create(render(opening, true)) })
    act(() => view.update(render(burst.slice(0, 40), true)))
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    // Hidden: nothing is scheduled, and what arrives meanwhile is not drawn.
    act(() => view.update(render(burst, true)))
    tick(120)
    expect(shownText()).toBe(opening)
    expect(nothingScheduled()).toBe(true)
    // Back: the whole text at once, with no replay of what arrived while it was away.
    Reflect.deleteProperty(document, 'visibilityState')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(shownText()).toBe(burst)
  })

  it('leaves nothing scheduled after it unmounts mid-reveal', () => {
    stubClock()
    act(() => { view = create(render(opening, true)) })
    act(() => view.update(render(burst, true)))
    tick(3)
    act(() => view.unmount())
    expect(nothingScheduled()).toBe(true)
  })

  it('appends at once for a reader who asked for reduced motion', () => {
    stubClock()
    reduced = true
    act(() => { view = create(render(opening, true)) })
    act(() => view.update(render(burst, true)))
    expect(shownText()).toBe(burst)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameQueue, framesWithDeadline, type FrameScheduler } from './frameQueue'

/** An animation clock that only ticks when the test says so, as a hidden window's does not. */
function manualFrames() {
  const waiting = new Map<number, () => void>()
  let next = 1
  const scheduler: FrameScheduler = {
    request: (run) => {
      const handle = next++
      waiting.set(handle, run)
      return handle
    },
    cancel: (handle) => { waiting.delete(handle) },
  }
  const tick = () => {
    const runs = [...waiting.values()]
    waiting.clear()
    for (const run of runs) run()
  }
  return { scheduler, tick, waiting }
}

describe('frames with a deadline', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('applies a batch after the deadline when no frame comes, once', () => {
    const frames = manualFrames()
    const applied: number[][] = []
    const queue = createFrameQueue<number>((batch) => applied.push(batch), framesWithDeadline(frames.scheduler, 1_000, () => true))
    queue.push(1)
    queue.push(2)
    vi.advanceTimersByTime(999)
    expect(applied).toEqual([])
    vi.advanceTimersByTime(1)
    expect(applied).toEqual([[1, 2]])
    // The frame that was asked for is cancelled, so a late one applies nothing twice.
    expect(frames.waiting.size).toBe(0)
    queue.push(3)
    vi.advanceTimersByTime(1_000)
    expect(applied).toEqual([[1, 2], [3]])
  })

  it('lets a frame that does come win, and leaves no timer behind', () => {
    const frames = manualFrames()
    const applied: number[][] = []
    const queue = createFrameQueue<number>((batch) => applied.push(batch), framesWithDeadline(frames.scheduler, 1_000, () => true))
    queue.push(1)
    frames.tick()
    expect(applied).toEqual([[1]])
    expect(vi.getTimerCount()).toBe(0)
    queue.push(2)
    queue.flush()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits on frames alone while nothing outside the window wants the state', () => {
    const frames = manualFrames()
    const applied: number[][] = []
    const queue = createFrameQueue<number>((batch) => applied.push(batch), framesWithDeadline(frames.scheduler, 1_000, () => false))
    queue.push(1)
    vi.advanceTimersByTime(60_000)
    expect(applied).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    frames.tick()
    expect(applied).toEqual([[1]])
  })
})

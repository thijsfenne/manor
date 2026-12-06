// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachTimeReveal, nextPull, revealOffset, TIME_REVEAL_WIDTH } from './timeReveal'

const wheel = (deltaX: number, deltaY = 0, ctrlKey = false) =>
  new WheelEvent('wheel', { deltaX, deltaY, ctrlKey, bubbles: true, cancelable: true })

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('the DM time reveal', () => {
  it('follows the swipe 1:1 up to the time column and gives a fifth past it', () => {
    expect(revealOffset(-10)).toBe(0)
    expect(revealOffset(30)).toBe(30)
    expect(revealOffset(TIME_REVEAL_WIDTH + 50)).toBe(TIME_REVEAL_WIDTH + 10)
  })

  it('takes only a clearly sideways wheel, never a scroll or a pinch, and never pulls past rest', () => {
    expect(nextPull(0, { deltaX: 12, deltaY: 3, ctrlKey: false })).toBe(12)
    expect(nextPull(0, { deltaX: 4, deltaY: 9, ctrlKey: false })).toBeNull()
    expect(nextPull(0, { deltaX: 12, deltaY: 0, ctrlKey: true })).toBeNull()
    expect(nextPull(5, { deltaX: -20, deltaY: 0, ctrlKey: false })).toBe(0)
    expect(nextPull(0, { deltaX: 1000, deltaY: 0, ctrlKey: false })).toBe(TIME_REVEAL_WIDTH * 2)
  })

  it('holds the times out while the wheel moves, keeps it from the browser, and eases back once it goes idle', () => {
    vi.useFakeTimers()
    const stage = document.createElement('div')
    const column = document.createElement('div')
    const bubble = document.createElement('div')
    column.append(bubble)
    stage.append(column)
    document.body.append(stage)
    const detach = attachTimeReveal(stage, column)

    const sideways = wheel(30)
    bubble.dispatchEvent(sideways)
    expect(sideways.defaultPrevented).toBe(true)
    expect(column.style.getPropertyValue('--time-reveal-x')).toBe('30px')
    expect(column.dataset.timeReveal).toBe('held')

    // A vertical scroll mid-swipe is left to the scroller and moves nothing.
    const down = wheel(0, 40)
    bubble.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
    expect(column.style.getPropertyValue('--time-reveal-x')).toBe('30px')

    vi.advanceTimersByTime(200)
    expect(column.style.getPropertyValue('--time-reveal-x')).toBe('0px')
    expect(column.style.getPropertyValue('--time-reveal-o')).toBe('0')
    expect(column.dataset.timeReveal).toBe('idle')
    vi.advanceTimersByTime(400)
    expect(column.dataset.timeReveal).toBeUndefined()

    detach()
    const after = wheel(30)
    bubble.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })
})

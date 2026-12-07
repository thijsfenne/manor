import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { StageBackdrop } from '../src/components/StageBackdrop'

const window = vi.hoisted(() => ({ reduce: false, shown: true, focused: true }))
const glow = vi.hoisted(() => ({ draw: vi.fn(), dispose: vi.fn() }))

vi.mock('motion/react', () => ({ useReducedMotion: () => window.reduce, motion: { canvas: 'canvas' } }))
vi.mock('../src/windowShown', () => ({ useWindowShown: () => window.shown, useWindowFocused: () => window.focused }))
vi.mock('../src/ditherGlow', () => ({ createDitherGlow: () => glow }))

afterEach(() => {
  Object.assign(window, { reduce: false, shown: true, focused: true })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const drawsInASecond = (): number => {
  glow.draw.mockClear()
  act(() => { vi.advanceTimersByTime(1000) })
  return glow.draw.mock.calls.length
}

it('draws one still frame and moves only while the window is shown, focused and motion is wanted', () => {
  vi.useFakeTimers()
  const observer = class { observe() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', observer)
  vi.stubGlobal('IntersectionObserver', observer)
  window.reduce = true
  let stage!: ReactTestRenderer
  const render = () => <StageBackdrop theme="dark" tint="#388B83" />
  act(() => { stage = create(render(), { createNodeMock: () => ({}) }) })
  expect(glow.draw).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(1000) })
  expect(glow.draw).toHaveBeenCalledTimes(1)
  expect(drawsInASecond()).toBe(0)

  for (const rest of [{ reduce: true }, { shown: false }, { focused: false }]) {
    Object.assign(window, { reduce: false, shown: true, focused: true })
    act(() => { stage.update(render()) })
    expect(drawsInASecond()).toBeGreaterThan(10)
    Object.assign(window, rest)
    act(() => { stage.update(render()) })
    expect(drawsInASecond()).toBe(0)
  }
  act(() => { stage.unmount() })
  expect(glow.dispose).toHaveBeenCalledTimes(1)
})

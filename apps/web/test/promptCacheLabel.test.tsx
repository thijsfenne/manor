// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PromptCacheLabel } from '../src/components/ContextRing'

const MIN = 60_000

describe('PromptCacheLabel', () => {
  afterEach(() => vi.useRealTimers())

  it('counts down minute by minute to cold, also from an exact minute boundary', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    // Mounted exactly three minutes before expiry, so every tick lands on a boundary.
    let label!: ReactTestRenderer
    act(() => { label = create(<PromptCacheLabel usedAt={-2 * MIN} ttlMs={5 * MIN} />) })
    const text = () => label.root.findByType('span').children.join('')
    expect(text()).toBe('Cache warm, 3 min')
    act(() => { vi.advanceTimersByTime(MIN) })
    expect(text()).toBe('Cache warm, 2 min')
    act(() => { vi.advanceTimersByTime(MIN) })
    expect(text()).toBe('Cache warm, 1 min')
    act(() => { vi.advanceTimersByTime(MIN) })
    expect(text()).toBe('Cache cold')
    expect(vi.getTimerCount()).toBe(0)
  })
})

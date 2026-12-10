import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPageSizer,
  deliveredPageUrl,
  deliveredPageWidth,
  isDeliveredPage,
  readPageLink,
  readPageSize,
  type PageSize,
} from './deliveredPage'

const size = (height: number, width = 800): PageSize => ({ height, width, viewport: width })

describe('a delivered page', () => {
  it('is an HTML file the server serves', () => {
    expect(isDeliveredPage({ mime: 'text/html', src: '/media/a' })).toBe(true)
    expect(isDeliveredPage({ mime: 'text/html', src: undefined })).toBe(false)
    expect(isDeliveredPage({ mime: 'image/svg+xml', src: '/media/a' })).toBe(false)
  })

  it('lays a mockup out at its screen width and a visual answer at the column', () => {
    expect(deliveredPageWidth('desktop')).toBe(1280)
    expect(deliveredPageWidth('phone')).toBe(390)
    expect(deliveredPageWidth(undefined)).toBeUndefined()
  })

  it('asks for the themed view, embedded on request, keeping a query it already has', () => {
    expect(deliveredPageUrl('/media/c/e/f0', 'dark')).toBe('/media/c/e/f0?view=1&theme=dark')
    expect(deliveredPageUrl('/media/c/e/f0', 'light', { embed: true })).toBe('/media/c/e/f0?view=1&theme=light&embed=1')
    expect(deliveredPageUrl('/media/c/e/f0?sig=abc', 'light')).toBe('/media/c/e/f0?sig=abc&view=1&theme=light')
    expect(deliveredPageUrl('/media/c/e/f0?sig=abc', 'dark', { embed: true })).toBe('/media/c/e/f0?sig=abc&view=1&theme=dark&embed=1')
    expect(deliveredPageUrl('/media/c/e/f0', 'dark', { embed: false })).toBe('/media/c/e/f0?view=1&theme=dark')
  })

  it('reads a size report, rounded up, and refuses anything out of bounds', () => {
    expect(readPageSize({ type: 'manor:size', height: 300.2, width: 799.5, viewport: 800 })).toEqual({ height: 301, width: 800, viewport: 800 })
    expect(readPageSize({ type: 'manor:size', height: 50_000, width: 20_000, viewport: 20_000 })).toEqual({ height: 50_000, width: 20_000, viewport: 20_000 })
    expect(readPageSize({ type: 'manor:size', height: 50_001, width: 800, viewport: 800 })).toBeUndefined()
    expect(readPageSize({ type: 'manor:size', height: 300, width: 20_001, viewport: 800 })).toBeUndefined()
    expect(readPageSize({ type: 'manor:size', height: 0, width: 800, viewport: 800 })).toBeUndefined()
    expect(readPageSize({ type: 'manor:size', height: Number.POSITIVE_INFINITY, width: 800, viewport: 800 })).toBeUndefined()
    expect(readPageSize({ type: 'manor:size', height: '300', width: 800, viewport: 800 })).toBeUndefined()
    expect(readPageSize({ type: 'manor:open', height: 300, width: 800, viewport: 800 })).toBeUndefined()
    expect(readPageSize(null)).toBeUndefined()
    expect(readPageSize('manor:size')).toBeUndefined()
  })

  it('reads an absolute http, https or mailto link and nothing else', () => {
    const link = (url: unknown) => readPageLink({ type: 'manor:open', url })
    expect(link('https://example.com/x?y=1')).toBe('https://example.com/x?y=1')
    expect(link('http://example.com')).toBe('http://example.com/')
    expect(link('mailto:someone@example.com')).toBe('mailto:someone@example.com')
    expect(link('javascript:alert(1)')).toBeUndefined()
    expect(link('file:///etc/hosts')).toBeUndefined()
    expect(link('/media/other')).toBeUndefined()
    expect(link('example.com')).toBeUndefined()
    expect(link('https://')).toBeUndefined()
    expect(link(42)).toBeUndefined()
    expect(readPageLink({ type: 'manor:size', url: 'https://example.com' })).toBeUndefined()
    expect(readPageLink({ type: 'manor:open' })).toBeUndefined()
    expect(readPageLink(null)).toBeUndefined()
  })
})

describe('sizing a frame to its page', () => {
  afterEach(() => vi.useRealTimers())

  /** A frame that grows to every size it shows, the way the chat's frame does. */
  const frame = () => {
    const applied: number[] = []
    const sizer = createPageSizer((value) => applied.push(value.height))
    const report = (height: number) => sizer.receive(size(height), applied.at(-1) ?? 240)
    return { applied, sizer, report }
  }

  it('shows the first report and every shrink', () => {
    const { applied, report } = frame()
    report(500)
    report(300)
    report(300)
    expect(applied).toEqual([500, 300, 300])
  })

  it('freezes a page that grows with its frame once the probe finds it stopped', () => {
    vi.useFakeTimers()
    const { applied, report } = frame()
    report(100)
    for (let height = 200; height <= 700; height += 100) report(height)
    expect(applied).toEqual([100, 200, 300, 400, 500, 600, 700])
    // The seventh growth in a row starts the probe and is held back for it.
    report(800)
    expect(applied.at(-1)).toBe(700)
    // Reports up to the trigger change nothing while the probe runs.
    report(800)
    report(750)
    expect(applied.at(-1)).toBe(700)
    vi.advanceTimersByTime(400)
    expect(applied.at(-1)).toBe(800)
    // Frozen: a further growth keeps the held height, a shrink still applies.
    report(1000)
    expect(applied.at(-1)).toBe(800)
    report(600)
    expect(applied.at(-1)).toBe(600)
  })

  it('keeps growing a page whose content grows on during the probe', () => {
    vi.useFakeTimers()
    const { applied, report } = frame()
    for (let height = 100; height <= 800; height += 100) report(height)
    expect(applied.at(-1)).toBe(700)
    report(1200)
    expect(applied.at(-1)).toBe(1200)
    vi.advanceTimersByTime(1000)
    report(1300)
    expect(applied.at(-1)).toBe(1300)
  })

  it('counts only growth that fills the frame it was given', () => {
    const applied: number[] = []
    const sizer = createPageSizer((value) => applied.push(value.height))
    sizer.receive(size(100), 240)
    // The frame has not caught up with the shown height, so these are not a loop.
    for (let height = 200; height <= 1500; height += 100) sizer.receive(size(height), 50)
    expect(applied.at(-1)).toBe(1500)
  })

  it('lets a new page load grow again after a freeze', () => {
    vi.useFakeTimers()
    const { applied, sizer, report } = frame()
    for (let height = 100; height <= 800; height += 100) report(height)
    vi.advanceTimersByTime(400)
    report(1000)
    expect(applied.at(-1)).toBe(800)
    sizer.reset()
    report(1000)
    expect(applied.at(-1)).toBe(1000)
  })

  it('drops a pending probe on dispose', () => {
    vi.useFakeTimers()
    const { applied, sizer, report } = frame()
    for (let height = 100; height <= 800; height += 100) report(height)
    sizer.dispose()
    vi.advanceTimersByTime(1000)
    expect(applied.at(-1)).toBe(700)
  })
})

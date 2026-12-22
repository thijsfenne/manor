// @vitest-environment jsdom
import { act, Profiler } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { edgeMask, ScrollFade } from '../src/components/ui/ScrollFade'

/** How opaque the content is at each edge, in percent, read back from the mask. */
const edges = (mask: string) => [...mask.matchAll(/color-mix\(in srgb, black ([\d.]+)%, transparent\)/g)].map((match) => Number(match[1]))

/** The mask as jsdom writes it back, which is not letter for letter what was set. */
const written = (mask: string) => {
  const box = document.createElement('div')
  box.style.maskImage = mask
  return box.style.maskImage
}

describe('edgeMask', () => {
  it('has no mask while nothing is hidden, sub-pixel leftovers included', () => {
    expect(edgeMask(0, 0)).toBe('none')
    expect(edgeMask(0, -0.6)).toBe('none')
  })

  it('fades only the side that hides something', () => {
    expect(edges(edgeMask(0, 300))).toEqual([100, 0])
    expect(edges(edgeMask(300, 0))).toEqual([0, 100])
    expect(edges(edgeMask(300, 300))).toEqual([0, 0])
  })

  it('runs down the list on the vertical axis', () => {
    expect(edgeMask(0, 300, 'y')).toContain('to bottom')
    expect(edges(edgeMask(0, 300, 'y'))).toEqual([100, 0])
  })

  it('ramps up with the distance scrolled', () => {
    expect(edges(edgeMask(7, 300))).toEqual([75, 0])
    expect(edges(edgeMask(14, 300))).toEqual([50, 0])
    expect(edges(edgeMask(300, 14))).toEqual([0, 50])
  })
})

describe('ScrollFade', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('masks the scroller itself on scroll, without a render and without a painted edge', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(500)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const rendered = vi.fn()
    await act(async () => root.render(
      <Profiler id="fade" onRender={rendered}><ScrollFade label="Tabs"><p>Wide</p></ScrollFade></Profiler>,
    ))
    const scroller = host.querySelector<HTMLElement>('[aria-label="Tabs"]')!
    expect(scroller.style.maskImage).toContain('linear-gradient')
    expect(scroller.style.maskImage).toBe(written(edgeMask(0, 299)))
    expect(host.querySelectorAll('[aria-hidden]')).toHaveLength(0)

    rendered.mockClear()
    for (const [scrollLeft, expected] of [[14, edgeMask(14, 285)], [150, edgeMask(150, 149)], [300, edgeMask(300, 0)]] as const) {
      await act(async () => {
        scroller.scrollLeft = scrollLeft
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
      })
      expect(scroller.style.maskImage).toBe(written(expected))
    }
    expect(rendered).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})

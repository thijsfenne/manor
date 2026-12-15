// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { Blobatar } from '@manor/blobatar/react'
import { BLOB_FACE_TRAITS, BLOB_SHAPES } from '@manor/client-runtime/blob-shapes'
import { inside } from '@manor/client-runtime/busy-face'
import { outlinePoints } from '@manor/client-runtime/face-gesture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROOM, spaceOf, startGaze, within } from './faceGaze'

type Point = readonly [number, number]

const drawnMarkup = new Map<string, string>()

/** A face as the page draws it. */
function draw(shape: string, finish: 'clay' | 'flat' | 'fluffy', size: number) {
  const key = `${shape}:${finish}:${size}`
  let html = drawnMarkup.get(key)
  if (html === undefined) {
    html = renderToStaticMarkup(
      <Blobatar name="Manor" hue={200} tone={0.7} animate="always" size={size} shape={shape} traits={BLOB_FACE_TRAITS} {...(finish === 'flat' ? {} : { shading: finish })} />,
    )
    drawnMarkup.set(key, html)
  }
  const host = document.createElement('span')
  host.innerHTML = html
  return host
}

/** Every point both eyes are drawn through, the layers of their finish included. */
const eyePoints = (host: Element) => outlinePoints([...host.querySelectorAll('.mo-eye path')].map((path) => path.getAttribute('d') ?? ''), [])

function nearOutline(outline: readonly Point[], [x, y]: Point) {
  return outline.some(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length]!
    const [ex, ey] = [bx - ax, by - ay]
    const length = ex * ex + ey * ey
    const u = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / length))
    return (x - ax - u * ex) ** 2 + (y - ay - u * ey) ** 2 <= (ROOM + 1e-6) ** 2
  })
}

describe('how far the eyes can go', () => {
  const extraVariants = new Set(['round', 'triangle', 'clover'])

  it.each(BLOB_SHAPES)('takes both eyes up to the edge of the $id in every direction, and never past it', ({ id }) => {
    const variants: ReadonlyArray<readonly ['clay' | 'flat' | 'fluffy', number]> = extraVariants.has(id)
      ? [['clay', 32], ['clay', 20], ['fluffy', 32], ['flat', 32]]
      : [['clay', 32]]
    for (const [finish, size] of variants) {
      const host = draw(id, finish, size)
      const space = spaceOf(host)
      if (space === null) throw new Error(`no room for the eyes of a ${finish} ${id}`)
      const core = space.shapes[0]!
      const eyes = eyePoints(host)
      expect(eyes.every((point) => inside(core, point)), `${finish} ${id}`).toBe(true)
      for (const [dx, dy] of space.reach) {
        const moved = (share: number) => eyes.map(([x, y]): Point => [x + dx * share, y + dy * share])
        for (const share of [0.5, 0.99]) expect(moved(share).every((point) => inside(core, point)), `${finish} ${id}`).toBe(true)
        expect(moved(1).some((point) => nearOutline(core, point)), `${finish} ${id}`).toBe(true)
      }
    }
  })

  it('crosses most of a round face', () => {
    const { reach } = spaceOf(draw('round', 'clay', 32))!
    expect(Math.max(...reach.map(([x]) => x))).toBeGreaterThan(14)
    expect(Math.min(...reach.map(([x]) => x))).toBeLessThan(-14)
    expect(Math.max(...reach.map(([, y]) => y))).toBeGreaterThan(25)
    expect(Math.min(...reach.map(([, y]) => y))).toBeLessThan(-10)
  })

  it('looks straight at a place it can reach and at the nearest one otherwise', () => {
    const square: Point[] = [[-10, -10], [10, -10], [10, 10], [-10, 10]]
    expect(within(square, [3, -4])).toEqual([3, -4])
    expect(within(square, [40, 5])).toEqual([10, 5])
    expect(within(square, [40, -40])).toEqual([10, -10])
  })
})

describe('a resting face and the mouse', () => {
  let stops: Array<() => void> = []

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => Number(window.setTimeout(() => run(Date.now()), 16)))
  })

  afterEach(() => {
    for (const stop of stops) stop()
    stops = []
    vi.advanceTimersByTime(3000)
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  /** A face on the page at a place of its own, free to look. */
  function place(left: number, { shape = 'round', size = 32, parent = document.body as Element } = {}) {
    const host = draw(shape, 'clay', size)
    parent.append(host)
    host.getBoundingClientRect = () => ({ left, top: 100, width: size, height: size, right: left + size, bottom: 100 + size }) as DOMRect
    host.getAnimations = () => []
    const away = vi.fn()
    const stop = startGaze(host, away)!
    stops.push(stop)
    return { host, away, stop }
  }

  const move = (x: number, y: number, pointerType = 'mouse') => {
    window.dispatchEvent(Object.assign(new MouseEvent('pointermove', { clientX: x, clientY: y }), { pointerType }))
  }
  const drawnAt = (host: Element) => host.querySelector<SVGGElement>('.mo-eyes')!.style.getPropertyValue('translate')
  const eyesAt = (host: Element): Point => {
    const [x = 0, y = 0] = drawnAt(host).split(' ').filter(Boolean).map(Number.parseFloat)
    return [x, y]
  }

  it('looks after a short pause, goes far, and then rests without asking for frames', () => {
    const { host, away } = place(100)
    move(130, 116)
    vi.advanceTimersByTime(90)
    expect(drawnAt(host)).toBe('')
    vi.advanceTimersByTime(1500)
    expect(eyesAt(host)[0]).toBeGreaterThan(12)
    expect(away).toHaveBeenLastCalledWith(true)
    expect(vi.getTimerCount()).toBe(0)
    move(102, 116)
    vi.advanceTimersByTime(1500)
    expect(eyesAt(host)[0]).toBeLessThan(-12)
  })

  it('eases home when the mouse leaves and leaves nothing behind', () => {
    const { host, away } = place(100)
    move(130, 116)
    vi.advanceTimersByTime(1500)
    const far = eyesAt(host)[0]
    move(400, 400)
    vi.advanceTimersByTime(130)
    expect(eyesAt(host)[0]).toBeGreaterThan(0)
    expect(eyesAt(host)[0]).toBeLessThan(far)
    expect(away).toHaveBeenLastCalledWith(true)
    vi.advanceTimersByTime(2000)
    expect(drawnAt(host)).toBe('')
    expect(away).toHaveBeenLastCalledWith(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('turns only the nearest face, and none once the mouse is too far off', () => {
    const [first, second] = [place(100), place(140)]
    move(133, 116)
    vi.advanceTimersByTime(1000)
    expect(eyesAt(first.host)[0]).toBeGreaterThan(5)
    expect(drawnAt(second.host)).toBe('')
    // Near the second one now: the first goes home while the second looks back.
    move(141, 116)
    vi.advanceTimersByTime(2000)
    expect(drawnAt(first.host)).toBe('')
    expect(eyesAt(second.host)[0]).toBeLessThan(-5)
    move(200, 116)
    vi.advanceTimersByTime(2000)
    expect(drawnAt(second.host)).toBe('')
  })

  it('ignores a mouse that only passes, and a finger', () => {
    const { host, away } = place(100)
    move(116, 116)
    vi.advanceTimersByTime(60)
    move(300, 116)
    vi.advanceTimersByTime(1000)
    move(130, 116, 'touch')
    vi.advanceTimersByTime(1000)
    expect(drawnAt(host)).toBe('')
    expect(away).not.toHaveBeenCalledWith(true)
  })

  it('waits for a face that is still walking home from something else', () => {
    const { host } = place(100)
    host.getAnimations = () => [{} as Animation]
    move(130, 116)
    vi.advanceTimersByTime(1000)
    expect(drawnAt(host)).toBe('')
    // A blink is no reason to wait.
    host.getAnimations = () => [{ animationName: 'mo-blink-once' } as unknown as Animation]
    vi.advanceTimersByTime(1000)
    expect(eyesAt(host)[0]).toBeGreaterThan(12)
  })

  it('leaves the faces behind an open dialog alone', () => {
    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)
    const [behind, inFront] = [place(100), place(300, { parent: modal })]
    move(130, 116)
    vi.advanceTimersByTime(1000)
    expect(drawnAt(behind.host)).toBe('')
    move(330, 116)
    vi.advanceTimersByTime(1000)
    expect(eyesAt(inFront.host)[0]).toBeGreaterThan(12)
  })

  it('keeps the eyes inside their reach on the way from one point of a star to another', () => {
    const { host } = place(100, { shape: 'star', size: 320 })
    const { reach } = spaceOf(host)!
    for (const [x, y] of [[260, 140], [370, 225], [325, 360], [195, 360], [150, 225]] as const) {
      move(x, y)
      for (let t = 0; t < 1500; t += 16) {
        vi.advanceTimersByTime(16)
        const [dx, dy] = eyesAt(host)
        expect(inside(reach, [dx * 0.99, dy * 0.99])).toBe(true)
      }
      expect(Math.hypot(...eyesAt(host))).toBeGreaterThan(2)
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('brings the eyes home when the face may no longer look, and stops listening after the last one', () => {
    const { host, away, stop } = place(100)
    move(130, 116)
    vi.advanceTimersByTime(1000)
    stop()
    // What takes over reads the eyes where they are.
    expect(eyesAt(host)[0]).toBeGreaterThan(12)
    vi.advanceTimersByTime(2000)
    expect(drawnAt(host)).toBe('')
    expect(away).toHaveBeenLastCalledWith(false)
    move(130, 116)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets go at once of a face that left the page', () => {
    const { host, stop } = place(100)
    move(130, 116)
    vi.advanceTimersByTime(200)
    stop()
    host.remove()
    vi.advanceTimersByTime(16)
    expect(vi.getTimerCount()).toBe(0)
  })
})

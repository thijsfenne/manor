// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { Blobatar } from '@manor/blobatar/react'
import { BLOB_FACE_TRAITS, BLOB_SHAPES } from '@manor/client-runtime/blob-shapes'
import { inside } from '@manor/client-runtime/busy-face'
import { outlinePoints } from '@manor/client-runtime/face-gesture'
import type { AvatarFinish } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROOM, poseOf, spaceOf, startGaze, turnFor } from './faceGaze'

type Point = readonly [number, number]

const drawnMarkup = new Map<string, string>()

/** A face as the page draws it. */
function draw(shape: string, finish: AvatarFinish, size: number) {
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
    const variants: ReadonlyArray<readonly [AvatarFinish, number]> = extraVariants.has(id)
      ? [['clay', 32], ['clay', 20], ['fluffy', 32], ['glass', 32], ['flat', 32]]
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

  it.each(BLOB_SHAPES)('keeps the leaning eyes on the $id and the head in its slot in a full turn', ({ id }) => {
    for (const finish of ['clay', 'fluffy', 'glass', 'flat'] as const) {
      const host = draw(id, finish, 32)
      const space = spaceOf(host)!
      const eyes = eyePoints(host)
      for (let i = 0; i < 48; i++) {
        const angle = (2 * Math.PI * i) / 48
        const pose = poseOf(space, [Math.cos(angle), Math.sin(angle)])
        const slope = Math.tan((pose.lean * Math.PI) / 180)
        const turned = eyes.map(([x, y]): Point => [x + pose.eyes[0] + (y - space.middle[1]) * slope, y + pose.eyes[1]])
        expect(turned.every((point) => inside(space.shapes[0]!, point)), `${finish} ${id} ${i}`).toBe(true)
        expect(space.shapes.flat().every((point) => point.every((at, axis) => at + pose.head[axis]! > 0 && at + pose.head[axis]! < 100)), `${finish} ${id} ${i}`).toBe(true)
      }
    }
  })

  it('leaves a clear part of a round face free beside eyes that look aside', () => {
    const host = draw('round', 'clay', 32)
    const space = spaceOf(host)!
    const aside = (way: -1 | 1) => Math.abs(poseOf(space, [way, 0]).eyes[0])
    const room = (way: -1 | 1) => Math.max(...space.reach.map(([x]) => x * way))
    for (const way of [-1, 1] as const) {
      expect(aside(way)).toBeGreaterThan(8)
      expect(room(way) - aside(way)).toBeGreaterThan(8)
    }
  })

  it('turns toward the mouse, further for one further off, and never past a full turn', () => {
    expect(turnFor([0, 0])).toEqual([0, 0])
    const [near, far] = [turnFor([6, -8]), turnFor([60, -80])]
    expect(near[0] / near[1]).toBeCloseTo(-0.75)
    expect(far[0] / far[1]).toBeCloseTo(-0.75)
    expect(Math.hypot(...far)).toBeGreaterThan(Math.hypot(...near))
    expect(Math.hypot(...far)).toBeLessThan(1)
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
  const styleOf = (host: Element, part: string, property: string) => host.querySelector<SVGGElement>(part)!.style.getPropertyValue(property)
  const drawnAt = (host: Element) => styleOf(host, '.mo-bob', 'translate') + styleOf(host, '.mo-eyes', 'transform')
  const numbers = (value: string) => (value.match(/-?[\d.]+/g) ?? []).map(Number)
  const headAt = (host: Element): Point => {
    const [x = 0, y = 0] = numbers(styleOf(host, '.mo-bob', 'translate'))
    return [x, y]
  }
  /** How far the pair went on the head: there and back about its own middle. */
  const eyesAt = (host: Element): Point => {
    const [x = 0, y = 0, , backX = 0, backY = 0] = numbers(styleOf(host, '.mo-eyes', 'transform'))
    return [x + backX, y + backY]
  }

  it('turns its head and eyes after a short pause, and then rests without asking for frames', () => {
    const { host, away } = place(100)
    move(130, 116)
    vi.advanceTimersByTime(90)
    expect(drawnAt(host)).toBe('')
    vi.advanceTimersByTime(1500)
    expect(eyesAt(host)[0]).toBeGreaterThan(7)
    // The head comes along, by less than the eyes do.
    expect(headAt(host)[0]).toBeGreaterThan(2)
    expect(headAt(host)[0]).toBeLessThan(eyesAt(host)[0] / 2)
    expect(away).toHaveBeenLastCalledWith(true)
    expect(vi.getTimerCount()).toBe(0)
    move(102, 116)
    vi.advanceTimersByTime(1500)
    expect(eyesAt(host)[0]).toBeLessThan(-7)
    expect(headAt(host)[0]).toBeLessThan(-2)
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
    expect(eyesAt(host)[0]).toBeGreaterThan(7)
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
    expect(eyesAt(inFront.host)[0]).toBeGreaterThan(7)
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
    expect(eyesAt(host)[0]).toBeGreaterThan(7)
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

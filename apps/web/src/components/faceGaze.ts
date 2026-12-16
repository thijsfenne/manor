import { inside, measureDrawing } from '@manor/client-runtime/busy-face'
import { outlinePoints } from '@manor/client-runtime/face-gesture'
import { useLayoutEffect, type RefObject } from 'react'
import { headParts } from './busyFace'

/**
 * A resting face that looks at the mouse, as a head that turns a little: the whole head
 * slides a touch toward the pointer, and the eyes go further and lean with the turn. They
 * stay well inside the face. Only the nearest face looks, after a short pause.
 *
 * Every face on the page shares one set of listeners. Faces are searched at
 * most every `LOOK_MS` while the mouse moves, and frames are asked for only while a pair of eyes is on
 * its way somewhere, so a mouse that rests or a page without resting faces costs nothing.
 *
 * The head moves on the library's bob group and the pair on its eye group. A blink plays
 * on the shapes inside each eye and a pose on the eyes themselves, so both go on untouched.
 */

type Point = readonly [number, number]

/** How far outside a face the mouse may be and still be looked at, in pixels. */
const RING = 18
/** How long a face has to be the nearest one before it looks, so a passing mouse turns no heads. */
const DWELL_MS = 100
/** The least time between two searches for the nearest face. */
const LOOK_MS = 30
/** How fast the eyes close in on the mouse and come home, per second: there in about a quarter of a second, home in over half of one. */
const GAZE_RATE = 18
const HOME_RATE = 8
/** How far a full turn takes the head, and the eyes on top of that, in the face's own units of a hundredth of its slot. */
const HEAD = 3.5
const EYES = 11
/** How far each eye leans in a full turn, in degrees: the top stays behind. */
const LEAN = 8
/** How far off the mouse has to be for about two thirds of a turn. Further out adds less and less. */
const NEAR = 22
/** The room the eyes keep to the edge of the core, in the face's own units; a tight face settles for less. */
export const ROOM = 1.5
const ROOMS = [ROOM, 1, 0.5, 0.2]
/** In how many directions the travel is measured, and at how many points round each eye. */
const WAYS = 48
const RIM = 24

const HOME: Point = [0, 0]
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const ways = (count: number) => Array.from({ length: count }, (_, i): Point => [Math.cos((2 * Math.PI * i) / count), Math.sin((2 * Math.PI * i) / count)])

// ── How far the eyes can go ─────────────────────────────────────────────────────────────

/** How far a point inside a closed outline travels along `way` before it meets the edge. */
function toEdge(outline: readonly Point[], [px, py]: Point, [ux, uy]: Point) {
  let least = Infinity
  // The same edge scan runs for each point of the two rims in each direction.
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!
    const b = outline[(i + 1) % outline.length]!
    const ex = b[0] - a[0]
    const ey = b[1] - a[1]
    const cross = ux * ey - uy * ex
    if (Math.abs(cross) < 1e-9) continue
    const wx = a[0] - px
    const wy = a[1] - py
    const far = (wx * ey - wy * ex) / cross
    const along = (wx * uy - wy * ux) / cross
    if (far >= 0 && far < least && along >= -1e-9 && along <= 1 + 1e-9) least = far
  }
  return least
}

/**
 * Every place the pair can be moved to with both eyes whole inside `core`, as a closed
 * outline of offsets about home. Each corner is the first stop on a straight way out, so
 * the way there is free as well. Nothing for a face whose eyes have no room at rest.
 */
export function reachOf(core: readonly Point[], eyes: ReadonlyArray<readonly Point[]>): Point[] | undefined {
  // Where each eye leaves the core first: its outermost point in each direction, finish included.
  const rim = eyes.flatMap((points) =>
    ways(RIM).map((way) => {
      const reach = ([x, y]: Point) => x * way[0] + y * way[1]
      return { way, at: points.reduce((far, point) => (reach(point) > reach(far) ? point : far)) }
    }),
  )
  for (const room of ROOMS) {
    const points = rim.map(({ way, at }): Point => [at[0] + room * way[0], at[1] + room * way[1]])
    if (!points.every((point) => inside(core, point))) continue
    return ways(WAYS).map((way): Point => {
      const far = Math.min(...points.map((point) => toEdge(core, point, way)))
      return [way[0] * far, way[1] * far]
    })
  }
  return undefined
}

/** How a face turns for a mouse that far from its eyes: the way it looks, as long as the share of a full turn it makes. */
export function turnFor([dx, dy]: Point): Point {
  const far = Math.hypot(dx, dy)
  const share = far === 0 ? 0 : (1 - Math.exp(-far / NEAR)) / far
  return [dx * share, dy * share]
}

/** An offset brought back inside straight toward home, so the eyes of a tight face go as far as they can. */
function hold(reach: readonly Point[], at: Point): Point {
  if (inside(reach, at)) return at
  const far = Math.hypot(at[0], at[1])
  if (far === 0) return HOME
  const most = Math.min(far, toEdge(reach, HOME, [at[0] / far, at[1] / far]))
  return [(at[0] / far) * most, (at[1] / far) * most]
}

/** What a face is measured by before its eyes can follow the mouse, in its own 100 unit box. */
interface Space {
  /** Every shape of the head, the core first: what the mouse is near to. */
  shapes: ReadonlyArray<readonly Point[]>
  /** The middle of the pair at rest. */
  middle: Point
  reach: readonly Point[]
}

/** Where a turn puts the head, and the eyes on it. The pair leans about its own middle, by as much as it really went sideways. */
export function poseOf({ reach }: Space, [u, v]: Point) {
  const eyes = hold(reach, [u * EYES, v * EYES])
  return { head: [u * HEAD, v * HEAD] as const, eyes, lean: (eyes[0] / EYES) * LEAN }
}

/** Measuring takes a few milliseconds and every face of one silhouette measures the same. */
const spaces = new Map<string, Space | null>()

/** Measures the face drawn in `host`, or gives nothing when there are no eyes to move. */
export function spaceOf(host: Element): Space | null {
  const body = host.querySelector<SVGGElement>('.mo-bob > g:not(.mo-eyes)')
  // A shaded eye is drawn up to three times; the plain one is the eye, the others its finish.
  const eyes = [...host.querySelectorAll('.mo-eye')].map((eye) => {
    const paths = [...eye.querySelectorAll('path')]
    const main = paths.find((path) => !path.hasAttribute('fill') && !path.hasAttribute('style')) ?? paths[0]
    return { main: main?.getAttribute('d') ?? '', all: paths.map((path) => path.getAttribute('d') ?? '') }
  })
  if (body === null || eyes.length !== 2) return null
  const parts = headParts(body)
  const key = JSON.stringify([parts, eyes])
  const known = spaces.get(key)
  if (known !== undefined) return known
  const head = measureDrawing(parts, eyes.map((eye) => eye.main))
  const reach = head && reachOf(head.core, eyes.map((eye) => outlinePoints(eye.all, [])))
  const space = head && reach
    ? {
        shapes: [head.core, ...head.extras.map((extra) => extra.from)],
        middle: [(head.eyes[0].x + head.eyes[1].x) / 2, (head.eyes[0].y + head.eyes[1].y) / 2] as const,
        reach,
      }
    : null
  if (spaces.size >= 64) spaces.clear()
  spaces.set(key, space)
  return space
}

// ── The faces on the page ───────────────────────────────────────────────────────────────

interface Gaze {
  host: HTMLElement
  /** The head with the eyes on it, and the eyes alone. */
  head: SVGGElement
  eyes: SVGGElement
  /** Whether the face may look. One that may not is only here until its eyes are home. */
  live: boolean
  /** Whether the eyes left home and are not back yet. */
  away: boolean
  /** Measured the first time the mouse comes near. */
  space?: Space | null
  /** The turn it has made, as `turnFor` gives it, and how fast that changes. */
  at: Point
  speed: Point
  onAway: (away: boolean) => void
}

const gazes = new Map<HTMLElement, Gaze>()
/** Where the mouse is in the window, if it is. */
let mouse: Point | undefined
/** The nearest face, and whether it has been that long enough to look. */
let target: Gaze | undefined
let looking = false
let search = 0
let dwell = 0
let frame = 0
let before: number | undefined

/** The mouse in a face's own units. */
const onFace = (box: DOMRect, [x, y]: Point): Point => [((x - box.left) / box.width) * 100, ((y - box.top) / box.height) * 100]

/** How far a point lies outside a head, in its own units: nothing on it. */
const outside = (shapes: Space['shapes'], at: Point) =>
  shapes.some((shape) => inside(shape, at)) ? 0 : Math.min(...shapes.flatMap((shape) => shape.map(([x, y]) => Math.hypot(x - at[0], y - at[1]))))

function nearest(at: Point): Gaze | undefined {
  let best: { gaze: Gaze; gap: number; off: number } | undefined
  let modal: Element | null | undefined
  for (const gaze of gazes.values()) {
    if (!gaze.live) continue
    const box = gaze.host.getBoundingClientRect()
    if (box.width === 0 || at[0] < box.left - RING || at[0] > box.right + RING || at[1] < box.top - RING || at[1] > box.bottom + RING) continue
    // A face behind an open dialog is out of play.
    if (modal === undefined) modal = [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? null
    if (modal !== null && !modal.contains(gaze.host)) continue
    if (gaze.space === undefined) gaze.space = spaceOf(gaze.host)
    if (gaze.space === null) continue
    const spot = onFace(box, at)
    const gap = (outside(gaze.space.shapes, spot) * box.width) / 100
    if (gap > RING) continue
    const off = (Math.hypot(spot[0] - 50, spot[1] - 50) * box.width) / 100
    if (best === undefined || gap < best.gap || (gap === best.gap && off < best.off)) best = { gaze, gap, off }
  }
  return best?.gaze
}

function turnTo(next: Gaze | undefined) {
  if (next === target) return
  window.clearTimeout(dwell)
  if (target?.away) ease()
  target = next
  looking = false
  if (next !== undefined) dwell = window.setTimeout(engage, DWELL_MS)
}

/** Whether a face is done walking home from work, a moment or a pose. A blink is the one animation it may have. */
const settled = (host: HTMLElement) => !host.hasAttribute('data-busy') && host.getAnimations({ subtree: true }).every((animation) => 'animationName' in animation)

function engage() {
  if (target === undefined) return
  if (!settled(target.host)) {
    dwell = window.setTimeout(engage, DWELL_MS)
    return
  }
  looking = true
  target.away = true
  target.onAway(true)
  ease()
}

function look() {
  search = 0
  turnTo(mouse && nearest(mouse))
}

/** The mouse or the page under it moved. */
function stir() {
  if (search === 0) search = window.setTimeout(look, LOOK_MS)
  if (looking) ease()
}

function onMove(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return
  mouse = [event.clientX, event.clientY]
  stir()
}

/** A page that scrolls by itself with no face near the mouse is left alone. */
function onScroll() {
  if (target !== undefined) stir()
}

function onLeave() {
  mouse = undefined
  turnTo(undefined)
}

function listen() {
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('scroll', onScroll, { passive: true, capture: true })
  window.addEventListener('blur', onLeave)
  document.documentElement.addEventListener('pointerleave', onLeave)
}

function unlisten() {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('scroll', onScroll, { capture: true })
  window.removeEventListener('blur', onLeave)
  document.documentElement.removeEventListener('pointerleave', onLeave)
  window.clearTimeout(search)
  search = 0
  onLeave()
}

const isLive = () => [...gazes.values()].some((gaze) => gaze.live)

// ── The face on its way ───────────────────────────────────────────────────────────────

function ease() {
  if (frame === 0) frame = requestAnimationFrame(tick)
}

function tick(now: number) {
  frame = 0
  const seconds = before === undefined ? 1 / 60 : Math.min(0.1, (now - before) / 1000)
  let moving = false
  for (const gaze of gazes.values()) if (step(gaze, seconds)) moving = true
  before = moving ? now : undefined
  if (moving) ease()
}

/** The eyes are home: nothing of the gaze is left on them, and a face that stopped looking is let go. */
function rest(gaze: Gaze) {
  gaze.away = false
  gaze.at = HOME
  gaze.speed = HOME
  gaze.head.style.removeProperty('translate')
  gaze.eyes.style.removeProperty('transform')
  for (const part of [gaze.head, gaze.eyes]) if (part.getAttribute('style') === '') part.removeAttribute('style')
  if (!gaze.live && gazes.get(gaze.host) === gaze) gazes.delete(gaze.host)
  gaze.onAway(false)
}

function draw({ head, eyes, at }: Gaze, space: Space) {
  const pose = poseOf(space, at)
  const [mx, my] = space.middle
  const px = (value: number) => `${value.toFixed(2)}px`
  head.style.setProperty('translate', `${px(pose.head[0])} ${px(pose.head[1])}`)
  eyes.style.setProperty('transform', `translate(${px(mx + pose.eyes[0])}, ${px(my + pose.eyes[1])}) skewX(${pose.lean.toFixed(2)}deg) translate(${px(-mx)}, ${px(-my)})`)
}

/** Turns one face a frame further and says whether it still has a way to go. */
function step(gaze: Gaze, seconds: number): boolean {
  if (!gaze.away) return false
  // A face that left the page, or was drawn anew, has no eyes to bring home.
  if (!gaze.eyes.isConnected || !gaze.space) {
    rest(gaze)
    return false
  }
  const { middle } = gaze.space
  const aimed = looking && gaze === target
  let goal = HOME
  if (aimed && mouse !== undefined) {
    const box = gaze.host.getBoundingClientRect()
    if (box.width > 0) {
      const spot = onFace(box, mouse)
      goal = turnFor([spot[0] - middle[0], spot[1] - middle[1]])
    }
  }
  // A spring without a bounce: it starts and lands softly, and takes a goal that moves in its stride.
  const rate = aimed ? GAZE_RATE : HOME_RATE
  const fade = Math.exp(-rate * seconds)
  const next = [0, 1].map((axis) => {
    const off = gaze.at[axis]! - goal[axis]!
    const push = gaze.speed[axis]! + rate * off
    return { at: goal[axis]! + (off + push * seconds) * fade, speed: (gaze.speed[axis]! - rate * push * seconds) * fade }
  })
  const [x, y] = [next[0]!, next[1]!]
  const there = Math.hypot(x.at - goal[0], y.at - goal[1]) < 0.005 && Math.hypot(x.speed, y.speed) < 0.05
  if (there && !aimed) {
    rest(gaze)
    return false
  }
  gaze.at = there ? goal : [x.at, y.at]
  gaze.speed = there ? HOME : [x.speed, y.speed]
  draw(gaze, gaze.space)
  return !there
}

/**
 * Lets the face in `host` look at the mouse until the returned stop is called, which
 * brings its eyes home from wherever they are. `onAway` hears when they leave and when
 * they are back.
 */
export function startGaze(host: HTMLElement, onAway: (away: boolean) => void): (() => void) | undefined {
  const head = host.querySelector<SVGGElement>('.mo-bob')
  const eyes = host.querySelector<SVGGElement>('.mo-eyes')
  if (head === null || eyes === null || still()) return undefined
  if (!isLive()) listen()
  // Eyes still on their way home turn round where they are, unless the face was drawn anew.
  const known = gazes.get(host)
  if (known !== undefined && known.eyes !== eyes) rest(known)
  const gaze: Gaze = known?.eyes === eyes ? known : { host, head, eyes, live: true, away: false, at: HOME, speed: HOME, onAway }
  gaze.live = true
  gaze.onAway = onAway
  gazes.set(host, gaze)
  return () => {
    gaze.live = false
    if (target === gaze) turnTo(undefined)
    if (!isLive()) unlisten()
    if (!gaze.away || still()) rest(gaze)
    else ease()
  }
}

/**
 * Lets the face inside `slot` look at the mouse while `active`. `face` names what it was
 * drawn from; a change there means fresh nodes. `onAway` has to keep its identity.
 */
export function useFaceGaze(slot: RefObject<HTMLElement | null>, active: boolean, face: string, onAway: (away: boolean) => void) {
  useLayoutEffect(() => {
    const host = slot.current
    if (!active || host === null) return
    return startGaze(host, onAway)
  }, [slot, active, face, onAway])
}

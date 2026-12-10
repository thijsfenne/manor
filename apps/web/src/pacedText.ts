import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import { useWindowShown } from './windowShown'

/** The slowest reveal, in characters per second, before the stream's own rate is known. */
const MIN_CPS = 90
/**
 * How far behind the stream the reveal may fall, in seconds of reading. Past it the
 * reveal speeds up to drain the backlog within about this long, so a large burst
 * never leaves a lag that keeps growing.
 */
const MAX_LAG_S = 0.8
/** How quickly the measured arrival rate follows a stream that speeds up or slows down. */
const RATE_TAU_S = 1
/** A gap this long is a pause (a tool call, a thinking stretch), not a slow stream. */
const PAUSE_S = 1
/**
 * The shortest gap between two steps of a live reveal, in milliseconds. Every step
 * parses and lays out the reply again, and one per frame kept the renderer near a full
 * core while a reply streamed. A new word fades in over 220ms (`.reveal-word-new`),
 * which hides the difference between a step on every frame and one on every second
 * frame of a 60Hz screen.
 */
export const PACE_COMMIT_MS = 30

/**
 * Turns text that arrives in bursts into an even reveal. It plays at the stream's own
 * measured rate, so regular bursts come out as a steady flow, and it speeds up when it
 * falls more than `MAX_LAG_S` behind. Times are milliseconds on one clock.
 */
export interface TextPacer {
  /** The stream now holds `length` characters. The reveal never passes it. */
  receive: (length: number, now: number) => void
  /** How many characters to show at `now`, called once per frame. */
  advance: (now: number) => number
}

export function createTextPacer(start = 0): TextPacer {
  let target = start
  let shown = start
  let rate = 0
  let lastArrival: number | undefined
  let lastFrame: number | undefined
  return {
    receive: (length, now) => {
      // Text that was rewritten rather than appended has no backlog to pace.
      if (length < target) shown = Math.min(shown, length)
      if (length > target) {
        const gap = lastArrival === undefined ? undefined : (now - lastArrival) / 1000
        if (gap !== undefined && gap < PAUSE_S) {
          const dt = Math.max(gap, 1 / 120)
          rate += ((length - target) / dt - rate) * (1 - Math.exp(-dt / RATE_TAU_S))
        }
        lastArrival = now
      }
      target = length
    },
    advance: (now) => {
      if (shown >= target) return target
      const dt = lastFrame === undefined ? 0 : Math.max(0, (now - lastFrame) / 1000)
      const speed = Math.max(MIN_CPS, rate, (target - shown) / MAX_LAG_S)
      shown = Math.min(target, shown + speed * dt)
      // Caught up: no frames run until the next burst, which starts its clock fresh
      // instead of counting the wait and landing in one frame.
      lastFrame = shown >= target ? undefined : now
      return Math.floor(shown)
    },
  }
}

/**
 * The part of a streamed reply to draw now. Only paces while `live`: a finished or
 * stopped reply, and any reader who asked for reduced motion, gets the text as it is.
 * What is there when the bubble mounts shows at once and only later text is paced, so
 * opening a chat mid-stream or a steer that moves the reply replays nothing. Every
 * driver streams small deltas, so a new message mounts with a word or two.
 */
export function usePacedText(text: string, live: boolean): string {
  const reduce = useReducedMotion() ?? false
  const shown = useWindowShown()
  const paced = live && !reduce
  const pacer = useRef<TextPacer | null>(null)
  const stepped = useRef(0)
  const [cut, setCut] = useState(text.length)
  useEffect(() => {
    // Nobody sees a hidden window, and the desktop shell keeps its frames running: the
    // reveal holds where it is, and lands on the whole text when the window is back.
    if (!paced || !shown) {
      pacer.current = null
      return
    }
    if (pacer.current === null) {
      pacer.current = createTextPacer(text.length)
      setCut(text.length)
    }
    const active = pacer.current
    active.receive(text.length, performance.now())
    let frame = 0
    const step = (now: number) => {
      const length = active.advance(now)
      stepped.current = now
      setCut(length)
      if (length < text.length) wait()
    }
    let timer: ReturnType<typeof setTimeout>
    const wait = () => {
      timer = setTimeout(() => {
        frame = requestAnimationFrame(step)
      }, Math.max(0, PACE_COMMIT_MS - (performance.now() - stepped.current)))
    }
    wait()
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
  }, [text, paced, shown])
  if (!paced) return text
  // Never between the two halves of an emoji: a lone half draws as a replacement glyph.
  const half = cut < text.length && /[\uD800-\uDBFF]/.test(text.charAt(cut - 1))
  return text.slice(0, half ? cut - 1 : cut)
}

import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'motion/react'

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
  const paced = live && !reduce
  const pacer = useRef<TextPacer | null>(null)
  const [cut, setCut] = useState(text.length)
  useEffect(() => {
    if (!paced) return
    pacer.current ??= createTextPacer(cut)
    const active = pacer.current
    active.receive(text.length, performance.now())
    let frame = requestAnimationFrame(function step(now) {
      const length = active.advance(now)
      setCut(length)
      if (length < text.length) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
    // `cut` only seeds the pacer once; the pacer owns the position after that.
  }, [text, paced])
  if (!paced) return text
  // Never between the two halves of an emoji: a lone half draws as a replacement glyph.
  const half = cut < text.length && /[\uD800-\uDBFF]/.test(text.charAt(cut - 1))
  return text.slice(0, half ? cut - 1 : cut)
}

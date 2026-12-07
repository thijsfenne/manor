import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { createDitherGlow, type DitherGlow } from '../ditherGlow'
import type { Theme } from '../useTheme'
import { useWindowFocused, useWindowShown } from '../windowShown'

/** The glow drifts slowly enough that more frames than this are not seen, only paid for. */
const FRAME_MS = 1000 / 15

const SETUP_DELAY_MS = 100

/** Dots on white read louder than the same dots on black. */
const STRENGTH: Record<Theme, number> = { dark: 1, light: 0.5 }

/**
 * The animated layer behind the new-session stage's heading and composer: a dithered glow
 * in `tint`. Fills its positioned parent and ignores the pointer. A change of mode or tint
 * starts it fresh, so it fades in like the first.
 */
export function StageBackdrop({ theme, tint }: { theme: Theme; tint: string }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden bg-bg">
      <StageGlow key={`${theme}${tint}`} theme={theme} tint={tint} />
    </div>
  )
}

function StageGlow({ theme, tint }: { theme: Theme; tint: string }) {
  const reduce = useReducedMotion() ?? false
  const canvas = useRef<HTMLCanvasElement>(null)
  const [glow, setGlow] = useState<DitherGlow | null>(null)
  const seconds = useRef(0)
  // Idle decoration rests like a resting face: only while the window has the keyboard
  // and the stage is in view.
  const [inView, setInView] = useState(true)
  const shown = useWindowShown()
  const focused = useWindowFocused()
  const paused = reduce || !shown || !focused || !inView

  // Making a WebGL context holds the page for a moment, so the stage paints first.
  useEffect(() => {
    let made: DitherGlow | null = null
    const timer = setTimeout(() => {
      if (canvas.current === null) return
      made = createDitherGlow(canvas.current, tint, STRENGTH[theme])
      setGlow(made)
    }, SETUP_DELAY_MS)
    return () => {
      clearTimeout(timer)
      made?.dispose()
    }
  }, [theme, tint])

  useEffect(() => {
    const element = canvas.current
    if (element === null || glow === null) return
    const redraw = () => glow.draw(seconds.current)
    redraw()
    // A resize clears the canvas, so it is redrawn at once, also while it rests.
    const sizes = new ResizeObserver(redraw)
    const views = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true))
    sizes.observe(element)
    views.observe(element)
    return () => {
      sizes.disconnect()
      views.disconnect()
    }
  }, [glow])

  useEffect(() => {
    if (glow === null || paused) return
    // Counts its own frames rather than the clock, so a rest never shows as a jump.
    const timer = setInterval(() => {
      seconds.current += FRAME_MS / 1000
      glow.draw(seconds.current)
    }, FRAME_MS)
    return () => clearInterval(timer)
  }, [glow, paused])

  return (
    <motion.canvas
      ref={canvas}
      className="absolute inset-x-0 top-0 h-[65%] w-full"
      initial={false}
      animate={{ opacity: glow === null ? 0 : 1 }}
      transition={reduce ? { duration: 0 } : { duration: 1.2, ease: 'easeInOut' }}
    />
  )
}

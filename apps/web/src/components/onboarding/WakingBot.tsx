import { useEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Blobatar } from '@manor/blobatar/react'
import { accentHue } from '../../accent'
import { BLOB_FACE_TRAITS, DEFAULT_BLOB_TONE } from '../../blobShapes'
import type { CastBot } from '../../persona'
import { Avatar } from '../Avatar'
import { moveInfo, useBusyFace } from '../busyFace'

const SPEED = 1.25
/** Seconds between two bots, and the moment in the move where the eyes go over the top. */
const GAP = 0.42
const OVER = 1.12 / SPEED

/**
 * One bot that wakes on its turn: the "Over the top" move with a small jump under the
 * flip. The one place a face flips for show; `wakes` is false for anyone who only comes
 * back to the step, and reduced motion opens the eyes without it.
 */
export function WakingBot({ on, wakes, turn, size, ...bot }: CastBot & { size: number; on: boolean; wakes: boolean; turn: number }) {
  const calm = useReducedMotion() === true
  const [phase, setPhase] = useState<'asleep' | 'flip' | 'awake'>(on ? 'awake' : 'asleep')
  const flips = wakes && !calm
  useEffect(() => {
    if (!on) {
      setPhase('asleep')
      return
    }
    if (!flips) {
      setPhase('awake')
      return
    }
    const start = setTimeout(() => setPhase('flip'), turn * GAP * 1000)
    const end = setTimeout(() => setPhase('awake'), (turn * GAP + moveInfo('top').seconds / SPEED + 0.5) * 1000)
    return () => {
      clearTimeout(start)
      clearTimeout(end)
    }
    // Only going from asleep to awake starts it; `flips` is read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])

  return (
    <motion.span
      data-phase={phase}
      initial={false}
      animate={{ opacity: phase === 'asleep' ? 0.5 : 1, y: phase === 'flip' ? [0, -14, 0] : 0 }}
      transition={{ opacity: { duration: 0.3 }, y: { duration: 0.5, delay: phase === 'flip' ? OVER : 0, ease: 'easeOut' } }}
    >
      {phase === 'flip' ? <Flip {...bot} size={size} /> : <Avatar key={phase} {...bot} size={size} {...(phase === 'asleep' ? { face: 'waiting' as const } : {})} />}
    </motion.span>
  )
}

function Flip({ name, color, shape, finish, size }: CastBot & { size: number }) {
  const slot = useRef<HTMLSpanElement>(null)
  useBusyFace(slot, true, { play: 'top', once: true, speed: SPEED }, name)
  const hue = accentHue(color)
  return (
    <span ref={slot} className="relative grid flex-none place-items-center" style={{ width: size, height: size }}>
      <Blobatar
        name={name}
        size={size}
        tone={DEFAULT_BLOB_TONE}
        animate="always"
        traits={{ ...BLOB_FACE_TRAITS }}
        shape={shape}
        {...(finish === 'flat' ? {} : { shading: finish })}
        {...(hue === undefined ? {} : { hue })}
      />
    </span>
  )
}

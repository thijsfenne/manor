import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { AgentConfig } from '@manor/contracts'
import { turnFace } from '@manor/client-runtime/face-activity'
import { personaOf, type Persona } from '../state'
import { dmStatus, dmStatusLabel, heldStatus, type DmWorking, type HeldStatus } from '../turnTrace'
import { INSTANT, TEXT_SWAP, TEXT_SWAP_ABOVE, TEXT_SWAP_BELOW, TEXT_SWAP_REST } from '../motion'
import { TurnHeader } from './Bubbles'
import { useNowSecond } from '../useNowSecond'
import { useFaceState } from '../useFaceState'

/**
 * A DM's one sign of life: her face and a shimmering label at the foot of the chat,
 * under the last message, from the send until her reply is whole. Finished bubbles
 * carry no face; this is the only place it appears. It leaves with the turn, whether
 * the reply landed whole or a stop or a break ended it, without a word about why.
 */
export function DmWorkingIndicator({ working, persona, agents }: {
  working: DmWorking
  persona: Persona
  agents: AgentConfig[]
}) {
  const reduce = useReducedMotion() ?? false
  const now = useNowSecond()
  const shown = useHeldLabel(dmStatusLabel(dmStatus(working, (agentId) => personaOf(agents, agentId).name), now))
  // The face says what the words say: waiting on a colleague, thinking before a turn has
  // drawn anything, and otherwise whatever her turn is doing.
  const face = useFaceState(working.kind === 'consult' ? 'waiting' : working.kind === 'turn' ? turnFace(working.turn) : 'thinking', undefined, true)
  return (
    <motion.div
      data-dm-working=""
      role="status"
      className="-mt-3"
      initial={reduce ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reduce ? INSTANT : TEXT_SWAP}
    >
      <TurnHeader
        quiet
        working
        face={face}
        name={persona.name}
        color={persona.color}
        avatar={persona.avatar}
        avatarShape={persona.avatarShape}
        avatarTone={persona.avatarTone}
        avatarFinish={persona.avatarFinish}
        status={
          <span className="relative min-w-0 truncate text-[16px] leading-tight font-medium">
            {/* Keyed by the words, so a new phase swaps in place, the way the status line does. */}
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={shown}
                className="shimmer-text"
                data-text={shown}
                initial={reduce ? false : TEXT_SWAP_BELOW}
                animate={TEXT_SWAP_REST}
                exit={reduce ? { opacity: 0 } : TEXT_SWAP_ABOVE}
                transition={reduce ? INSTANT : TEXT_SWAP}
              >
                {shown}
              </motion.span>
            </AnimatePresence>
          </span>
        }
      />
    </motion.div>
  )
}

/** The newest label, once the one on screen has had its hold (`heldStatus`). */
function useHeldLabel(label: string): string {
  const [held, setHeld] = useState<HeldStatus>(() => ({ label, since: Date.now() }))
  useEffect(() => {
    const next = heldStatus(held, label, Date.now())
    if (next.wait === 0) {
      if (next.held !== held) setHeld(next.held)
      return undefined
    }
    const timer = window.setTimeout(() => setHeld({ label, since: Date.now() }), next.wait)
    return () => window.clearTimeout(timer)
  }, [held, label])
  return held.label
}

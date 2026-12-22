import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { motion, useReducedMotion } from 'motion/react'
import { stackFront, type CardStackRow, type StackFront, type WorkHandoffRow } from '../state'
import { INSTANT, SEGMENTED_SLIDE } from '../motion'
import { Button } from './ui/Button'
import { SIDE_SURFACE } from './ui/dockPanel'
import { IconButton } from './ui/IconButton'

/** The cards behind the front one, as the edges that show under it; never more than two. */
const EDGES = ['inset-x-2.5 -bottom-1.75', 'inset-x-5 -bottom-3.5'] as const

/**
 * The cards of a project thread that wait on the user. Several stand as one stack to browse
 * through or to open into the full list (2026-12-22); one alone is just that card.
 */
export function CardStack({ row, open, front, onOpen, onFront, renderCard }: {
  row: CardStackRow
  open: boolean
  front: StackFront | undefined
  onOpen: (open: boolean) => void
  onFront: (front: StackFront) => void
  renderCard: (card: WorkHandoffRow) => ReactNode
}) {
  const reduce = useReducedMotion() ?? false
  // The cards the stack is drawn with are simply there; only one that comes later moves.
  const [drawn, setDrawn] = useState(false)
  useEffect(() => setDrawn(true), [])
  const { cards } = row
  const several = cards.length > 1
  const closed = several && !open
  const at = stackFront(cards, front)
  const browse = (place: number) => {
    const card = cards[place]
    if (card !== undefined) onFront({ key: card.key, place })
  }
  return (
    <div className="mx-auto flex w-full max-w-[620px] min-w-0 flex-col">
      <div
        // The cards behind the front one are in view with it, so the bar above the composer lists none of them.
        data-stacked-cards={closed ? cards.map(({ key }) => key).join(' ') : undefined}
        className="relative isolate flex min-w-0 flex-col gap-2"
      >
        {closed ? EDGES.slice(0, cards.length - 1).map((place, index) => (
          <span key={place} aria-hidden="true" style={{ zIndex: -1 - index }} className={`absolute h-10 rounded-xl ${SIDE_SURFACE} ${place}`} />
        )) : null}
        {/* A card the user browses to, or that takes a decided one's place, comes up from the stack. */}
        {(open ? cards : cards.slice(at, at + 1)).map((card) => (
          <motion.div
            key={card.key}
            data-stack-card={card.key}
            initial={drawn ? { opacity: 0, y: 7 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={reduce ? INSTANT : SEGMENTED_SLIDE}
            className="flex min-w-0 flex-col"
          >
            {renderCard(card)}
          </motion.div>
        ))}
      </div>
      {several ? (
        <div className={`flex items-center text-[12px] text-muted ${closed ? 'mt-5' : 'mt-2'}`}>
          {closed ? (
            <span role="group" aria-label="Browse cards" className="flex items-center gap-0.5">
              <IconButton icon={ArrowLeft01Icon} size={24} label="Previous card" disabled={at === 0} onClick={() => browse(at - 1)} />
              <span aria-live="polite" className="min-w-10 text-center tabular-nums">{at + 1} of {cards.length}</span>
              <IconButton icon={ArrowRight01Icon} size={24} label="Next card" disabled={at === cards.length - 1} onClick={() => browse(at + 1)} />
            </span>
          ) : null}
          <Button size="compact" variant="ghost" aria-expanded={open} onClick={() => onOpen(!open)} className="ml-auto text-muted">
            {open ? 'Show less' : 'Show all'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

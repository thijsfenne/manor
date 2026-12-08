import { useEffect, useRef, type MouseEvent } from 'react'
import { PaintBoardIcon } from '@hugeicons/core-free-icons'
import type { CanvasDesign, CanvasDesignSummary } from '@manor/contracts'
import { Icon } from '../components/Icon'
import { DesignPreview } from './frameBodies'

/** How wide a card is in the overview's grid. */
export const CARD_WIDTH = 280

/** A card's picture keeps this height to width, wherever the card is drawn. */
const PICTURE_RATIO = 0.63

/**
 * One design as a card: the whole canvas fitted above a footer with its title and a line
 * about it. The overview and the chat's Design panel both list designs this way. A click
 * selects the card; a double click, Enter or Space opens it. Given `onSeen`, the card says once
 * it has been on screen, so its body is asked for only then.
 */
export function DesignCard({ design, held, subtitle, width, selected, onSelect, onOpen, onMenu, onSeen, onVisible }: {
  design: Pick<CanvasDesignSummary, 'id' | 'title' | 'frames'>
  held: CanvasDesign | null | undefined
  subtitle: string
  /** The card's outer width; its picture fills it inside the 1px border. */
  width: number
  selected: boolean
  onSelect: () => void
  onOpen: () => void
  onMenu?: (event: MouseEvent) => void
  onSeen?: (designId: string) => void
  onVisible?: (designId: string, visible: boolean) => void
}) {
  const card = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const element = card.current
    if ((onSeen === undefined && onVisible === undefined) || element === null) return
    if (typeof IntersectionObserver === 'undefined') {
      onSeen?.(design.id)
      onVisible?.(design.id, true)
      return () => onVisible?.(design.id, false)
    }
    const observer = new IntersectionObserver(([entry]) => {
      const shown = entry?.isIntersecting === true
      if (shown) onSeen?.(design.id)
      onVisible?.(design.id, shown)
    }, { rootMargin: '300px' })
    observer.observe(element)
    return () => {
      observer.disconnect()
      onVisible?.(design.id, false)
    }
  }, [design.id, onSeen, onVisible])
  const pictureWidth = Math.max(0, width - 2)
  return (
    <button
      ref={card}
      type="button"
      aria-pressed={selected}
      // The ring adds a second pixel to the selected border without moving the card.
      className={`flex min-w-0 cursor-default flex-col overflow-hidden rounded-lg border bg-surface p-0 text-left [font:inherit] ${selected ? 'border-busy ring-1 ring-busy' : 'border-line'}`}
      style={{ width }}
      // A click from the keyboard or a screen reader carries no pointer press (`detail` 0), so it opens.
      onClick={(event) => (event.detail === 0 ? onOpen() : onSelect())}
      onDoubleClick={onOpen}
      onContextMenu={(event) => {
        onSelect()
        onMenu?.(event)
      }}
    >
      <DesignPreview design={design} held={held} width={pictureWidth} height={Math.round(pictureWidth * PICTURE_RATIO)} />
      <span className="flex min-w-0 items-center gap-2.5 border-t border-line px-3 py-2.5">
        <Icon icon={PaintBoardIcon} size={16} className="shrink-0 text-muted" />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-label font-medium text-text">{design.title}</span>
          <span className="truncate text-meta text-dim">{subtitle}</span>
        </span>
      </span>
    </button>
  )
}

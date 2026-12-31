import { useState, type PointerEvent } from 'react'
import type { QuickAskPicture, QuickAskRect } from '@manor/contracts'
import { pictureLabel } from './words'

/** A press this short was a click, not a drag. */
const MIN_AREA = 10
const OUTLINE = 3

/** The picture as large as it fits, which is all of what is sent. */
export function PicturePreview({ picture, onClose }: { picture: QuickAskPicture; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/55 p-10" role="dialog" aria-modal="true" aria-label="The picture that is sent" onClick={onClose}>
      <img src={picture.dataUrl} alt={pictureLabel(picture.over)} draggable={false} className="max-h-[min(480px,75vh)] max-w-[min(720px,90vw)] rounded-xl object-contain" />
      <p className="m-0 text-card text-white">This is exactly what is sent. Esc to go back.</p>
    </div>
  )
}

/** Dragging out the part of the screen to ask about. */
export function AreaSelection({ onArea }: { onArea: (area: QuickAskRect) => void }) {
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null)
  const [area, setArea] = useState<QuickAskRect | null>(null)
  const drag = (event: PointerEvent) => {
    if (from === null) return
    setArea({ x: Math.min(from.x, event.clientX), y: Math.min(from.y, event.clientY), width: Math.abs(event.clientX - from.x), height: Math.abs(event.clientY - from.y) })
  }
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Select an area"
      className="fixed inset-0 z-50 cursor-crosshair overflow-hidden bg-black/35 select-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setFrom({ x: event.clientX, y: event.clientY })
      }}
      onPointerMove={drag}
      onPointerUp={() => {
        setFrom(null)
        setArea(null)
        if (area !== null && area.width >= MIN_AREA && area.height >= MIN_AREA) onArea(area)
      }}
    >
      {area === null ? (
        <p className="mx-auto mt-[18vh] mb-0 w-fit rounded-full bg-black/75 px-4 py-2 text-[15px] font-medium text-white">Drag over the part you want to ask about</p>
      ) : (
        <div className="absolute border-2 border-(--quick-ask-outline)" style={{ left: area.x, top: area.y, width: area.width, height: area.height }} />
      )}
    </div>
  )
}

/** Drawn around the window in the picture, cut to the display it is on. */
export function WindowOutline({ bounds }: { bounds: QuickAskRect }) {
  const left = Math.max(0, bounds.x - OUTLINE)
  const top = Math.max(0, bounds.y - OUTLINE)
  const right = Math.min(window.innerWidth, bounds.x + bounds.width + OUTLINE)
  const bottom = Math.min(window.innerHeight, bounds.y + bounds.height + OUTLINE)
  if (right <= left || bottom <= top) return null
  return (
    <div aria-hidden="true" className="pointer-events-none fixed rounded-lg border-[3px] border-(--quick-ask-outline)" style={{ left, top, width: right - left, height: bottom - top }} />
  )
}

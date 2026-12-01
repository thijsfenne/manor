import type { ReactNode } from 'react'
import { Icon } from '../Icon'
import { Button } from './Button'

type Glyph = Parameters<typeof Icon>[0]['icon']

/**
 * What every empty view in Manor shows: the view's glyph on a small stack of cards,
 * a title, a line or two on what goes here, and the next step as one button when the
 * view has one. Centred in whatever area it fills, so the parent decides the room.
 * Give `action` only when the view can really do it; no button beats a fake one.
 */
export function EmptyState({ icon, title, description, action, className = '' }: {
  icon: Glyph
  title: string
  description?: ReactNode
  action?: { label: string, onClick: () => void, disabled?: boolean } | undefined
  /** Layout only (height, padding, positioning), never looks. */
  className?: string
}) {
  return (
    <div role="status" className={`flex min-h-full w-full flex-col items-center justify-center px-6 py-10 text-center ${className}`}>
      <div aria-hidden className="relative mb-5 size-12 flex-none">
        <span className="absolute inset-0 -translate-x-2.5 -rotate-12 scale-90 rounded-xl border border-line bg-raised opacity-60" />
        <span className="absolute inset-0 translate-x-2.5 rotate-12 scale-90 rounded-xl border border-line bg-raised opacity-60" />
        <span className="relative flex size-full items-center justify-center rounded-xl border border-line bg-raised text-text">
          <Icon icon={icon} size={22} />
        </span>
      </div>
      <p className="m-0 text-[15px] leading-5 font-medium text-text">{title}</p>
      {description === undefined ? null : (
        <div className="m-0 mt-1.5 max-w-[34ch] text-[14px] leading-5 text-pretty text-muted">{description}</div>
      )}
      {action === undefined ? null : (
        <Button variant="primary" className="mt-5" disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>
      )}
    </div>
  )
}

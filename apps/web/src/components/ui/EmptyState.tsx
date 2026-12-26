import type { ReactNode } from 'react'
import { Icon } from '../Icon'
import { Button } from './Button'

type Glyph = Parameters<typeof Icon>[0]['icon']

/**
 * What every empty view in Manor shows: the view's glyph on a small stack of cards,
 * a title, a line or two on what goes here, and the next step as one button when the
 * view has one. Centred in whatever area it fills, so the parent decides the room.
 * Give `action` only when the view can really do it; no button beats a fake one.
 *
 * `compact` is the same picture one size down, for a section of a list or a narrow side
 * panel: only as tall as what it holds, so what follows stays near. It never outranks the
 * heading above it, so its title and glyph are dim and its button is a quiet one. At that
 * size a second line would look the same as the title, so it has none.
 */
export function EmptyState({ icon, title, description, action, compact = false, className = '' }: {
  icon: Glyph
  title: string
  action?: { label: string, onClick: () => void, disabled?: boolean } | undefined
  /** Layout only (height, padding, positioning), never looks. */
  className?: string
} & ({ compact?: false, description?: ReactNode } | { compact: true, description?: never })) {
  const card = `absolute inset-0 scale-90 border border-line bg-raised opacity-60 ${compact ? 'rounded-lg' : 'rounded-xl'}`
  return (
    <div
      role={compact ? undefined : 'status'}
      className={`flex w-full min-w-0 flex-col items-center justify-center text-center ${compact ? 'px-3 py-2.5' : 'min-h-full px-6 py-10'} ${className}`}
    >
      <div aria-hidden className={`relative flex-none ${compact ? 'mb-2.5 size-7' : 'mb-5 size-12'}`}>
        <span className={`${card} -rotate-12 ${compact ? '-translate-x-1.5' : '-translate-x-2.5'}`} />
        <span className={`${card} rotate-12 ${compact ? 'translate-x-1.5' : 'translate-x-2.5'}`} />
        <span className={`relative flex size-full items-center justify-center border border-line bg-raised ${compact ? 'rounded-lg text-dim' : 'rounded-xl text-text'}`}>
          <Icon icon={icon} size={compact ? 14 : 22} />
        </span>
      </div>
      <p className={`m-0 ${compact ? 'text-[12px] leading-4 text-dim' : 'text-[15px] leading-5 font-medium text-text'}`}>{title}</p>
      {description === undefined ? null : (
        <div className="m-0 mt-1.5 max-w-[34ch] text-[14px] leading-5 text-pretty text-muted">{description}</div>
      )}
      {action === undefined ? null : (
        <Button variant={compact ? 'secondary' : 'primary'} size={compact ? 'compact' : 'medium'} className={compact ? 'mt-2.5' : 'mt-5'} disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>
      )}
    </div>
  )
}

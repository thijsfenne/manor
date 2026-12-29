import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { IconSvgElement } from '@hugeicons/react'
import { motion, useReducedMotion } from 'motion/react'
import { INSTANT, POPOVER_IN, POPOVER_PRE_SCALE } from '../../motion'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { Icon } from '../Icon'
import { CheckboxBox } from './Checkbox'
import { useDismiss } from './useDismiss'

export interface ContextMenuItem {
  label: string
  icon?: IconSvgElement
  /** A mark that is not a HugeIcons glyph, such as an app's logo; drawn where `icon` would be. */
  mark?: ReactNode
  tone?: 'default' | 'danger'
  /** A choice that holds: shown with a tick while on, and read out as checked. */
  checked?: boolean
  /** With `checked`: a tickbox in front instead, and the menu stays open to tick several. */
  tickbox?: boolean
  /** A coloured dot at the end; `name` is the item's whole name with what the dot says. */
  dot?: { fill: string; name: string }
  disabled?: boolean
  /** A tooltip, such as why a disabled item cannot be chosen. */
  hint?: string
  /** Draws a hairline above the item, to set a group apart. */
  separatorBefore?: boolean
  onSelect: () => void
}

interface ContextMenuProps {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}

const INSET = 8

/** A compact desktop context menu, positioned at the pointer and kept on screen. */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ x, y })
  const reduce = useReducedMotion() ?? false

  /** What was right-clicked, under the menu. */
  const clicked = useRef<Element | null>(null)

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (menu === null) return
    clicked.current = document.elementsFromPoint?.(x, y).find((element) => !menu.contains(element)) ?? null
    // Layout size, not the bounding rect: the entry animation starts scaled down, and
    // a scaled rect would place a window-tall menu past the bottom edge.
    const bounds = { width: menu.offsetWidth, height: menu.offsetHeight }
    setPosition({
      x: Math.max(INSET, Math.min(x, window.innerWidth - bounds.width - INSET)),
      y: Math.max(INSET, Math.min(y, window.innerHeight - bounds.height - INSET)),
    })
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [x, y])

  useDismiss(true, onClose, {
    within: [menuRef],
    layoutMoved: true,
    anchor: clicked,
    escape: true,
    windowBlur: true,
    contextMenu: true,
  })

  return createPortal(
    <motion.div
      ref={menuRef}
      // Never taller than the window less its inset on both sides; a long list scrolls.
      className="fixed z-40 max-h-[calc(100dvh-16px)] min-w-[184px] overflow-y-auto overscroll-contain rounded-lg border border-line surface-floating p-1 shadow-menu"
      // It grows out of the pointer, wherever keeping it on screen put the pointer on the
      // card. No travel: it opens at the click, there is no trigger edge to come from.
      style={{ left: position.x, top: position.y, transformOrigin: `${String(x - position.x)}px ${String(y - position.y)}px` }}
      initial={reduce ? { opacity: 0 } : { opacity: 0, scale: POPOVER_PRE_SCALE }}
      animate={{ opacity: 1, scale: 1 }}
      transition={reduce ? INSTANT : POPOVER_IN}
      role="menu"
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => [
        item.separatorBefore === true ? <div key={`${index}:separator`} role="separator" className="mx-1 my-1 border-t border-line" /> : null,
        <button
          type="button"
          className={`flex w-full cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-label disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent ${
            item.tone === 'danger'
              ? 'text-danger hover:bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]'
              : 'text-text hover:bg-user-bg'
          }`}
          key={`${index}:${item.label}`}
          role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked}
          aria-label={item.dot?.name}
          disabled={item.disabled}
          title={item.hint}
          onClick={() => {
            item.onSelect()
            if (item.tickbox !== true) onClose()
          }}
        >
          {item.tickbox === true ? <CheckboxBox checked={item.checked === true} /> : null}
          {item.mark !== undefined ? <span className="flex flex-none text-muted">{item.mark}</span>
            : item.icon === undefined ? null : <Icon icon={item.icon} size={14} className="flex-none" />}
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.dot === undefined ? null : <span aria-hidden="true" className={`h-1.5 w-1.5 flex-none rounded-full ${item.dot.fill}`} />}
          {item.checked === true && item.tickbox !== true ? <Icon icon={Tick02Icon} size={13} className="flex-none" /> : null}
        </button>,
      ])}
    </motion.div>,
    document.body,
  )
}

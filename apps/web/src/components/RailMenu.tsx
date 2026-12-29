import { ArrowDown01Icon, ArrowUp01Icon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import type { RailSettings } from '@manor/contracts'
import { withDoorShown } from '../railLayout'
import type { RailDoor } from './NavRail'
import { ContextMenu, type ContextMenuItem } from './ui/ContextMenu'

/** What was right-clicked: a door, a pinned bot, or the rail itself, which lists every destination. */
export interface OpenRailMenu {
  kind: 'door' | 'pin' | 'rail'
  id?: string
  x: number
  y: number
  /** The button it was opened from by keyboard, which has the focus back afterwards. */
  returnTo?: HTMLElement
}

/** The rail's right-click menu: everything a drag does, and which destinations show. */
export function RailMenu({ menu, doors, shownIds, pinIds, rail, onArrange, onMoveDoor, onMovePin, onOpenList, dotOf, onClose }: {
  menu: OpenRailMenu
  /** Every destination this host offers, in the user's order. */
  doors: readonly RailDoor[]
  /** The ones on screen, in order. */
  shownIds: readonly string[]
  pinIds: readonly string[]
  rail: RailSettings
  onArrange: (rail: RailSettings) => void
  onMoveDoor: (id: string, target: string) => void
  onMovePin: (id: string, target: string) => void
  onOpenList: () => void
  /** What a destination's dot says now, shown or hidden. */
  dotOf: (door: RailDoor) => ContextMenuItem['dot']
  onClose: () => void
}) {
  const only = shownIds.length === 1
  const lastOne = only ? { disabled: true, hint: 'One destination always stays.' } : {}

  const moves = (ids: readonly string[], id: string, onMove: (id: string, target: string) => void): ContextMenuItem[] => {
    const at = ids.indexOf(id)
    const step = (label: string, icon: typeof ArrowUp01Icon, target: string | undefined): ContextMenuItem => ({
      label, icon, disabled: at === -1 || target === undefined, onSelect: () => { if (target !== undefined) onMove(id, target) },
    })
    return [step('Move up', ArrowUp01Icon, ids[at - 1]), step('Move down', ArrowDown01Icon, ids[at + 1])]
  }

  const items = (): ContextMenuItem[] => {
    const { id } = menu
    if (menu.kind === 'rail' || id === undefined) {
      return doors.map((door) => {
        const shown = shownIds.includes(door.id)
        const dot = dotOf(door)
        return {
          label: door.label, icon: door.icon, checked: shown, tickbox: true,
          ...(dot === undefined ? {} : { dot }), ...(shown ? lastOne : {}),
          onSelect: () => onArrange(withDoorShown(rail, door.id, !shown)),
        }
      })
    }
    const list: ContextMenuItem = { label: 'Show or hide destinations…', separatorBefore: true, onSelect: onOpenList }
    if (menu.kind === 'pin') return [...moves(pinIds, id, onMovePin), list]
    const label = doors.find((door) => door.id === id)?.label ?? ''
    return [
      ...moves(shownIds, id, onMoveDoor),
      { label: `Hide ${label}`, icon: ViewOffSlashIcon, ...lastOne, onSelect: () => onArrange(withDoorShown(rail, id, false)) },
      list,
    ]
  }

  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={items()}
      onClose={() => {
        onClose()
        menu.returnTo?.focus()
      }}
    />
  )
}

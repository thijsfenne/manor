import { memo, useEffect, useState, type ComponentProps, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import {
  Clock01Icon,
  Archive02Icon,
  BookOpen01Icon,
  CellsIcon,
  CheckListIcon,
  Globe02Icon,
  Mail01Icon,
  MoreHorizontalIcon,
  PaintBoardIcon,
  PuzzleIcon,
} from '@hugeicons/core-free-icons'
import {
  Clock01Icon as Clock01SolidIcon,
  Archive02Icon as Archive02SolidIcon,
  BookOpen01Icon as BookOpen01SolidIcon,
  CellsIcon as CellsSolidIcon,
  CheckListIcon as CheckListSolidIcon,
  Globe02Icon as Globe02SolidIcon,
  Mail01Icon as Mail01SolidIcon,
  PaintBoardIcon as PaintBoardSolidIcon,
  PuzzleIcon as PuzzleSolidIcon,
} from '@manor/client-runtime/solid-icons'
import type { BotConfig, ProviderConnection, ProviderUpdate, ProviderUsage, RailSettings } from '@manor/contracts'
import type { NavDestination } from '../navDestination'
import { modalOpen } from '../modalOpen'
import type { ThemeChoice } from '../useTheme'
import { INSTANT, SEGMENTED_SLIDE } from '../motion'
import { AccountPopover } from './AccountPopover'
import { DmAvatar } from './DmAvatar'
import { AiBotHeadLookingIcon, AiBotHeadLookingSolidIcon } from './customIcons'
import { Icon } from './Icon'
import { ProviderUpdateRailButton, type UpdateProviders } from './ProviderUpdates'
import { RailPinPreview } from './RailPinPreview'
import { ResourceMeter } from './ResourceMeter'
import { UsagePanel } from './UsagePanel'
import { SIDEBAR_NAV_MARKER, SelectionMarker } from './ui/SelectionMarker'
import { useSplitDragGrab } from './SplitDrag'
import { useHoverCard } from './ui/useHoverCard'
import { preloadDestination } from '../preloadScreens'
import { inSavedOrder, movedTo, visibleDoors } from '../railLayout'
import { useRailReorder } from '../useRailReorder'
import { RailMenu, type OpenRailMenu } from './RailMenu'

/** Between two doors and between two faces: `gap-1`. */
const ITEM_GAP = 4

/** The rail's own width, the L-frame's vertical leg. Everything to its right measures from here. */
export const NAV_RAIL_WIDTH = 46

export interface RailDoor {
  id: NavDestination
  label: string
  icon: ComponentProps<typeof Icon>['icon']
  /** The solid variant, worn only while this door is the current one. */
  activeIcon: ComponentProps<typeof Icon>['icon']
}

/** Every destination, in the order the rail ships with. */
const DOORS: RailDoor[] = [
  { id: 'chats', label: 'Bots', icon: AiBotHeadLookingIcon, activeIcon: AiBotHeadLookingSolidIcon },
  { id: 'work', label: 'Sessions', icon: CellsIcon, activeIcon: CellsSolidIcon },
  { id: 'browser', label: 'Browser', icon: Globe02Icon, activeIcon: Globe02SolidIcon },
  { id: 'mail', label: 'Mail', icon: Mail01Icon, activeIcon: Mail01SolidIcon },
  { id: 'knowledge', label: 'Knowledge', icon: BookOpen01Icon, activeIcon: BookOpen01SolidIcon },
  { id: 'reminders', label: 'Reminders', icon: CheckListIcon, activeIcon: CheckListSolidIcon },
  { id: 'artifacts', label: 'Artifacts', icon: Archive02Icon, activeIcon: Archive02SolidIcon },
  { id: 'design', label: 'Design', icon: PaintBoardIcon, activeIcon: PaintBoardSolidIcon },
  { id: 'routines', label: 'Scheduled tasks', icon: Clock01Icon, activeIcon: Clock01SolidIcon },
  { id: 'plugins', label: 'Plugins', icon: PuzzleIcon, activeIcon: PuzzleSolidIcon },
]

/**
 * ⌘1 to ⌘9 as a door position, counted over the doors on screen, so the number is
 * always the one you can count down the rail. Ctrl answers the same for the web client.
 */
export function doorShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'>,
): number | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.repeat) return null
  return event.key >= '1' && event.key <= '9' && event.key.length === 1 ? Number(event.key) - 1 : null
}

/** What a door's dot says. Waiting asks for the user, so it outranks the other two. */
export type DoorAttention = 'waiting' | 'unread' | 'done' | null

const SHIPPED_RAIL: RailSettings = { doors: [], hidden: [], pins: [] }

const DOOR_DOT: Record<Exclude<DoorAttention, null>, string> = {
  waiting: 'bg-warn-fill',
  unread: 'bg-primary',
  done: 'bg-ok',
}

/** Loudest first: what the three dots show when several hidden doors call. */
const LOUDEST: DoorAttention[] = ['waiting', 'unread', 'done']

function DoorDot({ attention }: { attention: DoorAttention }) {
  return attention === null ? null : <span aria-hidden="true" className={`absolute top-2 right-2 h-1.5 w-1.5 rounded-full ${DOOR_DOT[attention]}`} />
}

/** A persona the user pinned, under the doors with her DM's standing and its sidebar line. */
export interface RailPin {
  chatId?: string | null
  bot: BotConfig
  unread: boolean
  running: boolean
  waiting: boolean
  /** The DM row's one line, empty before anything was said. */
  preview: string
  fromUser: boolean | undefined
  lastMessageAt: number | null
}

interface NavRailProps {
  /** The one door the stage is behind; null while Usage is open, which has no door. */
  destination: NavDestination | null
  /** Knowledge, Reminders, Artifacts, Browser and Mail exist only where their host does. */
  hasVault: boolean
  hasReminders: boolean
  hasArtifacts: boolean
  hasBrowser: boolean
  hasMail?: boolean
  /** A mail in one of the Mail tabs is unread. Shown wherever the stage is. */
  mailAttention?: boolean
  /** A chat asking for the user outranks one that is merely unread. Shown while another door is open. */
  botsAttention: DoorAttention
  /** A finished run nobody has opened, shown on the Routines door wherever the stage is. */
  routineAttention: boolean
  /** Same reading for sessions, where a finished unread one is `done`. */
  sessionsAttention: DoorAttention
  /** The house has no Composio key, so no bot reaches an app; shown until the key is saved. */
  pluginsAttention?: boolean
  /** Pinned personas in the order they show: a door each to their DM below the destinations. */
  pins: RailPin[]
  /** The persona whose DM is on the stage; her face wears the edge pill, Bots keeps the fill. */
  stageBotId: string | null
  providerUsage: ProviderUsage[]
  /** Provider sign-in rows; the Usage dialog leaves out a provider that is not connected. */
  providerConnections: readonly ProviderConnection[]
  usageActive: boolean
  /** Provider CLI updates the toast is not showing; the door hides while there are none. */
  providerUpdates?: ProviderUpdate[]
  onUpdateProviders?: UpdateProviders
  /** The user as the face at the foot shows them. */
  profile: { name: string; photo: string }
  theme: { choice: ThemeChoice; set: (choice: ThemeChoice) => void }
  /** Inside the phone drawer, where the doors need touch-sized targets and keep the shipped order. */
  mobile?: boolean
  /** The user's order and hidden doors; ignored in the phone drawer. */
  rail?: RailSettings
  onArrange?: (rail: RailSettings) => void
  /** The resource meter also shows while memory and CPU have room. */
  resourceMeterAlways?: boolean
  onSelect: (destination: NavDestination) => void
  /** The pointer reached a door: what its screen shows first can be under way before the click. */
  onApproach?: (destination: NavDestination) => void
  /** The Usage page, from the rings' pop-up and from the account popover. */
  onOpenUsage: () => void
  /** Opens a chat the resource meter's details list. */
  onOpenChat?: (chatId: string) => void
  /** The project icon or face those details put before a chat. */
  chatMark?: (chatId: string) => ReactNode
  /** The rings' pop-up came on screen. */
  onUsageOpened: () => void
  onOpenSettings: () => void
  onOpenPin: (botId: string) => void
}

/**
 * The house's primary navigation: one door per destination, the household's
 * settings at the foot. It never folds away, so the way to every other place is on
 * screen whatever the sidebar beside it is doing.
 */
function NavRailDoors({
  destination,
  hasVault,
  hasReminders,
  hasArtifacts,
  hasBrowser,
  hasMail = false,
  mailAttention = false,
  botsAttention,
  routineAttention,
  sessionsAttention,
  pluginsAttention = false,
  pins,
  stageBotId,
  providerUsage,
  providerConnections,
  usageActive,
  providerUpdates = [],
  onUpdateProviders,
  profile,
  theme,
  mobile = false,
  rail = SHIPPED_RAIL,
  onArrange,
  resourceMeterAlways = false,
  onSelect,
  onApproach,
  onOpenUsage,
  onOpenChat = () => {},
  chatMark = () => null,
  onUsageOpened,
  onOpenSettings,
  onOpenPin,
}: NavRailProps) {
  const offered = DOORS.filter(
    (door) =>
      (door.id !== 'knowledge' || hasVault) &&
      (door.id !== 'reminders' || hasReminders) &&
      (door.id !== 'artifacts' || hasArtifacts) &&
      (door.id !== 'browser' || hasBrowser) &&
      (door.id !== 'mail' || hasMail) &&
      // Design is a desktop page; the phone layout leaves its door out.
      (door.id !== 'design' || !mobile),
  )
  const offeredIds = offered.map((door) => door.id)
  const doors = mobile ? offered : visibleDoors(rail, offeredIds).flatMap((id) => offered.find((door) => door.id === id) ?? [])
  const attentionOf = ({ id }: RailDoor): DoorAttention => {
    if (id === 'routines') return routineAttention ? 'done' : null
    if (id === 'mail') return mailAttention ? 'unread' : null
    if (id === destination) return null
    if (id === 'chats') return botsAttention
    if (id === 'work') return sessionsAttention
    return id === 'plugins' && pluginsAttention ? 'waiting' : null
  }
  const nameOf = (door: RailDoor): string => {
    const attention = attentionOf(door)
    if (attention === null) return door.label
    if (door.id === 'plugins') return `${door.label}, Composio needs a key`
    if (attention === 'waiting') return `${door.label}, waiting for you`
    if (door.id === 'chats') return `${door.label}, unread messages`
    if (door.id === 'mail') return `${door.label}, unread mail`
    return `${door.label}, ${door.id === 'work' ? 'a session is done' : 'a run is done'}`
  }
  const hidden = offered.filter((door) => !doors.includes(door))
  const calling = LOUDEST.flatMap((level) => hidden.find((door) => attentionOf(door) === level) ?? [])[0]
  const size = mobile ? 44 : 36
  const reduceMotion = useReducedMotion() ?? false
  // A pinned face drags onto the stage like a Sessions row, opening her DM beside it.
  const grab = useSplitDragGrab()
  // One card for all faces, so moving to the next face swaps it without the open delay.
  const { anchorRef: previewAnchorRef, card: previewCard, show, hide, dismiss, scheduleShow, scheduleHide } = useHoverCard<HTMLButtonElement>()
  const [previewId, setPreviewId] = useState<string | null>(null)
  const previewPin = pins.find((pin) => pin.bot.id === previewId)
  const peek = (botId: string, anchor: HTMLButtonElement) => {
    previewAnchorRef.current = anchor
    setPreviewId(botId)
  }

  const arranges = !mobile && onArrange !== undefined
  const pinIds = pins.map((pin) => pin.bot.id)
  // Counted over every destination, so one that is hidden or not offered now keeps its place.
  const moveDoor = (id: string, target: string) =>
    onArrange?.({ ...rail, doors: movedTo(rail.doors, DOORS.map((door) => door.id), id, target) })
  const movePin = (id: string, target: string) => onArrange?.({ ...rail, pins: movedTo(pinIds, [], id, target) })
  const doorDrag = useRailReorder(doors.map((door) => door.id), size + ITEM_GAP, moveDoor)
  const pinDrag = useRailReorder(pinIds, size + ITEM_GAP, movePin)

  const [menu, setMenu] = useState<OpenRailMenu | null>(null)
  const openMenu = (target: Pick<OpenRailMenu, 'kind' | 'id'>, event: ReactMouseEvent<HTMLElement>) => {
    // Pop-ups opened from the rail are its children in React only; a right-click there is theirs.
    if (!arranges || !event.currentTarget.contains(event.target as Node)) return
    event.preventDefault()
    event.stopPropagation()
    dismiss()
    setMenu({ ...target, x: event.clientX, y: event.clientY })
  }
  const openMenuByKey = (target: Pick<OpenRailMenu, 'kind' | 'id'>, event: ReactKeyboardEvent<HTMLElement>) => {
    if (!arranges || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
    event.preventDefault()
    dismiss()
    const box = event.currentTarget.getBoundingClientRect()
    setMenu({ ...target, x: box.right - 4, y: box.top + 4, returnTo: event.currentTarget })
  }

  useEffect(() => {
    // The phone has no keyboard to speak of, and its drawer rail is not always mounted.
    if (mobile) return
    const onKeyDown = (event: KeyboardEvent) => {
      const index = doorShortcut(event)
      // Dialogs claim their own digits first; the search palette uses them for rows.
      if (index === null || event.defaultPrevented || modalOpen()) return
      const door = doors[index]
      if (door === undefined) return
      event.preventDefault()
      onSelect(door.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobile, doors, onSelect])

  return (
    <nav
      aria-label="Destinations"
      // On the desktop the rail is bare frame under the top bar: pt-2.5 puts the first
      // door's centre on the sidebar title's. The phone drawer keeps its own surface.
      className={`flex h-full flex-none flex-col items-center ${
        mobile
          ? 'border-r border-line bg-surface pt-[max(8px,env(safe-area-inset-top))] pb-[max(8px,env(safe-area-inset-bottom))]'
          : 'pt-2.5 pb-2'
      }`}
      style={{ width: NAV_RAIL_WIDTH }}
      onContextMenu={(event) => openMenu({ kind: 'rail' }, event)}
    >

      <div className="flex flex-col items-center gap-1">
        {doors.map((door, index) => {
          const current = door.id === destination
          return (
            <button
              key={door.id}
              type="button"
              className={`relative grid cursor-pointer place-items-center rounded-xl border-0 bg-transparent [font:inherit] ${
                current ? 'text-text' : 'text-muted hover:bg-surface-2 hover:text-text'
              }`}
              style={{ width: size, height: size, ...doorDrag.styleOf(door.id) }}
              title={index < 9 ? `${door.label} (⌘${index + 1})` : door.label}
              aria-label={nameOf(door)}
              aria-current={current ? 'page' : undefined}
              onPointerEnter={() => {
                preloadDestination(door.id)
                onApproach?.(door.id)
              }}
              onPointerDown={arranges ? (event) => doorDrag.grab(door.id, event) : undefined}
              onContextMenu={(event) => openMenu({ kind: 'door', id: door.id }, event)}
              onKeyDown={(event) => openMenuByKey({ kind: 'door', id: door.id }, event)}
              onClick={() => onSelect(door.id)}
            >
              {current ? <SelectionMarker layoutId={SIDEBAR_NAV_MARKER} className="rounded-xl" /> : null}
              {/* A solid glyph takes no stroke: Icon's default one would fill its cutouts. */}
              <Icon icon={current ? door.activeIcon : door.icon} size={20} className="relative" {...(current ? { strokeWidth: 0 } : {})} />
              <DoorDot attention={attentionOf(door)} />
            </button>
          )
        })}
        {!arranges || hidden.length === 0 ? null : (
          <button
            type="button"
            className="relative grid cursor-pointer place-items-center rounded-xl border-0 bg-transparent [font:inherit] text-muted hover:bg-surface-2 hover:text-text aria-expanded:bg-surface-2 aria-expanded:text-text"
            style={{ width: size, height: size }}
            title="Show or hide destinations"
            aria-label={calling === undefined ? 'Show or hide destinations' : `Show or hide destinations. ${nameOf(calling)}`}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === 'rail'}
            // The open menu would close on this press, and the click after it open it again.
            onPointerDown={(event) => { if (menu !== null) event.stopPropagation() }}
            onClick={(event) => {
              if (menu !== null) {
                setMenu(null)
                return
              }
              const box = event.currentTarget.getBoundingClientRect()
              // No pointer made this click, so the keyboard did.
              setMenu({ kind: 'rail', x: box.right + ITEM_GAP, y: box.top, ...(event.detail === 0 ? { returnTo: event.currentTarget } : {}) })
            }}
          >
            <Icon icon={MoreHorizontalIcon} size={20} />
            {calling === undefined ? null : <DoorDot attention={attentionOf(calling)} />}
          </button>
        )}
      </div>

      {pins.length === 0 ? null : (
        <>
          <div aria-hidden="true" className="my-2 h-px w-6 flex-none bg-line" />
          <div className="flex flex-col items-center gap-1">
            {pins.map(({ bot, chatId, unread, running, waiting }) => {
              const current = bot.id === stageBotId
              const standing = `${running && !waiting ? ', working' : ''}${waiting ? ', waiting for you' : unread ? ', unread messages' : ''}`
              return (
                <button
                  key={bot.id}
                  type="button"
                  className="relative grid cursor-pointer place-items-center rounded-xl border-0 bg-transparent [font:inherit] hover:bg-surface-2"
                  style={{ width: size, height: size, ...pinDrag.styleOf(bot.id) }}
                  onPointerDown={(event) => {
                    dismiss()
                    // Ctrl+click is the context click on macOS, and its menu swallows the release.
                    if (event.ctrlKey) return
                    // The split drag first: it copies the face for its card before this one moves it.
                    grab?.({ kind: 'bot', botId: bot.id }, event)
                    if (arranges) pinDrag.grab(bot.id, event, grab !== null)
                  }}
                  onContextMenu={(event) => openMenu({ kind: 'pin', id: bot.id }, event)}
                  onKeyDown={(event) => openMenuByKey({ kind: 'pin', id: bot.id }, event)}
                  // The phone drawer has no hover; there the face opens her DM and nothing else.
                  {...(mobile ? {} : {
                    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
                      // A card still fading out would show this face's line where the last face was.
                      if (previewCard !== null && !previewCard.open) dismiss()
                      peek(bot.id, event.currentTarget)
                      if (previewCard?.open === true) show()
                      else scheduleShow(event)
                    },
                    // The keyboard opened it on this face, so the pointer leaving does not close it.
                    onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => {
                      if (!event.currentTarget.matches(':focus-visible')) scheduleHide()
                    },
                    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
                      // A click focuses the face too, and that is the pointer's card, not the keyboard's.
                      if (!event.currentTarget.matches(':focus-visible')) return
                      peek(bot.id, event.currentTarget)
                      show()
                    },
                    onBlur: hide,
                  })}
                  aria-label={`${bot.name}${standing}`}
                  aria-current={current ? 'true' : undefined}
                  onClick={() => onOpenPin(bot.id)}
                >
                  {/* The fill says where you are, and that stays Bots; this pill against
                      the rail's edge says who. It travels between faces like the fill does. */}
                  {current ? (
                    <motion.span
                      aria-hidden
                      layoutId="rail-pin-pill"
                      className="pointer-events-none absolute top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-text"
                      style={{ left: -(NAV_RAIL_WIDTH - size) / 2 }}
                      transition={reduceMotion ? INSTANT : SEGMENTED_SLIDE}
                    />
                  ) : null}
                  <span className="relative">
                    <DmAvatar
                      chatId={chatId ?? null}
                      name={bot.name}
                      color={bot.color}
                      src={bot.avatar}
                      shape={bot.avatarShape}
                      tone={bot.avatarTone} finish={bot.avatarFinish}
                      size={size - 12}
                      working={running && !waiting}
                    />
                  </span>
                  {waiting || unread ? (
                    <span
                      aria-hidden="true"
                      className={`absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full ${waiting ? 'bg-warn-fill' : 'bg-primary'}`}
                    />
                  ) : null}
                </button>
              )
            })}
          </div>
          {previewCard === null || previewPin === undefined ? null : (
            <RailPinPreview
              {...previewPin}
              anchor={previewCard.anchor}
              open={previewCard.open}
              onClose={hide}
              onPointerEnter={show}
              onPointerLeave={() => {
                if (previewAnchorRef.current?.matches(':focus-visible') !== true) scheduleHide()
              }}
            />
          )}
        </>
      )}

      <div className="mt-auto flex flex-col items-center gap-1">
        {/* The update runs on the Mac, so the phone drawer is told nothing it could act on. */}
        {mobile || providerUpdates.length === 0 || onUpdateProviders === undefined ? null : (
          <ProviderUpdateRailButton entries={providerUpdates} onUpdate={onUpdateProviders} />
        )}
        {mobile ? null : <ResourceMeter always={resourceMeterAlways} onOpenChat={onOpenChat} chatMark={chatMark} />}
        <UsagePanel
          perProvider={providerUsage}
          connections={providerConnections}
          onOpenDetails={onOpenUsage}
          onOpened={onUsageOpened}
          active={usageActive}
        />
        <AccountPopover
          name={profile.name}
          photo={profile.photo}
          providerUsage={providerUsage}
          connections={providerConnections}
          theme={theme.choice}
          size={size}
          onTheme={theme.set}
          onOpenUsage={onOpenUsage}
          onOpenSettings={onOpenSettings}
        />
      </div>
      {menu === null || onArrange === undefined ? null : (
        <RailMenu
          key={menu.kind}
          menu={menu}
          doors={inSavedOrder(rail.doors, offeredIds).flatMap((id) => offered.find((door) => door.id === id) ?? [])}
          shownIds={doors.map((door) => door.id)}
          pinIds={pinIds}
          rail={rail}
          onArrange={onArrange}
          onMoveDoor={moveDoor}
          onMovePin={movePin}
          onOpenList={() => setMenu({ ...menu, kind: 'rail' })}
          dotOf={(door) => {
            const attention = attentionOf(door)
            return attention === null ? undefined : { fill: DOOR_DOT[attention], name: nameOf(door) }
          }}
          // An item that opens the list closes only the menu it stood in.
          onClose={() => setMenu((current) => (current?.kind === menu.kind ? null : current))}
        />
      )}
    </nav>
  )
}

/** Memoised for the same reason the sidebar is: nothing here moves while a persona streams. */
export const NavRail = memo(NavRailDoors)

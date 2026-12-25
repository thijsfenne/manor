import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { Chat } from '@manor/contracts'
import { readStoredFlag, readStoredWidth, storeLocally, useColumnResize } from './resizableChrome'

const COLLAPSED_KEY = 'manor:sidebar-collapsed'
const WIDTH_KEY = 'manor:sidebar-width'
const VIEW_KEY = 'manor:sidebar-view'

/**
 * What the panel's scroll region lists: everyone in the house as one messaging
 * list, or every chat in it as an inbox to work through. Chrome state for one
 * browser, like the collapse and the width, so it is remembered next to them and
 * never reaches the server.
 */
export type SidebarView = 'chats' | 'inbox'

export type SidebarMotion = 'peek' | 'pin' | 'instant'

/**
 * The stored view, read forgivingly. `projects` is what this key held before the
 * chat list replaced the rooms in that slot, and it reads as `chats`: the panel
 * that browser last had open is gone, and the list that took its place is the
 * closest honest answer. Anything unrecognised falls to the same default.
 */
export function sidebarViewFrom(stored: string | null): SidebarView {
  return stored === 'inbox' ? 'inbox' : 'chats'
}

/**
 * Project work lives in the inbox. DMs and groups live in the household chat list. A
 * run belongs to neither list — it is reached from its routine — but opening one
 * still has to pick a sidebar, and the inbox is where the routine section sits.
 */
export function sidebarViewForChat(kind: Chat['kind']): SidebarView {
  return kind === 'project' || kind === 'run' ? 'inbox' : 'chats'
}

/**
 * What Sessions remembers when it was left on its New session stage rather than on a
 * thread. Never a chat id, so it cannot match a row.
 */
export const LEFT_ON_NEW_SESSION = 'new-session'

/**
 * Which thread a list lands on when it comes back into view, the one it was left on,
 * else its first row. `remembered` is checked against the roster rather than trusted,
 * because the chat it names can since have been deleted or moved to the other list.
 * Undefined means the landing is the list's natural draft instead: the list holds no
 * thread at all, or Sessions was left on New session.
 */
export function landingChat<T extends Pick<Chat, 'id' | 'kind'>>(
  chats: readonly T[],
  view: SidebarView,
  remembered: string | null,
): T | undefined {
  if (view === 'inbox' && remembered === LEFT_ON_NEW_SESSION) return undefined
  // Runs live under their routine and Browser sessions under Browser; neither is a list's landing.
  const inView = (chat: T) => chat.kind !== 'run' && chat.kind !== 'browser' && sidebarViewForChat(chat.kind) === view
  return chats.find((chat) => chat.id === remembered && inView(chat)) ?? chats.find(inView)
}

export const SIDEBAR_MIN_WIDTH = 232
export const SIDEBAR_DEFAULT_WIDTH = 288
export const SIDEBAR_MAX_WIDTH = 420

/** The rail and the frame's gutter (NavRail, TopBar), the doors' room and the smallest useful chat beside a pinned sidebar. */
export const SIDEBAR_REMAINING_FLOOR = 46 + 4 + 44 + 375

/**
 * A narrow window turns the pinned sidebar into a temporary drawer. The stored
 * preference is left alone, so widening the window restores the desktop layout.
 */
export function sidebarOverlays(viewportWidth: number, sidebarWidth: number) {
  return viewportWidth < sidebarWidth + SIDEBAR_REMAINING_FLOOR
}

const RESIZE_STEP = 16

export function clampSidebarWidth(width: number) {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width))
}

/**
 * The sidebar's whole state: folded away or not (remembered across reloads).
 * Collapse and width are chrome state for one browser, so both live in localStorage
 * and never reach the server.
 *
 * `viewportWidth` comes from the caller, who watches the window for the whole workspace.
 * `shortcutsActive` is off while focus mode hides the sidebar, so ⌘S cannot change it unseen.
 * `foldForPanel` is the open panel region saying it docks only with the sidebar folded:
 * the pinned sidebar then renders folded without its stored choice changing, and comes
 * back as left once the panel closes or the window grows.
 */
export function useSidebar(viewportWidth: number, phoneLanding = false, shortcutsActive = true, foldForPanel = false) {
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => readStoredFlag(COLLAPSED_KEY))
  const [width, setWidth] = useState(() => clampSidebarWidth(readStoredWidth(WIDTH_KEY, SIDEBAR_DEFAULT_WIDTH)))
  const [view, setView] = useState(readView)
  const [overlayOpen, setOverlayOpen] = useState(false)
  /** Opened by hand over a fold for a panel; that panel floats instead. Lasts as long as the fold's reason. */
  const [reopened, setReopened] = useState(false)
  if (reopened && !foldForPanel) setReopened(false)
  /**
   * Whether the destination on stage brings a list at all. Where it does not, the
   * panel is away whatever was pinned, and the pin is kept for the next list.
   */
  const [available, setAvailableState] = useState(true)
  const availableRef = useRef(true)
  const setAvailable = useCallback((next: boolean) => {
    if (availableRef.current === next) return
    availableRef.current = next
    setMotion('instant')
    setAvailableState(next)
  }, [])
  const { resizing, resizingRef, startResize, finishResize } = useColumnResize()
  const resizeStart = useRef({ x: 0, width: SIDEBAR_DEFAULT_WIDTH })
  /**
   * How many overlays anchored to the panel are on screen. Counted rather than
   * flagged, because one card can still be fading while the next one opens.
   */
  const holds = useRef(0)
  /**
   * What moved the panel last. `instant` is a rail door arriving at a destination
   * with or without a list: a change of place, not a panel moving, so the stage
   * lands in one frame.
   */
  const [motion, setMotion] = useState<SidebarMotion>('pin')

  const overlay = sidebarOverlays(viewportWidth, width)
  const foldedForPanel = foldForPanel && !reopened && available && !overlay && !pinnedCollapsed
  const collapsed = !available || (overlay ? !overlayOpen : pinnedCollapsed) || foldedForPanel

  // A phone opens for triage. The effect only runs when entering this width mode,
  // so opening a thread can close the list without it immediately reopening.
  useEffect(() => {
    if (!phoneLanding) return
    setView('inbox')
    setOverlayOpen(true)
  }, [phoneLanding])

  // A drawer never stays standing open after the window returns to desktop size.
  useEffect(() => {
    if (!overlay) setOverlayOpen(false)
  }, [overlay])

  useEffect(() => {
    // Private-mode or blocked storage: the sidebar still folds, it just forgets.
    storeLocally(COLLAPSED_KEY, pinnedCollapsed ? '1' : '0')
  }, [pinnedCollapsed])

  useEffect(() => {
    // The current width still works when storage is unavailable.
    storeLocally(WIDTH_KEY, String(width))
  }, [width])

  useEffect(() => {
    // The panel still switches views when storage is unavailable, it just forgets.
    storeLocally(VIEW_KEY, view)
  }, [view])

  const toggle = useCallback(() => {
    // ⌘S over a destination with no list would flip a pin nobody can see.
    if (!available) return
    setMotion('pin')
    if (overlay) setOverlayOpen((current) => !current)
    else {
      // Over a fold for a panel the sidebar opens as it was pinned, and the panel floats.
      if (!foldedForPanel) setPinnedCollapsed((current) => !current)
      setReopened(true)
    }
  }, [overlay, available, foldedForPanel])

  const closeOverlay = useCallback(() => {
    if (overlay) setOverlayOpen(false)
  }, [overlay])

  const showView = useCallback((next: SidebarView) => {
    setView(next)
  }, [])

  const onResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      startResize(event, () => {
        resizeStart.current = { x: event.clientX, width }
      })
    },
    [width, startResize],
  )

  const onResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizingRef.current) return
    setWidth(clampSidebarWidth(resizeStart.current.width + event.clientX - resizeStart.current.x))
  }, [])

  const resetWidth = useCallback(() => {
    setWidth(SIDEBAR_DEFAULT_WIDTH)
  }, [])

  const onResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const directions: Partial<Record<string, number>> = {
      ArrowLeft: -RESIZE_STEP,
      ArrowRight: RESIZE_STEP,
    }
    const delta = directions[event.key]
    if (delta !== undefined) {
      event.preventDefault()
      setWidth((current) => clampSidebarWidth(current + delta))
      return
    }
    if (event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    setWidth(event.key === 'Home' ? SIDEBAR_MIN_WIDTH : SIDEBAR_MAX_WIDTH)
  }, [])

  // Cmd/Ctrl+S folds the left sidebar. Cmd/Ctrl+B used to live here too (the
  // shortcut Linear and VS Code trained into the hand) but now toggles the right
  // rail instead, see useRightPanel. The file/knowledge panels claim Cmd+S for
  // themselves in capture phase when they have something open, so this never
  // fires over an actual save.
  useEffect(() => {
    if (!shortcutsActive) return
    const onKeyDown = (event: KeyboardEvent) => {
      // Lowercased because Caps Lock reports 'S' while shiftKey stays false.
      if (event.key.toLowerCase() !== 's' || event.repeat) return
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggle, shortcutsActive])

  /** Claimed while an overlay anchored to the panel is on screen, released when it goes. */
  const holdPeek = useCallback((claim: boolean) => {
    holds.current = Math.max(0, holds.current + (claim ? 1 : -1))
    if (holds.current > 0 || resizingRef.current) return
    setMotion('peek')
  }, [])

  /**
   * Memoised because it is handed to a memoised `Sidebar` as one prop, so a fresh
   * object here would be a changed prop on every streaming delta and the memo would
   * do nothing. It only really changes when the width does.
   */
  const resizeProps = useMemo(
    () => ({
      role: 'separator' as const,
      'aria-label': 'Resize sidebar',
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': SIDEBAR_MIN_WIDTH,
      'aria-valuemax': SIDEBAR_MAX_WIDTH,
      'aria-valuenow': width,
      tabIndex: 0,
      title: 'Drag to resize. Double-click to reset.',
      onPointerDown: onResizePointerDown,
      onPointerMove: onResizePointerMove,
      onPointerUp: finishResize,
      onPointerCancel: finishResize,
      onLostPointerCapture: finishResize,
      onDoubleClick: resetWidth,
      onKeyDown: onResizeKeyDown,
    }),
    [width, onResizePointerDown, onResizePointerMove, finishResize, resetWidth, onResizeKeyDown],
  )

  return {
    collapsed,
    foldedForPanel,
    overlay,
    width,
    view,
    resizing,
    motion,
    toggle,
    setAvailable,
    closeOverlay,
    showView,
    holdPeek,
    resizeProps,
  }
}

function readView(): SidebarView {
  try {
    return sidebarViewFrom(window.localStorage.getItem(VIEW_KEY))
  } catch {
    return 'chats'
  }
}

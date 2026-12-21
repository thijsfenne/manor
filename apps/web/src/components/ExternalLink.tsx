import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
} from 'react'
import type { IconSvgElement } from '@hugeicons/react'
import { Copy01Icon, Globe02Icon, SidebarRightIcon, SquareArrowUpRightIcon } from '@hugeicons/core-free-icons'
import { copyText } from '../clipboard'
import type { LinkTarget } from '../websiteLinkRoute'
import { ContextMenu } from './ui/ContextMenu'

export type OpenWebsiteUrl = (url: string, chatId?: string) => boolean

export type ShowAgentBrowser = (chatId: string, site: string) => void

/** The right click's choices for a website link, given once at the app's root and inherited by every chat scope below it. */
export interface LinkMenuRoute {
  targets: (chatId?: string) => readonly LinkTarget[]
  openIn: (url: string, target: LinkTarget, chatId?: string) => void
}

const ExternalLinkContext = createContext<{
  open: (url: string) => boolean
  chatId?: string
  picksPageContext: boolean
  showBrowser: ((site: string) => void) | null
  route: LinkMenuRoute | undefined
} | null>(null)

export function ExternalLinkProvider({
  open,
  chatId,
  picksPageContext = false,
  showBrowser,
  route,
  children,
}: {
  open: OpenWebsiteUrl
  chatId?: string
  /** Whether a page `open` sends lands in this chat's own Browser, which hands picked context to its composer. */
  picksPageContext?: boolean
  /** Opens this chat's Browser panel on a site its agent browsed. Absent where the chat has no Browser panel. */
  showBrowser?: ShowAgentBrowser
  /** The right click's choices; absent, the enclosing provider's are kept. */
  route?: LinkMenuRoute
  children: ReactNode
}) {
  const inherited = useContext(ExternalLinkContext)?.route
  const menuRoute = route ?? inherited
  const scopedOpen = useCallback((url: string) => open(url, chatId), [open, chatId])
  const scopedShow = useMemo(
    () => (showBrowser === undefined || chatId === undefined ? null : (site: string) => showBrowser(chatId, site)),
    [showBrowser, chatId],
  )
  const value = useMemo(
    () => ({ open: scopedOpen, chatId, picksPageContext, showBrowser: scopedShow, route: menuRoute }),
    [scopedOpen, chatId, picksPageContext, scopedShow, menuRoute],
  )
  return <ExternalLinkContext.Provider value={value}>{children}</ExternalLinkContext.Provider>
}

const LINK_CHOICE: Record<LinkTarget, { label: string; icon: IconSvgElement }> = {
  system: { label: 'Open in default browser', icon: SquareArrowUpRightIcon },
  full: { label: 'Open in Manor browser', icon: Globe02Icon },
  chat: { label: 'Open in chat browser', icon: SidebarRightIcon },
}

/**
 * The right click on a website link. `show` claims the click and opens the menu at the
 * pointer, or returns false where Manor has no Browser of its own (the web app, the phone
 * layout) or the link is no website, so the native behaviour stays.
 */
export function useLinkMenu(): { show: (url: string, x: number, y: number) => boolean; menu: ReactNode } {
  const scope = useContext(ExternalLinkContext)
  const [open, setOpen] = useState<{ url: string; x: number; y: number; targets: readonly LinkTarget[] } | null>(null)
  const show = (url: string, x: number, y: number) => {
    const targets = scope?.route?.targets(scope.chatId) ?? []
    if (targets.length === 0 || !isWebsiteUrl(url)) return false
    setOpen({ url, x, y, targets })
    return true
  }
  const menu = open === null ? null : (
    <ContextMenu x={open.x} y={open.y} onClose={() => setOpen(null)}
      items={[
        ...open.targets.map((target) => ({ ...LINK_CHOICE[target], onSelect: () => scope?.route?.openIn(open.url, target, scope.chatId) })),
        // The address itself, never the title a bare link shows in its place.
        { label: 'Copy link', icon: Copy01Icon, separatorBefore: true, onSelect: () => void copyText(open.url) },
      ]} />
  )
  return { show, menu }
}

/** The Browsing line's Show for this chat, or null where nothing on screen can show its browser. */
export function useShowAgentBrowser(): ((site: string) => void) | null {
  return useContext(ExternalLinkContext)?.showBrowser ?? null
}

/** The chat-scoped Browser opener, or null outside a chat; its result says whether it took the URL. */
export function useOpenWebsite(): ((url: string) => boolean) | null {
  return useContext(ExternalLinkContext)?.open ?? null
}

/** The chat whose Browser panel `useOpenWebsite` opens into, or undefined outside one. */
export function useLinkChatId(): string | undefined {
  return useContext(ExternalLinkContext)?.chatId
}

/** Whether this chat's Browser can pick page context from a page it opened. */
export function usePicksPageContext(): boolean {
  return useContext(ExternalLinkContext)?.picksPageContext ?? false
}

/**
 * One website-link policy for every surface. On the desktop a chat scopes the click
 * to its right rail Browser and every place outside a chat sends it to the full
 * Browser; a right click offers the choice. Other clients keep native anchor behaviour.
 */
export function ExternalLink({ onClick, onContextMenu, href, ...props }: ComponentPropsWithoutRef<'a'>) {
  const open = useOpenWebsite()
  const linkMenu = useLinkMenu()

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || href === undefined || !isWebsiteUrl(href)) return
    if (open?.(href) === true) event.preventDefault()
  }

  const handleContextMenu = (event: MouseEvent<HTMLAnchorElement>) => {
    onContextMenu?.(event)
    if (event.defaultPrevented || href === undefined) return
    if (!linkMenu.show(href, event.clientX, event.clientY)) return
    // The link's menu, not the card or row it sits in.
    event.preventDefault()
    event.stopPropagation()
  }

  return <><a {...props} href={href} onClick={handleClick} onContextMenu={handleContextMenu} />{linkMenu.menu}</>
}

export function isWebsiteUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

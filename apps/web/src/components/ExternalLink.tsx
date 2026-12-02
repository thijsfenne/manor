import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
} from 'react'

export type OpenWebsiteUrl = (url: string, chatId?: string) => boolean

export type ShowAgentBrowser = (chatId: string, site: string) => void

const ExternalLinkContext = createContext<{
  open: (url: string) => boolean
  chatId?: string
  picksPageContext: boolean
  showBrowser: ((site: string) => void) | null
} | null>(null)

export function ExternalLinkProvider({
  open,
  chatId,
  picksPageContext = false,
  showBrowser,
  children,
}: {
  open: OpenWebsiteUrl
  chatId?: string
  /** Whether a page `open` sends lands in this chat's own Browser, which hands picked context to its composer. */
  picksPageContext?: boolean
  /** Opens this chat's Browser panel on a site its agent browsed. Absent where the chat has no Browser panel. */
  showBrowser?: ShowAgentBrowser
  children: ReactNode
}) {
  const scopedOpen = useCallback((url: string) => open(url, chatId), [open, chatId])
  const scopedShow = useMemo(
    () => (showBrowser === undefined || chatId === undefined ? null : (site: string) => showBrowser(chatId, site)),
    [showBrowser, chatId],
  )
  const value = useMemo(
    () => ({ open: scopedOpen, chatId, picksPageContext, showBrowser: scopedShow }),
    [scopedOpen, chatId, picksPageContext, scopedShow],
  )
  return <ExternalLinkContext.Provider value={value}>{children}</ExternalLinkContext.Provider>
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
 * One website-link policy for every Markdown surface. A chat scopes the click to
 * its right rail Browser; surfaces without a chat and other clients keep native
 * anchor behaviour.
 */
export function ExternalLink({ onClick, href, ...props }: ComponentPropsWithoutRef<'a'>) {
  const open = useOpenWebsite()

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || href === undefined || !isWebsiteUrl(href)) return
    if (open?.(href) === true) event.preventDefault()
  }

  return <a {...props} href={href} onClick={handleClick} />
}

export function isWebsiteUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

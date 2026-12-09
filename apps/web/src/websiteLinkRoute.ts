import { BROWSER_HOME_SESSION_ID, type Chat, type DesktopBrowserBridge } from '@manor/contracts'
import { isWebsiteUrl } from './components/ExternalLink'
import { openWebsiteInBrowser } from './desktopBrowser'

/** Where a website link can open: the Mac's default browser, the full Browser, or the chat's own Browser panel. */
export type LinkTarget = 'system' | 'full' | 'chat'

/**
 * Whether a chat's rail offers its own Browser panel. The Browser place, a pair chat and
 * a Session its project thread started have none, see `chatRailItems`.
 */
export const hasOwnBrowserPanel = (chat: Pick<Chat, 'kind'>, roomSession: boolean): boolean =>
  chat.kind !== 'browser' && chat.kind !== 'pair' && !roomSession

export interface LinkRoute {
  browser: Pick<DesktopBrowserBridge, 'newTab' | 'navigate'> | undefined
  /** The chat the link sits in, or undefined for Mail, Knowledge and every other place outside a chat. */
  chat: Pick<Chat, 'id' | 'kind'> | undefined
  /** Whether the chat's panel is out of reach: a Session its project thread started, or a chat a subagent view covers. */
  roomSession: boolean
  phone: boolean
  showPanel: (chatId: string) => void
  showFullBrowser: () => void
  onFailure: (url: string) => void
}

/**
 * The places a website link can open from here, in menu order. Empty without the desktop
 * Browser (the web app, the phone layout), so the link keeps its native behaviour.
 */
export function linkTargets({ browser, chat, roomSession, phone }: Pick<LinkRoute, 'browser' | 'chat' | 'roomSession' | 'phone'>): LinkTarget[] {
  if (browser === undefined || phone) return []
  return chat !== undefined && hasOwnBrowserPanel(chat, roomSession) ? ['system', 'full', 'chat'] : ['system', 'full']
}

/** Open a website where the user chose. The default browser goes through the shell, as every other outside link does. */
export function openLinkIn(url: string, target: LinkTarget, route: LinkRoute): void {
  if (target === 'system') {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  if (route.browser === undefined) return
  const panelChat = target === 'chat' ? route.chat : undefined
  if (panelChat !== undefined) route.showPanel(panelChat.id)
  else route.showFullBrowser()
  void openWebsiteInBrowser(route.browser, panelChat?.id ?? BROWSER_HOME_SESSION_ID, url)
    .catch(() => route.onFailure(url))
}

/**
 * A plain click on a website: a new tab in the chat's own Browser panel, or else in the
 * full Browser, which the click switches to. Without the desktop Browser the link is not
 * claimed, so the anchor opens the system browser.
 */
export function routeWebsiteLink(url: string, route: LinkRoute): boolean {
  const targets = linkTargets(route)
  if (targets.length === 0 || !isWebsiteUrl(url)) return false
  openLinkIn(url, targets.includes('chat') ? 'chat' : 'full', route)
  return true
}

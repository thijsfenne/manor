import { createLinkTitleStore, type LinkTitle } from '@manor/client-runtime/link-titles'
import { useEffect, useSyncExternalStore } from 'react'

/** The page titles of every link on screen, fed by the workspace socket (`WorkspaceProvider`). */
export const linkTitles = createLinkTitleStore()

/** A bare link's page title, asked of the Mac once it shows; undefined while unknown, null when the page has none. */
export function useLinkTitle(url: string | undefined): LinkTitle {
  useEffect(() => {
    if (url !== undefined) linkTitles.want(url)
  }, [url])
  const read = () => (url === undefined ? undefined : linkTitles.get(url))
  return useSyncExternalStore(linkTitles.subscribe, read, read)
}

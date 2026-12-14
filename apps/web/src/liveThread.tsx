import { listFace } from '@manor/client-runtime/face-activity'
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'
import { liveThreadOf, NO_LIVE_WORKSPACE, type LiveWorkspace, type ThreadState } from './state'

const LiveWorkspaceContext = createContext<LiveWorkspace | null>(null)

/** Provided once at the root, so a view that draws streamed text can read it. */
export function LiveWorkspaceProvider({ live, children }: { live: LiveWorkspace; children: ReactNode }) {
  return <LiveWorkspaceContext.Provider value={live}>{children}</LiveWorkspaceContext.Provider>
}

/**
 * One chat's thread with its streamed text, rendering on every text frame of that chat
 * alone. Only the views that draw the text read it; everything else reads the quiet
 * workspace. Outside a provider it is the empty thread.
 */
export function useLiveThread(chatId: string | null): ThreadState {
  const live = useContext(LiveWorkspaceContext) ?? NO_LIVE_WORKSPACE
  const read = () => liveThreadOf(live, chatId)
  return useSyncExternalStore(live.subscribe, read, read)
}

/** Only a working DM face subscribes. A new token alone leaves the list alone. */
export function useDmAction(chatId: string | null) {
  const store = useContext(LiveWorkspaceContext)
  const live = chatId === null || !store ? NO_LIVE_WORKSPACE : store
  const read = () => chatId === null ? undefined : listFace(live.quiet().threads[chatId])
  return useSyncExternalStore(live.subscribe, read, read)
}

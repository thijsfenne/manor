import { createListedState, type ListedState } from '@manor/client-runtime/state'
import { useState } from 'react'

/**
 * The slices of the workspace the phone's lists read, the same object until one of them
 * moves, so a list memoized on it rebuilds only when its rows can change. The phone marks
 * no row as the open chat, so opening a chat leaves every list as it was, the three tabs
 * that stay mounted behind it included.
 */
export function useListed(workspace: ListedState): ListedState {
  const [listedOf] = useState(createListedState)
  return listedOf({ ...workspace, openChatId: null, pendingChatId: null })
}

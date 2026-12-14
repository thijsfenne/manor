import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

const subscribe = (changed: () => void) => {
  const subscription = AppState.addEventListener('change', changed)
  return () => subscription.remove()
}

/** A state the system has not named yet counts as in front: the app is starting. */
const active = () => AppState.currentState !== 'inactive' && AppState.currentState !== 'background'

/** Whether the app is in front, so motion nobody sees can wait. */
export const useAppActive = () => useSyncExternalStore(subscribe, active, active)

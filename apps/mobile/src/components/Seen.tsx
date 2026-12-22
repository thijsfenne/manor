import { useIsFocused } from 'expo-router'
import { createContext, useContext, type ReactNode } from 'react'

import { useAppActive } from '@/lib/useAppActive'
import { useRowInView } from './RowInView'

/** Outside a tab's screens, as in a sheet or the house menu, everything counts as in front. */
const ScreenInFrontContext = createContext(true)

/**
 * Tells a screen's content whether that screen is in front. The tabs and the screens under
 * an open chat stay mounted, so being mounted says nothing about being seen.
 */
export function ScreenInFront({ children }: { children: ReactNode }) {
  return <ScreenInFrontContext.Provider value={useIsFocused()}>{children}</ScreenInFrontContext.Provider>
}

/**
 * Whether the user can see this component move: the app and its screen are in front and its
 * list row is in view. Endless motion must wait on it. Reanimated commits the whole screen on
 * every frame anything animates, seen or not, so one forgotten loop keeps the phone awake.
 */
export function useSeen(): boolean {
  const app = useAppActive()
  const screen = useContext(ScreenInFrontContext)
  const row = useRowInView()
  return app && screen && row
}

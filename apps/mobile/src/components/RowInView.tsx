import { useViewabilityAmount, type ViewAmountToken, type ViewabilityConfig } from '@legendapp/list/react-native'
import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from 'react'

import type { RowsInView } from '@/lib/rowsInView'

/** Outside a list that tracks its rows, everything counts as on screen. */
const RowInViewContext = createContext(true)

/** Whether the list row around this component is on screen now. */
export const useRowInView = () => useContext(RowInViewContext)

/** What a list passes as `viewabilityConfig` so its rows can tell: any part on screen counts. */
export const ROW_VIEWABILITY: ViewabilityConfig = { viewAreaCoveragePercentThreshold: 0 }

/**
 * Tells what it wraps whether its list row is on screen. The list keeps a row mounted
 * long after it scrolled away, so being mounted says nothing about being near. Wrap the
 * whole row once: the list hears one such listener per row. The list needs
 * `ROW_VIEWABILITY`; without it every row reads as off screen.
 */
export function RowInView({ children }: { children: ReactNode }) {
  const [inView, setInView] = useState(false)
  useViewabilityAmount(useCallback((token: ViewAmountToken) => setInView(token.sizeVisible > 0), []))
  return <RowInViewContext.Provider value={inView}>{children}</RowInViewContext.Provider>
}

/** The same for a row of a `FlatList`, which reports its rows to `rows` (see `createRowsInView`) and has no hook per row. */
export function ItemInView({ rows, index, children }: { rows: RowsInView; index: number; children: ReactNode }) {
  const read = () => rows.has(index)
  const inView = useSyncExternalStore(rows.subscribe, read, read)
  return <RowInViewContext.Provider value={inView}>{children}</RowInViewContext.Provider>
}

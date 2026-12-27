import { createContext, type MutableRefObject } from 'react'
import type { Row } from '../state'

/**
 * Which rows a transcript already held once its history was in. A card asks at mount
 * whether it is new: one that arrives while the chat is open may announce itself, one
 * that was there on open, on reconnect or on scrolling back stays still.
 */
export interface RowArrivals {
  ready: boolean
  known: ReadonlySet<string>
}

export const RowArrivalsContext = createContext<MutableRefObject<RowArrivals> | null>(null)

/** What counts as the same row. A new version of a goal keeps its row's key, yet comes in as a new card at the foot. */
export const arrivalKey = (row: Row): string => row.kind === 'goal_card' ? `${row.key}:${row.plan.revision}` : row.key

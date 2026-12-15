import type { ThreadEvent } from './index.js'

/** Only the last completed reply can own a suggestion. Never look past a new draft sent,
 * a failed turn, a conversation boundary, or the start of another answer. */
export function predictionTurn(events: readonly ThreadEvent[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type === 'user_message' || event.type === 'agent_message') return
    if (event.type === 'system_note' && (event.contextBoundary || event.kind !== 'info')) return
    if (event.type === 'turn_result') {
      if (!event.driver || event.routineOutcome || event.routineExpired || event.quiet) return
      return event
    }
  }
}

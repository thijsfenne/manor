import type { RailSettings } from '@manor/contracts'

/** `ids` in the user's order; one the order does not hold follows, as it came. */
export function inSavedOrder<Id extends string>(saved: readonly string[], ids: readonly Id[]): Id[] {
  const known = saved.filter((id): id is Id => (ids as readonly string[]).includes(id))
  return [...new Set([...known, ...ids])]
}

/**
 * The full order after `id` takes the place of `target`: past it when it came from above,
 * before it when it came from below. Every other id keeps its neighbours, shown or not.
 */
export function movedTo(saved: readonly string[], ids: readonly string[], id: string, target: string): string[] {
  const order = [...new Set([...saved, ...ids])]
  const from = order.indexOf(id)
  const to = order.indexOf(target)
  if (from === -1 || to === -1) return order
  order.splice(from, 1)
  order.splice(to, 0, id)
  return order
}

/**
 * The destinations on screen, of those the host offers. One always stays: when every
 * offered one is hidden, as after a move to a host that offers fewer, the first shows.
 */
export function visibleDoors<Id extends string>(rail: RailSettings, offered: readonly Id[]): Id[] {
  const ordered = inSavedOrder(rail.doors, offered)
  const shown = ordered.filter((id) => !rail.hidden.includes(id))
  return shown.length > 0 ? shown : ordered.slice(0, 1)
}

export function withDoorShown(rail: RailSettings, id: string, shown: boolean): RailSettings {
  const others = rail.hidden.filter((hidden) => hidden !== id)
  return { ...rail, hidden: shown ? others : [...others, id] }
}

import { trackItemPhase, type Chat, type WorkHandoff, type Track, type TrackItem, type TrackItemPhase } from '@manor/contracts'
import type { Store } from './store.js'

/** One Session of a Track with its live records. */
export interface TrackSession {
  item: TrackItem
  handoff?: WorkHandoff
  chat?: Chat
  phase: TrackItemPhase
}

export async function trackSessions(store: Store, track: Track): Promise<TrackSession[]> {
  const handoffs = new Map((await store.workHandoffsFrom(track.chatId)).map((handoff) => [handoff.id, handoff]))
  return Promise.all(track.items.map(async (item) => {
    const handoff = item.handoffId === undefined ? undefined : handoffs.get(item.handoffId)
    const chat = handoff?.workChatId == null ? undefined : await store.getChat(handoff.workChatId)
    return { item, ...(handoff === undefined ? {} : { handoff }), ...(chat === undefined ? {} : { chat }), phase: trackItemPhase(item, handoff, chat) }
  }))
}

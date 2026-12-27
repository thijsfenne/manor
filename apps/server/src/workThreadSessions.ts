import { workThreadItemPhase, type Chat, type WorkHandoff, type WorkThread, type WorkThreadItem, type WorkThreadItemPhase } from '@manor/contracts'
import type { Store } from './store.js'

/** One Session of a thread with its live records. */
export interface WorkThreadSession {
  item: WorkThreadItem
  handoff?: WorkHandoff
  chat?: Chat
  phase: WorkThreadItemPhase
}

export async function workThreadSessions(store: Store, thread: WorkThread): Promise<WorkThreadSession[]> {
  const handoffs = new Map((await store.workHandoffsFrom(thread.chatId)).map((handoff) => [handoff.id, handoff]))
  return Promise.all(thread.items.map(async (item) => {
    const handoff = item.handoffId === undefined ? undefined : handoffs.get(item.handoffId)
    const chat = handoff?.workChatId == null ? undefined : await store.getChat(handoff.workChatId)
    return { item, ...(handoff === undefined ? {} : { handoff }), ...(chat === undefined ? {} : { chat }), phase: workThreadItemPhase(item, handoff, chat) }
  }))
}

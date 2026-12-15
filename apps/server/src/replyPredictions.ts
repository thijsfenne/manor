import { predictionTurn, type ThreadEvent } from '@manor/contracts'
import { predictReply } from './composerPrediction.js'
import type { SideAttempt } from './sideAttempts.js'
import type { Store } from './store.js'

const PLACEHOLDER = /(?<![\p{L}\p{N}_-])(?:@\S|\$\p{L})|\[(?:Image|Quote|Session) #\d+\]|\[redacted\]/u

/** Only plain messages the owner sent in this conversation are eligible. */
export function ownerRequest(event: ThreadEvent): string | null {
  if (event.type !== 'user_message' || event.dispatchState === 'pending') return null
  // Written by Manor, an agent or a routine, passed on from another chat, or typed by a guest.
  if (event.source !== undefined || event.authorAgentId !== undefined || event.forwardedFrom !== undefined ||
    event.confirmRequest !== undefined || event.mergeTrouble !== undefined || event.sender?.guest === true) return null
  // `instruction` says nothing here: the owner's own message carries one after a reaction.
  // Before that field existed Manor's wording stood in `text`, always behind this mark.
  if (event.text.startsWith('[Manor]')) return null
  const beside = [event.mentions, event.skillIds, event.images, event.files, event.documents, event.pageContexts, event.quotes, event.sessions]
  if (beside.some((list) => (list?.length ?? 0) > 0)) return null
  if (event.replyTo !== undefined || event.quote !== undefined || event.noteQuote !== undefined) return null
  const prompt = event.text.trim()
  return prompt === '' || PLACEHOLDER.test(prompt) ? null : prompt
}

type Message = { role: 'user' | 'assistant'; text: string }

/** Keep just the last exchange. Even unrelated turns can end with identical offers. */
export function conversationForPrediction(events: readonly ThreadEvent[], turnId: string): Message[] {
  const turn = predictionTurn(events)
  if (turn?.turnId !== turnId) return []
  let answer = ''
  for (let i = events.lastIndexOf(turn) - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type === 'system_note' && (event.contextBoundary || event.kind !== 'info')) break
    if (event.type === 'turn_result') break
    if (event.type === 'agent_message' && !answer) {
      if (event.turnId !== turnId || event.interrupted || !event.text.trim()) break
      answer = event.text.trim()
    } else if (event.type === 'user_message') {
      const request = ownerRequest(event)
      if (!answer || !request) break
      // Preserve the end of the answer where an offer or question usually appears.
      const text = request.length > 4000 ? request.slice(0, 1999) + '…' + request.slice(-2000) : request
      return [{ role: 'user', text }, { role: 'assistant', text: answer.slice(-(12_000 - text.length)) }]
    }
  }
  return []
}

/** Share pending and finished predictions across focus changes, remounts and
 * windows. No draft or prediction is persisted or broadcast. */
export class ReplyPredictions {
  private readonly answers = new Map<string, Promise<string | null>>()
  readonly active = new Set<string>()

  constructor(
    private readonly store: Pick<Store, 'loadNewestThread'>,
    private readonly attempts: Iterable<SideAttempt>,
    private readonly scratch: (id: string) => Promise<string>,
  ) {}

  async get(chatId: string, turnId: string): Promise<string | null> {
    const { events } = await this.store.loadNewestThread(chatId, 200)
    const turn = predictionTurn(events)
    if (turn?.turnId !== turnId) return null
    const key = JSON.stringify([chatId, turnId])
    const cached = this.answers.get(key)
    if (cached) return cached
    const attempt = [...this.attempts].find(a => a.runtime === turn.driver || a.runtime === 'mock')
    if (!attempt || this.active.size >= 3) return null
    const conversation = conversationForPrediction(events, turnId)
    if (!conversation.length) return null
    const id = 'prediction_' + turnId
    this.active.add(id)
    const result = this.scratch(id)
      .then(cwd => predictReply(attempt, cwd, id, conversation))
      .catch(() => null)
      .finally(() => this.active.delete(id))
    this.answers.set(key, result)
    if (this.answers.size > 128) this.answers.delete(this.answers.keys().next().value!)
    return result
  }
}

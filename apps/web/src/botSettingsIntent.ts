/**
 * Where a chat line asks Bot settings to open: View on "Updated its notes" opens the
 * Notes page, "Add to instructions" opens Instructions with the line ready to add. The
 * chat opens the panel through the usual door; the editor, wherever it is hosted, takes
 * the page the next time it mounts or hears this.
 */
export interface BotPageIntent {
  botId: string
  page: 'notes' | 'instructions'
  /** Only with Instructions: the rule a memory-off bot offered. */
  line?: string
}

let pending: BotPageIntent | null = null
const listeners = new Set<() => void>()

export function showBotPage(intent: BotPageIntent): void {
  pending = intent
  for (const listener of listeners) listener()
}

/** The page asked for this bot, once: taking it clears it. */
export function takeBotPage(botId: string): BotPageIntent | null {
  if (pending?.botId !== botId) return null
  const taken = pending
  pending = null
  return taken
}

export function subscribeBotPage(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

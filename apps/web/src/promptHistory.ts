import { historyPrompt, type ThreadEvent } from '@manor/contracts'

const MIN_PREFIX = 8

// Index the active transcript newest first. Switching chats replaces the whole index.
export function indexPrompts(events: readonly ThreadEvent[]) {
  const starts = new Map<string, { text: string; folded: string }[]>()
  const seen = new Set<string>()
  for (let i = events.length - 1; i >= 0; i--) {
    const text = historyPrompt(events[i]!)
    if (!text || text.length <= MIN_PREFIX) continue
    const folded = text.toLowerCase()
    if (seen.has(folded)) continue
    seen.add(folded)
    const prefix = folded.slice(0, MIN_PREFIX)
    const bucket = starts.get(prefix)
    if (bucket) bucket.push({ text, folded })
    else starts.set(prefix, [{ text, folded }])
  }
  return (draft: string) => {
    if (draft.trim().length < MIN_PREFIX) return ''
    const prefix = draft.toLowerCase()
    const match = starts.get(prefix.slice(0, MIN_PREFIX))?.find(({ folded }) =>
      folded.length > prefix.length && folded.startsWith(prefix))
    return match?.text.slice(draft.length) ?? ''
  }
}

export function acceptsPrompt(event: KeyboardEvent) {
  return (event.key === 'ArrowRight' || event.key === 'Tab') &&
    !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
}

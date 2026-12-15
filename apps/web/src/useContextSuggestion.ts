import { historyPrompt, type ThreadEvent } from '@manor/contracts'
import { useEffect, useMemo, useState } from 'react'

type Message = { role: 'user' | 'assistant'; text: string }
type Input = { messages: Message[]; draft: string }

declare global {
  interface Window {
    manorSuggestions?: { suggest(input: Input): Promise<string | null> }
  }
}

// Only conversational text. A skipped last message must not revive an older question.
export function recentMessages(events: readonly ThreadEvent[]): Message[] {
  const messages: Message[] = []
  for (let i = events.length - 1; i >= 0 && messages.length < 6; i--) {
    const event = events[i]!
    if (event.type !== 'agent_message' && event.type !== 'user_message') continue
    const text = event.type === 'user_message' ? historyPrompt(event) : !event.interrupted && event.text.trim()
    if (!text) break
    messages.unshift({ role: event.type === 'user_message' ? 'user' : 'assistant', text: text.slice(-600) })
  }
  return messages
}

// Leave explicit decisions to the user. An empty composer can only offer a question.
const permission = /\b(zal ik|mag ik|wil je dat ik|kan ik dit|ga je akkoord|akkoord|toestemming|bevestig|shall i|should i|may i|do you want me to|can i|approve|confirm|permission)\b/i
const sensitive = /\b(wachtwoord|inlogcode|pincode|password|passcode|secret|token|api[ _-]?key|verification code)\b/i

export function canSuggest(messages: Message[], draft: string) {
  const last = messages.at(-1)
  if (last?.role !== 'assistant' || sensitive.test(last.text) || sensitive.test(draft)) return false
  if (!draft) return /\?[”’"')* _]*$/.test(last.text) && !permission.test(last.text)
  return draft.length <= 200 && /[\p{L}\p{N}]/u.test(draft) &&
    !/[\r\n@$]|^\s*\/|[.!?]\s*$/.test(draft)
}

export function suggestionSuffix({ messages, draft }: Input, answer: string | null) {
  const text = answer?.trim()
  if (!text || text.length > 200 || sensitive.test(text) || /[@$<>\u0000-\u001f]|^\/|https?:|\[Manor\]/i.test(text)) return ''
  const folded = text.toLowerCase()
  if (messages.some(message => message.text.toLowerCase().endsWith(folded))) return ''
  if (!draft && (!text.endsWith('?') || /^(ja|nee|yes|no|ok|prima|sure|akkoord)\b/i.test(text))) return ''
  if (!folded.startsWith(draft.toLowerCase())) return ''
  return text.slice(draft.length)
}

export function useContextSuggestion(events: readonly ThreadEvent[] | undefined, draft: string) {
  const messages = useMemo(() => events && recentMessages(events), [events])
  const [result, setResult] = useState<{ events: readonly ThreadEvent[]; draft: string; suffix: string }>()
  useEffect(() => {
    const bridge = typeof window !== 'undefined' && window.manorSuggestions
    if (!events || !messages || !bridge || !canSuggest(messages, draft)) return
    let stale = false
    const timer = setTimeout(async () => {
      const input = { messages, draft }
      const answer = await bridge.suggest(input).catch(() => null)
      if (!stale) setResult({ events, draft, suffix: suggestionSuffix(input, answer) })
    }, draft ? 240 : 0)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [events, messages, draft])
  return result && result.events === events && result.draft === draft ? result.suffix : ''
}

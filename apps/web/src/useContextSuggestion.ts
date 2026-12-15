import { predictionTurn, type ThreadEvent } from '@manor/contracts'
import { createContext, useContext, useEffect, useState } from 'react'

export type PredictionTarget = { chatId: string; turnId: string }
export type RequestPrediction = (chatId: string, turnId: string, receive: (text: string | null) => void) => () => void
export const PredictionContext = createContext<RequestPrediction | undefined>(undefined)

export function predictionTarget(chatId: string, events: readonly ThreadEvent[]) {
  const turn = predictionTurn(events)
  return turn && { chatId, turnId: turn.turnId }
}

/** A draft can reveal or hide a suffix. It never leaves this component for prediction. */
export function useContextSuggestion(target: PredictionTarget | undefined, draft: string) {
  const request = useContext(PredictionContext)
  const [answer, setAnswer] = useState<PredictionTarget & { text: string | null }>()
  const chatId = target?.chatId
  const turnId = target?.turnId
  // Opening a restored draft must not start a subscription job. Once requested,
  // keep listening as the user types so a matching late answer can still appear.
  const [pending, setPending] = useState<PredictionTarget>()
  const current = answer?.chatId === chatId && answer?.turnId === turnId
  const eligible = !draft || (pending?.chatId === chatId && pending?.turnId === turnId)
  useEffect(() => {
    if (!request || !chatId || !turnId || current || !eligible) {
      setPending(undefined)
      return
    }
    setPending({ chatId, turnId })
    return request(chatId, turnId, text => setAnswer({ chatId, turnId, text }))
  }, [chatId, turnId, request, current, eligible])
  if (!current || !answer?.text) return ''
  return answer.text.toLowerCase().startsWith(draft.toLowerCase()) ? answer.text.slice(draft.length) : ''
}

export function acceptsPrompt(event: KeyboardEvent) {
  return (event.key === 'ArrowRight' || event.key === 'Tab') &&
    !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
}

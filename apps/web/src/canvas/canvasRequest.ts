import type { RequestEvents, RequestResponse } from '../useRequest'

/** How long a canvas request waits for the server's answer before it is given up. */
const ANSWER_TIMEOUT_MS = 15_000

/** No answer came, or nothing left at all: the request may be tried again, unlike one the server refused. */
export class UnansweredError extends Error {}

/**
 * One canvas request from send to its own answer. `read` picks the value out of the answer
 * that carries this request's id; a notice with that id rejects with its text, and the
 * caller shows it in place. `words` are what the user reads when no answer can come.
 */
export function canvasRequest<Value>(
  events: RequestEvents,
  send: (requestId: string) => boolean,
  read: (response: RequestResponse) => Value | undefined,
  words: { unanswered: string; offline: string },
) {
  return new Promise<Value>((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const settle = () => {
      stop()
      clearTimeout(timer)
    }
    const stop = events.subscribe((response) => {
      if (response.requestId !== requestId) return undefined
      const value = read(response)
      if (value !== undefined) {
        settle()
        resolve(value)
      } else if (response.type === 'notice') {
        settle()
        reject(new Error(response.text))
        return true
      }
      return undefined
    })
    const timer = setTimeout(() => {
      stop()
      reject(new UnansweredError(words.unanswered))
    }, ANSWER_TIMEOUT_MS)
    if (!send(requestId)) {
      settle()
      reject(new UnansweredError(words.offline))
    }
  })
}

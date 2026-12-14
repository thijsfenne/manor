import type { ThreadEvent } from './index.js'

/** The longest prompt the history keeps, in UTF-16 units. */
export const PROMPT_HISTORY_MAX_CHARS = 500

const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/
/**
 * What only means something in the message it was sent with: an agent or file mention
 * (`@name`, `@folder/file`), a skill (`$name`), a numbered picture, quote or Session, and
 * the mark the store leaves in place of a credential. Read without the roster or the skill
 * list, so an unknown `@name` counts too; an email address and an amount stay words.
 */
const PLACEHOLDER = /(?<![\p{L}\p{N}_-])(?:@\S|\$\p{L})|\[(?:Image|Quote|Session) #\d+\]|\[redacted\]/u

/**
 * The prompt this event adds to the desktop's prompt history, or null. Only words the owner
 * typed and sent by themselves count. The server reads stored messages through this and the
 * web reads live ones, so the two never disagree.
 */
export function historyPrompt(event: ThreadEvent): string | null {
  if (event.type !== 'user_message') return null
  // Written by Manor, an agent or a routine, passed on from another chat, or typed by a guest.
  if (event.source !== undefined || event.authorAgentId !== undefined || event.forwardedFrom !== undefined ||
    event.confirmRequest !== undefined || event.mergeTrouble !== undefined || event.sender?.guest === true) return null
  // `instruction` says nothing here: the owner's own message carries one after a reaction.
  // Before that field existed Manor's wording stood in `text`, always behind this mark.
  if (event.text.startsWith('[Manor]')) return null
  const beside = [event.mentions, event.skillIds, event.images, event.files, event.documents, event.pageContexts, event.quotes, event.sessions]
  if (beside.some((list) => (list?.length ?? 0) > 0)) return null
  if (event.replyTo !== undefined || event.quote !== undefined || event.noteQuote !== undefined) return null
  if (event.text.length > PROMPT_HISTORY_MAX_CHARS) return null
  const prompt = event.text.trim()
  return prompt === '' || LINE_BREAK.test(prompt) || PLACEHOLDER.test(prompt) ? null : prompt
}

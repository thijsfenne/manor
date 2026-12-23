import type { ThreadEvent } from '@manor/contracts'

/**
 * What stands for a signed link in a chat's stored copy. The links the server signs for
 * pictures and files may not reach the disk, but an event image without a source does not
 * fit the wire contract and a file without one reads as gone. This names no file, so
 * nothing is ever fetched from it: a surface holds the picture's place until the server
 * has sent the event again with its link (`openChatRequest`).
 */
export const UNLINKED_SRC = 'manor-unlinked:'

/** Whether a picture or file came from a stored copy and still waits for its link. */
export const isUnlinked = (src: string | undefined): boolean => src === UNLINKED_SRC

/** Whether an event holds a picture or file that still waits for its link. */
export function hasUnlinkedMedia(event: ThreadEvent): boolean {
  if (event.type === 'file_delivery') return isUnlinked(event.file.src)
  if (event.type === 'user_message') {
    return event.images?.some((image) => isUnlinked(image.src)) === true || event.documents?.some((document) => isUnlinked(document.src)) === true
  }
  if (event.type === 'agent_message' || event.type === 'tool_use') return event.images?.some((image) => isUnlinked(image.src)) === true
  return false
}

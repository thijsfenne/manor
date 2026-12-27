import type { StagedFile } from '@manor/client-runtime/attachments'
import type { ChatMode, ChatOverride, ImageAttachment } from '@manor/contracts'

/** Everything the user chose on the new-chat screen that `create_chat` carries. */
export interface NewChatForm {
  projectId: string
  mode: ChatMode
  text: string
  images: ImageAttachment[]
  files: StagedFile[]
  pins: Record<string, ChatOverride>
}

export interface SentNewChat {
  requestId: string
  form: NewChatForm
}

/**
 * The request id for this Send. An unchanged form asks under the id it was last sent with,
 * so the Mac answers with the chat it made if only its confirmation was lost. A changed form
 * is another chat. So is one the Mac refused: its notice still stands under the old id and
 * would refuse the new request at once.
 */
export function newChatRequestId(last: SentNewChat | null, form: NewChatForm, refusedId: string | undefined): string {
  if (last !== null && last.requestId !== refusedId && JSON.stringify(last.form) === JSON.stringify(form)) return last.requestId
  return `mobile-chat-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

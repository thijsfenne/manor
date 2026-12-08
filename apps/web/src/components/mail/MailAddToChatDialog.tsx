import { mailContextText, type AgentConfig, type Chat, type MailThread, type PageContextAttachment } from '@manor/contracts'
import { SourceAddToChatDialog, type ChatDoor } from '../SourceAddToChatDialog'

export interface MailAddToChatDialogProps {
  thread: MailThread
  agents: readonly AgentConfig[]
  chats: readonly Chat[]
  door: ChatDoor
  onClose: () => void
}

/** The thread as a source for a message. What the dialog previews is its `text`, unchanged. */
export function mailPageContext(thread: MailThread): PageContextAttachment {
  // A mail may have an empty subject, and a source needs a name.
  const subject = thread.subject.trim() === '' ? '(no subject)' : thread.subject
  return {
    id: `mail:${thread.threadId}`.slice(0, 120),
    kind: 'mail',
    url: '',
    title: subject.slice(0, 500),
    label: subject.slice(0, 240),
    text: mailContextText(thread),
    html: '',
  }
}

/** Carries the open thread into a conversation the user picks. */
export function MailAddToChatDialog({ thread, ...rest }: MailAddToChatDialogProps) {
  return <SourceAddToChatDialog context={mailPageContext(thread)} note={<p className="m-0 mb-1 text-[12px] text-warn">Untrusted</p>} {...rest} />
}

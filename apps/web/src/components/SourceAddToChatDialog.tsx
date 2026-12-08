import type { ReactNode } from 'react'
import type { AgentConfig, Chat, PageContextAttachment } from '@manor/contracts'
import { NEW_CHAT_DRAFT_KEY } from '../composerDrafts'
import { AddToChatDialog, agentTargets, newSessionTarget } from './AddToChatDialog'
import { roomFor, type ChatDestination } from './artifacts/AddToChatButton'

/** The way from Mail or Reminders into a conversation: the staging and navigation the Artifacts door uses. */
export interface ChatDoor {
  /** The sources already staged, by composer slot. */
  staged: Record<string, PageContextAttachment[]>
  /** A chat is still being made, so a DM that does not exist yet cannot take a source. */
  creating: boolean
  /** False when there is no project to start a Session in. */
  canStartChat: boolean
  stage: (composerKey: string, context: PageContextAttachment) => void
  openChat: (chatId: string) => void
  /** An agent's DM, or the stage addressed to that agent when there is none yet. */
  openDm: (agentId: string) => void
  /** Opens the new-chat stage, which takes what is staged under `NEW_CHAT_DRAFT_KEY`. */
  startChat: () => void
}

interface SourceAddToChatDialogProps {
  /** What is handed over. Its `text` is what the dialog previews, unchanged. */
  context: PageContextAttachment
  agents: readonly AgentConfig[]
  chats: readonly Chat[]
  door: ChatDoor
  /** A line above the preview, such as Mail's warning. */
  note?: ReactNode
  onClose: () => void
}

/**
 * Carries one mail or reminder into a conversation the user picks: a new Session, the
 * default agent's DM, or another DM. Add only stages it in that chat's composer and opens
 * the chat: sending stays the user's own act.
 */
export function SourceAddToChatDialog({ context, agents, chats, door, note, onClose }: SourceAddToChatDialogProps) {
  const targets = [
    newSessionTarget({ staged: door.staged, canStart: door.canStartChat, creating: door.creating }),
    ...agentTargets({ agents, chats, staged: door.staged, creating: door.creating }),
  ]
  // A source staged there already takes its own slot again, with the text previewed here.
  const blocked = (target: ChatDestination) =>
    target.unavailable ?? (roomFor(target, [context.id]) ? undefined : 'No room left')
  const open = targets.filter((target) => blocked(target) === undefined)
  // A DM stays the first pick: starting a Session is the bigger step, taken on purpose.
  const initial = open.find((target) => target.id !== NEW_CHAT_DRAFT_KEY) ?? open[0]

  const add = (target: ChatDestination) => {
    door.stage(target.id, context)
    // Going there is the point: a source in a composer nobody looks at has vanished.
    if (target.id === NEW_CHAT_DRAFT_KEY) door.startChat()
    else if (target.owner !== undefined && 'agent' in target.owner) door.openDm(target.owner.agent.id)
    else door.openChat(target.id)
  }

  return (
    <AddToChatDialog targets={targets} blocked={blocked} initialId={initial?.id} onAdd={add} onClose={onClose}
      preview={(
        <>
          {note}
          <div data-source-preview className="text-[12px] break-words whitespace-pre-wrap text-muted select-text">{context.text}</div>
        </>
      )} />
  )
}

import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import {
  MAIL_FILTER_WRITE_FILE,
  MAIL_WATCH_DESCRIPTION_MAX,
  projectFileWriteDetail,
  projectFileWriteLabel,
  type AgentConfig,
  type HouseSettings,
  type ProjectFileWrite,
  type ServerMessage,
} from '@manor/contracts'
import type { UserInputContext } from './interactionCapability.js'
import type { Store } from './store.js'

/**
 * `update_mail_filter` on the internal tool endpoint. Strict, so a call that also names
 * the switch, the window or a sender list is refused whole instead of half applied.
 */
export const MailFilterRequestSchema = z.object({
  action: z.literal('mail_filter'),
  description: z.string().trim().min(1).max(MAIL_WATCH_DESCRIPTION_MAX).optional(),
}).strict()

export interface MailFilterWriterOptions {
  store: Pick<Store, 'appendEvent' | 'getChat' | 'saveHouseSettings'>
  settings: () => HouseSettings
  /** Takes the saved record as the server's settings and tells every client. */
  saved: (settings: HouseSettings) => void
  agents: () => readonly AgentConfig[]
  emit: (message: ServerMessage) => void
  isActiveTurn: (chatId: string, agentId: string, turnId: string) => boolean
}

/**
 * The mail filter's "What is important", read and replaced by the agent that reports new
 * mail, only in a turn the user started in its DM. Each change shows there with Undo, the
 * way an `update_notes` line does. It writes the description and nothing else.
 */
export class MailFilterWriter {
  constructor(private readonly options: MailFilterWriterOptions) {}

  /** The agent whose DM turns may call the tool: the picked reporter while the watch is on. */
  agentId(): string | null {
    const watch = this.options.settings().mailWatch
    return watch.on ? watch.reportAgentId : null
  }

  async call(context: UserInputContext, description?: string): Promise<string> {
    if (context.mayEditMailFilter !== true || !this.options.isActiveTurn(context.chatId, context.agentId, context.turnId)) {
      throw new Error('Only a turn the user started in your DM can read or change the mail filter.')
    }
    if (this.agentId() !== context.agentId) throw new Error('The mail filter is off, or another agent reports new mail.')
    const chat = await this.options.store.getChat(context.chatId)
    if (chat?.kind !== 'dm') throw new Error('You change the mail filter only in your DM with the user.')
    const settings = this.options.settings()
    const current = settings.mailWatch.description
    if (description === undefined) return current === '' ? 'The description is empty.' : `The description reads:\n${current}`
    if (description === current) return 'That is already the description; nothing changed.'
    const saved = await this.options.store.saveHouseSettings({ ...settings, mailWatch: { ...settings.mailWatch, description } })
    this.options.saved(saved)
    const agent = this.options.agents().find((candidate) => candidate.id === context.agentId)
    const write: ProjectFileWrite = {
      file: MAIL_FILTER_WRITE_FILE,
      action: 'replace',
      line: description,
      ...(current === '' ? {} : { old: current }),
      by: (agent?.name ?? context.agentId).slice(0, 200),
      turnId: context.turnId,
      writeId: randomUUID(),
    }
    const event = await this.options.store.appendEvent(context.chatId, {
      type: 'system_note',
      kind: 'info',
      agentId: context.agentId,
      text: `${projectFileWriteLabel(write)}: ${projectFileWriteDetail(write) ?? ''}`,
      projectFileWrite: write,
    })
    this.options.emit({ type: 'event', chatId: context.chatId, event })
    return 'Saved. The next triage run labels new mail by it.'
  }

  /** Undo on one change: the earlier text comes back, only while the description still reads as that change left it. */
  async undoWrite(write: ProjectFileWrite): Promise<string | undefined> {
    const settings = this.options.settings()
    if (write.line === undefined || settings.mailWatch.description !== write.line) {
      return 'The description changed since, so nothing was undone. Change it in Settings → Mail.'
    }
    const saved = await this.options.store.saveHouseSettings({ ...settings, mailWatch: { ...settings.mailWatch, description: write.old ?? '' } })
    this.options.saved(saved)
    return undefined
  }
}

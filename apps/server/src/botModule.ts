import type { BotConfig, ClientMessage, ServerMessage, SkillConfig } from '@manor/contracts'
import { checkBotDraft } from './botDraft.js'
import { BotInterviews, INSTRUCTIONS_CLOSED } from './botInterview.js'
import type { Store } from './store.js'

type BotMessage = Extract<ClientMessage, { type: 'save_bot' | 'delete_bot' }>

type BotStore = Pick<
  Store,
  | 'clearSession'
  | 'deleteBot'
  | 'getProject'
  | 'listChats'
  | 'listRoutines'
  | 'loadRoster'
  | 'saveBot'
>

interface BotModuleOptions {
  store: BotStore
  bots: () => readonly BotConfig[]
  setBots: (bots: readonly BotConfig[]) => void
  skills?: () => readonly SkillConfig[]
  broadcast: (message: ServerMessage) => void
  discardRoutineWork: (botId: string) => Promise<string[]>
  broadcastRoutines: () => Promise<void>
  broadcastDirectory: () => Promise<void>
  /** Opens a new chat bot's DM on the interview that writes its instructions. */
  startInterview?: (bot: BotConfig) => Promise<void>
  onChatsDeleted?: (chatIds: readonly string[]) => void
  /** The roster was published, so what is saved per bot can follow it. */
  onRoster?: (bots: readonly BotConfig[]) => Promise<void>
}

/**
 * Owns the live persona household. Validation, relational guards, session resets,
 * delete cascades and roster publication all cross this one interface.
 */
export class BotModule {
  /** Open interviews, each the one path by which a bot writes its own instructions. */
  readonly interviews = new BotInterviews()

  constructor(private readonly options: BotModuleOptions) {}

  document(): ServerMessage {
    return { type: 'roster', bots: [...this.options.bots()] }
  }

  /** Publishes the roster when a write outside Manor changed it; an unchanged roster is a no-op. */
  async refresh(): Promise<void> {
    const bots = await this.options.store.loadRoster()
    if (JSON.stringify(bots) === JSON.stringify(this.options.bots())) return
    await this.publish(bots)
  }

  /** Reloads after a confirmed write, including derived ids and chief-of-staff changes. */
  async reload(): Promise<void> {
    await this.publish(await this.options.store.loadRoster())
  }

  async handle(
    message: BotMessage,
    reply: (message: ServerMessage) => void,
    ack: () => void,
  ): Promise<void> {
    switch (message.type) {
      case 'save_bot': {
        const previous = message.bot.id === undefined
          ? undefined
          : this.options.bots().find((bot) => bot.id === message.bot.id)
        const checked = checkBotDraft(message.bot, this.options.bots())
        if (!checked.ok) {
          reply({ type: 'notice', kind: 'error', text: checked.message })
          return
        }
        if (message.interview === true && (checked.draft.id !== undefined || checked.draft.placement === 'session')) {
          reply({ type: 'notice', kind: 'error', text: 'Only a new bot with a DM starts with an interview.' })
          return
        }
        const skillIds = [...new Set(checked.draft.skillIds ?? [])]
        const unknownSkill = skillIds.find(
          (skillId) => !(this.options.skills?.() ?? []).some((skill) => skill.id === skillId),
        )
        if (unknownSkill !== undefined) {
          reply({ type: 'notice', kind: 'error', text: `$${unknownSkill} is not an imported skill, so it cannot be attached.` })
          return
        }
        if (checked.draft.placement === 'session' && previous?.placement !== 'session') {
          const group = (await this.options.store.listChats()).find((chat) =>
            chat.kind === 'group' && chat.memberIds.includes(previous?.id ?? ''))
          const routine = (await this.options.store.listRoutines()).find((row) => row.botId === previous?.id)
          if (group !== undefined || routine !== undefined) {
            reply({ type: 'notice', kind: 'error', text: 'Remove this bot from groups and routines before moving it to Sessions.' })
            return
          }
        }
        const saved = await this.options.store.saveBot({ ...checked.draft, skillIds })
        await this.reload()
        // The bot stands on its starter instructions either way, so a failed start costs only the interview.
        if (message.interview === true) {
          await this.options.startInterview?.(saved).catch((error: unknown) => console.warn('[manor] the interview could not start', error))
        }
        ack()
        return
      }
      case 'delete_bot': {
        if (!this.options.bots().some((bot) => bot.id === message.botId)) {
          reply({
            type: 'notice',
            kind: 'error',
            text: `There is no bot to delete: ${message.botId} is not on the roster.`,
          })
          return
        }
        const deletedRunIds = await this.options.discardRoutineWork(message.botId)
        await this.options.store.deleteBot(message.botId)
        this.options.onChatsDeleted?.(deletedRunIds)
        await this.reload()
        await this.options.broadcastRoutines()
        await this.options.broadcastDirectory()
        ack()
        return
      }
    }
  }

  /**
   * The interview's one write of the bot's instructions (bot setup 2/4). Refused unless
   * the bot's interview is open; the write closes it, so a second one is refused too.
   */
  async writeInstructions(botId: string, instructions: string): Promise<void> {
    const bot = this.options.bots().find((row) => row.id === botId)
    const kickoffId = bot === undefined ? undefined : this.interviews.claim(botId)
    if (bot === undefined || kickoffId === undefined) throw new Error(INSTRUCTIONS_CLOSED)
    try {
      await this.options.store.saveBot({ ...bot, character: instructions })
    } catch (error: unknown) {
      // Nothing was written, so the interview keeps its one write; its turn's end still closes it.
      this.interviews.begin(botId, kickoffId)
      throw error
    }
    await this.reload()
  }

  private async publish(bots: readonly BotConfig[]): Promise<void> {
    this.options.setBots(bots)
    this.options.broadcast({ type: 'roster', bots: [...bots] })
    await this.options.onRoster?.(bots)
  }
}

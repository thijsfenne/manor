import type { BotConfig, McpServerConfig, Routine, SkillConfig } from '@manor/contracts'

/** The read-only lists behind a bot's overview, as the route segment names them. */
export const BOT_LISTS = ['tasks', 'skills', 'connectors'] as const
export type BotList = (typeof BOT_LISTS)[number]

export const isBotList = (value: string | undefined): value is BotList =>
  BOT_LISTS.some((list) => list === value)

interface HouseLists {
  chats: readonly { id: string; kind: string; memberIds: readonly string[] }[]
  bots: readonly BotConfig[]
  routines: readonly Routine[]
  skills: readonly SkillConfig[]
  mcpServers: readonly McpServerConfig[]
}

/** The persona a DM talks to, or undefined once the chat or the persona is gone. */
export function botOfDm(house: Pick<HouseLists, 'chats' | 'bots'>, chatId: string): BotConfig | undefined {
  const chat = house.chats.find((candidate) => candidate.id === chatId)
  if (chat?.kind !== 'dm') return undefined
  return house.bots.find((bot) => bot.id === chat.memberIds[0])
}

/**
 * What one bot holds, read from the house lists the phone already keeps: the tasks
 * she answers, the skills and the connectors attached to her. A skill or server the
 * Mac no longer has is left out, as the Mac's own counts leave it out.
 */
export function botHoldings(house: Omit<HouseLists, 'chats' | 'bots'>, bot: BotConfig) {
  const skillIds = new Set(bot.skillIds ?? [])
  const serverIds = new Set(bot.mcpServers.map((attachment) => attachment.serverId))
  return {
    tasks: house.routines.filter((routine) => routine.botId === bot.id),
    skills: house.skills.filter((skill) => skillIds.has(skill.id)),
    connectors: house.mcpServers.filter((server) => serverIds.has(server.id)),
  }
}

import type { BotConfig, McpServerConfig, Routine, SkillConfig } from '@manor/contracts'
import { describe, expect, it } from 'vitest'

import { botHoldings, botOfDm, isBotList } from './botOverview'

const bot = (id: string, extra: Partial<BotConfig> = {}) => ({ id, name: id, mcpServers: [], ...extra }) as unknown as BotConfig

describe('botOfDm', () => {
  const bots = [bot('marlow'), bot('sage')]
  it('names the persona a DM talks to', () => {
    expect(botOfDm({ chats: [{ id: 'dm', kind: 'dm', memberIds: ['sage'] }], bots }, 'dm')?.id).toBe('sage')
  })
  it('has none for another kind of chat or a deleted persona', () => {
    expect(botOfDm({ chats: [{ id: 'g', kind: 'group', memberIds: ['sage'] }], bots }, 'g')).toBeUndefined()
    expect(botOfDm({ chats: [{ id: 'dm', kind: 'dm', memberIds: ['gone'] }], bots }, 'dm')).toBeUndefined()
  })
})

describe('botHoldings', () => {
  it('keeps her own tasks and only attached skills and servers the house still has', () => {
    const marlow = bot('marlow', {
      skillIds: ['notes', 'gone'],
      mcpServers: [{ serverId: 'linear', disabledTools: [] }, { serverId: 'removed', disabledTools: [] }],
    })
    const held = botHoldings({
      routines: [{ id: 'r1', botId: 'marlow' }, { id: 'r2', botId: 'sage' }] as Routine[],
      skills: [{ id: 'notes' }, { id: 'other' }] as SkillConfig[],
      mcpServers: [{ id: 'linear' }, { id: 'figma' }] as McpServerConfig[],
    }, marlow)
    expect(held.tasks.map((routine) => routine.id)).toEqual(['r1'])
    expect(held.skills.map((skill) => skill.id)).toEqual(['notes'])
    expect(held.connectors.map((server) => server.id)).toEqual(['linear'])
  })
})

describe('isBotList', () => {
  it('accepts the three list segments only', () => {
    expect(['tasks', 'skills', 'connectors', 'files', undefined].map(isBotList)).toEqual([true, true, true, false, false])
  })
})

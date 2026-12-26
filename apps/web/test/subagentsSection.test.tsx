import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SubagentPolicy } from '@manor/contracts'

vi.mock('../src/useOffModels', () => ({ useOffModels: () => [] }))
const { SubagentsSection } = await import('../src/components/bots/SubagentsSection')

const policy = { models: ['claude-opus-5-6'], efforts: ['high'], personas: {} } as unknown as SubagentPolicy

describe('subagents of one bot', () => {
  it('offers the restriction to a bot on any provider, as every provider can start subagents', () => {
    const html = renderToStaticMarkup(<SubagentsSection botId="grok-bot" policy={policy} own={undefined} onChange={() => {}} />)
    expect(html).toContain('Restrict for this bot')
    expect(html).not.toContain('Only Claude and Codex')
  })
})

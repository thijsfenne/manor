import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SubagentPolicy } from '@manor/contracts'

vi.mock('../src/useOffModels', () => ({ useOffModels: () => [] }))
const { SubagentsSection } = await import('../src/components/agents/SubagentsSection')

const policy = { models: ['claude-opus-5-6'], efforts: ['high'], personas: {} } as unknown as SubagentPolicy

describe('subagents of one agent', () => {
  it('offers the restriction to an agent on any provider, as every provider can start subagents', () => {
    const html = renderToStaticMarkup(<SubagentsSection agentId="grok-agent" policy={policy} own={undefined} onChange={() => {}} />)
    expect(html).toContain('Restrict for this agent')
    expect(html).not.toContain('Only Claude and Codex')
  })
})

import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentDraft } from '@manor/contracts'
import { AgentFacePage } from '../src/components/agents/AgentFacePage'
import { BLOB_SHAPES } from '../src/blobShapes'

/** A name whose sun has rays that stand out by only a short tip, which once took the page down. */
const glass: AgentDraft = {
  id: 'p20', name: 'p20', color: '#8B7EC8', character: '', driver: 'claude', model: 'claude-opus-5-5',
  effort: 'high', mcpServers: [], skillIds: [], memoryScope: true,
  role: '', description: '', mentionAllowlist: [], isCos: false, avatarShape: 'round', avatarFinish: 'glass',
}

let renderer: ReactTestRenderer | undefined

function Page() {
  const [draft, setDraft] = useState(glass)
  return <AgentFacePage draft={draft} onChange={(patch) => setDraft((held) => ({ ...held, ...patch }))} />
}

afterEach(() => act(() => renderer?.unmount()))

describe('the Face page of a glass agent', () => {
  it('opens with a tile for every shape, and wears the sun when it is picked', () => {
    act(() => { renderer = create(<Page />) })
    const tile = (label: string) => renderer!.root.findByProps({ 'aria-label': `Shape: ${label}` })
    for (const { label } of BLOB_SHAPES) expect(tile(label).props['aria-pressed'], label).toBe(label === 'Round')
    act(() => tile('Sun').props.onClick())
    expect(tile('Sun').props['aria-pressed']).toBe(true)
    expect(tile('Round').props['aria-pressed']).toBe(false)
  })
})

import type { SubagentSummary } from '@manor/contracts'
import type { ChatSubagent } from '@manor/client-runtime/turn-trace'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionAgents } from '../src/components/session/SessionAgents'

type State = SubagentSummary['state']

const helper = (key: string): ChatSubagent => ({
  step: {
    kind: 'tool', key, toolCallId: key, tool: 'Task', status: 'done', startedAt: 0,
    subagent: { title: `Task ${key}`, childChatId: key },
  } as unknown as ChatSubagent['step'],
  steps: [],
  turnKey: 't',
  agentId: 'a',
  turnRunning: false,
})
/** The states in launch order; the panel gets its subagents newest first. */
const section = (states: Record<string, State>) => (
  <SessionAgents
    subagents={Object.keys(states).map(helper).reverse()}
    summary={(id) => ({ id, state: states[id], driver: 'claude', model: 'claude-haiku-5-5', effort: 'high', startedAt: 0, endedAt: 1000 } as unknown as SubagentSummary)}
    onOpen={() => {}}
    onStop={() => true}
  />
)
const render = (states: Record<string, State>) => renderToStaticMarkup(section(states))
const titles = (html: string) => [...html.matchAll(/>Task (\w+)</g)].map((match) => match[1])
const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`t${index}`, 'done' as State]))

let tree: ReactTestRenderer | undefined
afterEach(() => {
  act(() => tree?.unmount())
  tree = undefined
  vi.useRealTimers()
})

describe('the Session panel Agents section', () => {
  it('lists running, then failed, then the rest in launch order, under a plain title', () => {
    const html = render({ a: 'done', b: 'cancelled', c: 'failed', d: 'done', e: 'running' })
    expect(titles(html)).toEqual(['e', 'c', 'a', 'b', 'd'])
    expect(html).toMatch(/<h3[^>]*>Agents<\/h3>/)
    expect(html).not.toContain('aria-expanded')
  })

  it('draws every title the same, whatever the state', () => {
    const html = render({ a: 'done', b: 'cancelled', c: 'failed', d: 'running' })
    expect(new Set([...html.matchAll(/<span class="([^"]*)">Task \w</g)].map((match) => match[1])).size).toBe(1)
  })

  it('ties several rows to the title with a branch each, and one without a line', () => {
    expect(render({ a: 'done', b: 'done' })).toContain('d="M7 0V47M7 11q0 7 7 7H18M7 47q0 7 7 7H18"')
    const one = render({ a: 'running' })
    expect(titles(one)).toEqual(['a'])
    expect(one).not.toContain('M7 0V')
  })

  it('shows six rows, then the rest behind the last branch', () => {
    expect(render(many(6))).not.toContain('more')
    vi.useFakeTimers()
    act(() => { tree = create(section(many(20))) })
    const rows = () => tree!.root.findAllByType('li').length
    const line = () => tree!.root.findAll((node) => node.type === 'path' && String(node.props.d).startsWith('M7 0V'))[0]!.props.d as string
    const more = () => tree!.root.findAll((node) => node.type === 'button' && [node.props.children].flat().join('').startsWith('Show '))
    expect(rows()).toBe(6)
    expect([more()[0]!.props.children].flat().join('')).toBe('Show 14 more')
    // The seventh branch, to the middle of that line.
    expect(line()).toMatch(/M7 225q0 7 7 7H18$/)
    act(() => more()[0]!.props.onClick())
    expect(rows()).toBe(20)
    expect(more()).toHaveLength(0)
    expect(line()).toMatch(/M7 695q0 7 7 7H18$/)
  })

  it('renders nothing without subagents', () => {
    expect(render({})).toBe('')
  })
})

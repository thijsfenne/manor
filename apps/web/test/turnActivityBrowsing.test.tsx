import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ExternalLinkProvider } from '../src/components/ExternalLink'
import { TurnActivity } from '../src/components/TurnActivity'
import type { ToolStep, TurnRow } from '../src/state'

const browse: ToolStep = {
  kind: 'tool',
  key: 'nav-1',
  toolCallId: 'nav-1',
  tool: 'mcp__browser__browser_navigate',
  detail: 'https://www.shop.example/login',
  status: 'running',
  startedAt: 1,
}

const turn: TurnRow = {
  kind: 'turn',
  key: 'turn:1',
  turnId: 'turn-1',
  agentId: 'sage',
  asks: [],
  drafts: [],
  activities: [browse],
  timeline: [browse],
  segments: [{ kind: 'work', key: 'work:nav-1', steps: [browse] }],
  answer: [],
  tail: [],
  live: { turnId: 'turn-1', agentId: 'sage', messages: [], state: 'running', startedAt: 1 },
}

const render = (showBrowser?: () => void) => renderToStaticMarkup(
  <ExternalLinkProvider open={vi.fn()} chatId="chat_1" {...(showBrowser === undefined ? {} : { showBrowser })}>
    <TurnActivity turn={turn} persona={{ name: 'Sage', color: '#6FA8A0' }} agents={[]} open={false} />
  </ExternalLinkProvider>,
)

describe('the Browsing line', () => {
  it('names the site and offers Show where the chat has a Browser panel', () => {
    const html = render(vi.fn())
    expect(html).toContain('Browsing shop.example')
    expect(html).toContain('>Show</button>')
  })

  it('stays away where the chat has no Browser panel, such as the web app', () => {
    expect(render()).not.toContain('Browsing shop.example')
  })
})

import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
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
  botId: 'sage',
  asks: [],
  drafts: [],
  activities: [browse],
  timeline: [browse],
  segments: [{ kind: 'work', key: 'work:nav-1', steps: [browse] }],
  answer: [],
  tail: [],
  live: { turnId: 'turn-1', botId: 'sage', messages: [], state: 'running', startedAt: 1 },
}

const render = (showBrowser?: () => void) => renderToStaticMarkup(
  <ExternalLinkProvider open={vi.fn()} chatId="chat_1" {...(showBrowser === undefined ? {} : { showBrowser })}>
    <TurnActivity turn={turn} persona={{ name: 'Sage', color: '#6FA8A0' }} bots={[]} open={false} />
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

  it('folds the steps away under the line when the user closes the trace', () => {
    vi.stubGlobal('getComputedStyle', () => ({ display: 'block', rowGap: '0' }))
    const node = { offsetHeight: 120, style: { removeProperty: () => {} }, animate: () => ({ cancel: () => {}, stop: () => {}, finished: Promise.resolve() }) }
    const view = (open: boolean, id: number) => (
      <ExternalLinkProvider open={vi.fn()} chatId="chat_1" showBrowser={vi.fn()}>
        <TurnActivity turn={turn} persona={{ name: 'Sage', color: '#6FA8A0' }} bots={[]} open={open} foldToggle={{ id, from: 120, opens: open }} />
      </ExternalLinkProvider>
    )
    let tree!: ReactTestRenderer
    act(() => { tree = create(view(true, 1), { createNodeMock: () => node }) })
    const rows = () => tree.root.findAllByType('ol')[0]!.children.length
    const opened = rows()
    act(() => tree.update(view(false, 2)))
    expect(rows()).toBeLessThan(opened)
    act(() => tree.unmount())
    vi.unstubAllGlobals()
  })
})

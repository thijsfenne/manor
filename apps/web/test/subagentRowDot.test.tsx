import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SubagentRowModel, SubagentState } from '@manor/client-runtime/turn-trace'
import { SessionList } from '../src/components/SessionList'
import { SubagentRow } from '../src/components/SubagentRows'
import type { SessionMark, ToolStep } from '../src/state'

const dotOf = (markup: string) => /<span class="absolute -right-1.*?(?:<\/svg>|<\/span>)<\/span>/.exec(markup)?.[0]
const withoutEdge = (dot: string | undefined) => dot?.replace(/ (?:group-hover\/subagent:)?border-(?:bg|composer-tray|surface-2)\b/g, '').replace(/ +/g, ' ')

const sessionDot = (mark: SessionMark) => dotOf(renderToStaticMarkup(
  <SessionList row={{ kind: 'session_list', key: 's', sessions: [{ chatId: 'a', title: 'a', mark, at: 1, cardKeys: [] }] }} open={false} onShowAll={() => undefined} />,
))
const subagentDot = (state: SubagentState, onOpen?: () => void) => dotOf(renderToStaticMarkup(
  <SubagentRow step={{ key: 'a' } as ToolStep} row={{ title: 'a', status: state, state, kind: 'a' } as SubagentRowModel} {...(onOpen === undefined ? {} : { onOpen })} />,
))

describe('the dot on a subagent row', () => {
  it.each([['running', 'working'], ['done', 'done'], ['failed', 'failed'], ['stopped', 'stopped']] as const)('draws %s as a Session that is %s', (state, mark) => {
    expect(sessionDot(mark)).toBeDefined()
    expect(withoutEdge(subagentDot(state))).toBe(withoutEdge(sessionDot(mark)))
  })

  it('takes the hover colour of the card only where the card has one', () => {
    expect(subagentDot('done', () => undefined)).toContain('group-hover/subagent:border-surface-2')
    expect(subagentDot('done')).not.toContain('group-hover')
  })
})

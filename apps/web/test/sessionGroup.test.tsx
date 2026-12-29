import type { Chat, Track } from '@manor/contracts'
import { setGroupFolded } from '@manor/client-runtime/session-overview-ui'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { ProjectSessionsOverview } from '../src/components/inbox/ProjectSessionsOverview'
import type { SessionOverview, SessionOverviewRow, TrackOverview } from '../src/state'

const chat = (id: string): Chat => ({
  id, projectId: 'p1', kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null, memberIds: [], botIds: [],
  title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null, settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
  mode: 'single', singleDriver: 'claude',
})
const working = (id: string, extra: Partial<SessionOverviewRow> = {}): SessionOverviewRow => ({
  key: id, title: id, chat: chat(id), status: 'working', mark: 'working', state: 'working', driver: 'claude', line: '', at: 1, unread: false, running: true, waiting: false, ...extra,
})
const ready: Partial<SessionOverviewRow> = { status: 'ready', mark: 'waiting', state: 'ready', running: false, waiting: true }
const track: Track = {
  id: 'wt', projectId: 'p1', chatId: 'work', sourceChatId: 'room', title: 'Performance', icon: 'rocket', state: 'active', createdAt: 1, items: [], extrasSinceUser: 0,
}
const group = (rows: SessionOverviewRow[], done = 0): TrackOverview => ({ track, chat: chat('work'), rows, asks: null, done })
const none: SessionOverview = { waiting: [], working: [], background: [], settled: [], archived: [], tracks: [], archiveKeepMs: 1 }

/** Each section's markup by its label. */
const sections = (overview: Partial<SessionOverview>) => {
  const html = renderToStaticMarkup(
    <ProjectSessionsOverview
      threadId="grouped" overview={{ ...none, ...overview }} bots={[]} project={undefined}
      onOpen={() => {}} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`}
      onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}}
    />,
  )
  return Object.fromEntries(html.split('<section aria-label="').slice(1).map((part) => [part.slice(0, part.indexOf('"')), part]))
}

describe('a Track in the right sidebar', () => {
  beforeEach(() => setGroupFolded('wt', false))

  it('shows icon, title and count on its head, with a Session that needs the user in both places', () => {
    const { Working, 'Needs you': asks } = sections({ tracks: [group([working('Render'), working('Memory', ready)], 1)] })
    expect(Working).toContain('Open Track Performance, 1 of 2 Sessions done')
    expect(Working).toContain('>1/2<')
    expect(Working).toContain('aria-label="Open Render, Working"')
    expect(Working).toContain('aria-label="Open Memory, Ready"')
    // The row of its own wears the group's name on its second line.
    expect(asks).toContain('Memory')
    expect(asks).toContain('Performance')
    expect(asks).not.toContain('Open Track')
  })

  it('says on a row of its own only what the heading above it does not', () => {
    const attention: Partial<SessionOverviewRow> = { ...ready, status: 'waiting', state: 'attention' }
    const lifted = (extra: Partial<SessionOverviewRow>) => sections({ tracks: [group([working('Render'), working('Memory', extra)])] })
    const owed = lifted(attention)
    // The heading is the one place that says it; the row shows its unread dot, as every other row there.
    expect(owed['Needs you']!.match(/>Needs you</g)).toHaveLength(1)
    expect(lifted({ ...attention, unread: true })['Needs you']).toContain('rounded-full bg-ok')
    // Under the group's head no heading says it, so the word stays.
    expect(owed.Working).toContain('aria-label="Open Memory, Needs you"')
    expect(lifted(ready)['Needs you']).toMatch(/whitespace-nowrap[^>]*>Ready</)
    expect(lifted({ ...attention, state: 'question' })['Needs you']).toMatch(/whitespace-nowrap[^>]*>Question</)
  })

  it('moves whole to Needs you once nothing in it runs', () => {
    const { Working, 'Needs you': asks } = sections({ tracks: [group([working('Memory', ready)])] })
    expect(asks).toContain('Open Track Performance')
    expect(Working).not.toContain('Performance')
  })
})

describe('a Session that proposed others', () => {
  it('stays a normal row with the fold in it, and keeps its Sessions under it', () => {
    const { Working } = sections({ working: [working('Main'), working('Extra', { sourceChatId: 'Main' })] })
    expect(Working).toContain('aria-label="Open Main"')
    expect(Working).toContain('Collapse Main')
    expect(Working).toContain('aria-label="Open Extra, Working"')
  })

  it('names its settled source in place of its last message, also at the head of its own group', () => {
    const settled = working('Main', { status: 'settled', mark: 'done', state: 'done', running: false })
    const { Working, 'Needs you': asks } = sections({
      settled: [settled],
      working: [working('Extra', { sourceChatId: 'Main', line: 'Last words' }), working('Deeper', { sourceChatId: 'Extra' }), working('Halted', { sourceChatId: 'Main', status: 'done', state: 'stopped', running: false })],
      waiting: [working('Asked', { ...ready, sourceChatId: 'Main' })],
    })
    expect(Working!.match(/>From Main</g)).toHaveLength(2)
    expect(Working).not.toContain('Last words')
    expect(Working).toContain('Collapse Extra')
    // Only the user's move stands as a word beside the title, as on every other row there.
    expect(Working).not.toContain('>Stopped<')
    expect(asks).toContain('>From Main<')
    expect(asks).toContain('>Ready<')
  })
})

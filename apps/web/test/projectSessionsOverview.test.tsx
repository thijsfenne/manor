import { CURRENT_CHECKOUT, type BotConfig, type Chat } from '@manor/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectSessionsOverview } from '../src/components/inbox/ProjectSessionsOverview'
import { ShowMoreRow } from '../src/components/inbox/ShowMoreRow'
import type { SessionOverview, SessionOverviewGroup, SessionOverviewRow } from '../src/state'

/**
 * A project room's overview row carries the same runtime mark as the sidebar card:
 * a Single session its provider, a Multiple one its personas' faces.
 */

const bot = (id: string, name: string): BotConfig =>
  ({ id, name, color: '#C77DBB', allowedTools: [] }) as unknown as BotConfig

const chat = (fields: Partial<Chat> & Pick<Chat, 'id'>): Chat => ({
  projectId: 'p1',
  kind: 'project',
  routineId: null,
  parentChatId: null,
  sideModel: null,
  sideEffort: null,
  memberIds: [],
  lastMessagePreview: null,
  title: fields.id,
  createdAt: 1,
  lastMessageAt: 1,
  settledAt: null,
  archivedAt: null,
  botIds: [],
  checkout: CURRENT_CHECKOUT,
  ...fields,
})

const row = (fields: Partial<Chat> & Pick<Chat, 'id'>): SessionOverviewRow =>
  ({ key: fields.id, title: fields.title ?? fields.id, status: 'working', mark: 'working', state: 'working', chat: chat(fields), line: 'Latest line', at: 1, unread: false, running: true, waiting: false })

const noWaitOrArchive = { threads: [], background: [], archived: [], archiveKeepMs: 1 }

const rows = (working: SessionOverviewRow[]) => {
  const html = renderToStaticMarkup(
    <ProjectSessionsOverview
      threadId="runtime-marks-thread"
      overview={{ waiting: [], working, settled: [], ...noWaitOrArchive }}
      bots={[bot('wren', 'Wren'), bot('iris', 'Iris')]}
      onOpen={() => {}}
      onRevealProposal={() => {}}
      openLabel={(title) => `Open ${title}`}
      onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined}
    />,
  )
  return html.split('<li').slice(1)
}

describe('the sessions overview row mark', () => {
  it('shows a Single session\'s provider and a Multiple session\'s faces, like the sidebar card', () => {
    const [single, multiple, unpinned] = rows([
      row({ id: 'single', mode: 'single', singleDriver: 'claude' }),
      row({ id: 'multiple', mode: 'house', botIds: ['wren', 'iris'] }),
      row({ id: 'unpinned', mode: 'single', botIds: ['wren'] }),
    ])
    expect(single).toContain('fill="#D97757"')
    expect(single).not.toContain('title="Wren')
    expect(multiple).toContain('title="Wren, Iris"')
    expect(multiple).not.toContain('fill="#D97757"')
    // A Single session without a driver gets no mark, the same as its sidebar card.
    expect(unpinned).not.toContain('fill="#D97757"')
    expect(unpinned).not.toContain('title="Wren')
  })
})

describe('the working row progress', () => {
  it('shows the tasks count in place of the age and the unread dot, and nothing before a card exists', () => {
    const [planned = '', bare = '', unread = ''] = rows([
      row({ id: 'planned', planProgress: { done: 2, total: 7 } }),
      row({ id: 'bare' }),
      { ...row({ id: 'unread', planProgress: { done: 1, total: 3 } }), unread: true },
    ])
    expect(planned).toContain('data-plan-ring="2/7"')
    expect(planned).toContain('>2/7<')
    expect(planned).not.toContain('now')
    expect(bare).not.toContain('data-plan-ring')
    expect(bare).not.toContain('now')
    expect(unread).toContain('data-plan-ring="1/3"')
    expect(unread).not.toContain('bg-ok')
  })
})

describe('the worktree mark', () => {
  it('sits left of the provider for a worktree Session and is absent in the shared checkout', () => {
    const [isolated = '', shared = ''] = rows([
      row({ id: 'isolated', mode: 'single', singleDriver: 'claude', checkout: { mode: 'worktree', branch: 'manor/x' } }),
      row({ id: 'shared', mode: 'single', singleDriver: 'claude' }),
    ])
    expect(isolated).toContain('aria-label="Worktree"')
    expect(isolated).toContain('title="Worktree"')
    expect(isolated.indexOf('Worktree')).toBeLessThan(isolated.indexOf('fill="#D97757"'))
    expect(shared).not.toContain('Worktree')
  })
})

describe('a proposal in the sessions overview', () => {
  it('waits on the user and leads to its card, with nothing to settle yet', () => {
    const proposal: SessionOverviewRow = {
      key: 'work:h9', title: 'Exportknop', chat: null, status: 'proposed', mark: 'waiting', state: 'proposed',
      line: 'Add an export button.', at: 1, unread: false, running: false, waiting: true,
    }
    const html = renderToStaticMarkup(
      <ProjectSessionsOverview
        threadId="proposal-thread"
        overview={{ waiting: [proposal], working: [], settled: [], ...noWaitOrArchive }}
        bots={[]}
        onOpen={() => {}}
        onRevealProposal={() => {}}
        openLabel={(title) => `Open ${title}`}
        onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined}
      />,
    )
    expect(html).toMatch(/Needs you<\/span><span[^>]*>1</)
    expect(html).toContain('aria-label="Show proposal Exportknop"')
    // The fold's header says it waits; the row itself does not repeat it.
    expect(html).not.toContain('>Waiting<')
    expect(html).not.toContain('Settle Exportknop')
  })
})

describe('the sessions overview rows', () => {
  const html = (overview: Parameters<typeof ProjectSessionsOverview>[0]['overview']) => renderToStaticMarkup(
    <ProjectSessionsOverview
      threadId="sidebar-rows-thread"
      overview={overview}
      bots={[]}
      project={{ name: 'Manor', icon: 'folder', color: '#8A8F98' }}
      onOpen={() => {}}
      onRevealProposal={() => {}}
      openLabel={(title) => `Open ${title}`}
      onSetSettled={() => true}
      onSetArchived={() => true}
      onDeleteChat={() => {}}
    />,
  )

  it('wear the sidebar rows: Settle on a live one, Unsettle on a settled one, and no one-click Archive', () => {
    const live = html({ waiting: [], working: [row({ id: 'live' })], settled: [], ...noWaitOrArchive })
    // Archive lives in the right-click menu: a stray click on a button archived an open Session.
    expect(live).not.toContain('Archive live')
    expect(live).toContain('aria-label="Settle live"')
    expect(live).not.toContain('Unsettle live')
    const settled = html({ waiting: [], working: [], settled: [{ ...row({ id: 'done' }), status: 'confirmed', running: false }], ...noWaitOrArchive })
    expect(settled).toContain('aria-label="Unsettle done"')
    expect(settled).not.toContain('aria-label="Settle done"')
  })

  it('lead a fold\'s header with its mark, follow the label with the count and end on the chevron', () => {
    const header = html({ waiting: [], working: [row({ id: 'live' })], settled: [], ...noWaitOrArchive })
    expect(header).toMatch(/<svg[^>]*class="flex-none text-dim"[^>]*>.*?<\/svg><span class="min-w-0 truncate[^"]*">Needs you<\/span><span class="flex-1[^"]*">0<\/span><span class="grid place-items-center"/)
    expect(header).toMatch(/<svg[^>]*class="flex-none text-busy"[^>]*>.*?<\/svg><span[^>]*>Working<\/span>/)
  })

  it('dock the folds without live work below the large empty state, and a live one above', () => {
    const order = (markup: string) => [...markup.matchAll(/<section aria-label="([^"]+)"/g)].map((match) => match[1])
    const empty = html({ waiting: [], working: [], settled: [], ...noWaitOrArchive })
    expect(order(empty)).toEqual(['Needs you', 'Working', 'Settled'])
    expect(empty).toContain('A proposal you accept in the thread starts one.')
    expect(empty.indexOf('No Sessions yet')).toBeLessThan(empty.indexOf('>Needs you<'))
    // Closed at the foot: what a fold holds when empty shows only once it is opened.
    expect(empty).not.toContain('aria-expanded="true"')

    const busy = html({ waiting: [], working: [row({ id: 'live' })], settled: [], ...noWaitOrArchive })
    // Waiting appears only while a Session waits on background work, never as an empty fold.
    expect(order(busy)).toEqual(['Working', 'Needs you', 'Settled'])
    expect(busy).not.toContain('No Sessions yet')

    const resting = html({ waiting: [], working: [], settled: [{ ...row({ id: 'done' }), status: 'confirmed', running: false }], ...noWaitOrArchive })
    expect(order(resting)).toEqual(['Needs you', 'Working', 'Settled'])
    expect(resting).toContain('No active sessions')
    expect(resting).not.toContain('No Sessions yet')
  })

  it('show a Waiting fold for a Session waiting on its background work, with what it waits on and no spinner', () => {
    const waiting = { ...row({ id: 'retry', title: 'Phone check' }), status: 'background' as const, running: false, line: 'Retry the phone launch' }
    const markup = html({ ...noWaitOrArchive, waiting: [], working: [], background: [waiting], settled: [] })
    expect(markup).toMatch(/<svg[^>]*class="flex-none text-muted"[^>]*>.*?<\/svg><span[^>]*>Waiting<\/span><span[^>]*>1</)
    expect(markup).toContain('Retry the phone launch')
    expect(markup).not.toContain('animate-spin')
  })
})

describe('a project thread’s remembered sessions overview', () => {
  const settledRow = (index: number): SessionOverviewRow => ({
    key: `session-${index}`, title: `Session ${index}`, status: 'settled', mark: 'done', state: 'done',
    chat: chat({ id: `session-${index}`, title: `Session ${index}`, projectId: 'project', settledAt: 2 }),
    line: '', at: 1, waiting: false, running: false, unread: false,
  })
  const pagingOverview: SessionOverview = {
    waiting: Array.from({ length: 23 }, (_, index) => ({ ...settledRow(index + 100), status: 'waiting', mark: 'waiting', state: 'attention' })),
    working: [],
    background: [],
    threads: [],
    settled: Array.from({ length: 45 }, (_, index) => settledRow(index)),
    archived: [],
    archiveKeepMs: 1,
  }
  let view: ReactTestRenderer
  const onOpen = vi.fn()
  const mount = (threadId: string, compact = false) => {
    act(() => {
      view = create(<ProjectSessionsOverview bots={[]} threadId={threadId} overview={pagingOverview} compact={compact}
        onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />)
    })
  }
  const LABELS: Record<SessionOverviewGroup, string> = { waiting: 'Needs you', working: 'Working', background: 'Waiting', settled: 'Settled' }
  const section = (group: SessionOverviewGroup) => view.root.findAllByType('section').find((node) => node.props['aria-label'] === LABELS[group])!
  const header = (group: SessionOverviewGroup) => section(group).findAllByType('button').find((button) => button.props['aria-expanded'] !== undefined)!
  const shown = (group: SessionOverviewGroup) => section(group).findAllByType('button').filter((button) => button.props['aria-label']?.startsWith('Open ')).length
  const more = () => view.root.findByType(ShowMoreRow).findByType('button')
  afterEach(() => { act(() => view.unmount()); onOpen.mockClear() })

  it('keeps all folds and the expanded page through an open-session round trip, separately per thread', () => {
    mount('remembered-thread')
    expect(header('waiting').props['aria-expanded']).toBe(true)
    expect(header('settled').props['aria-expanded']).toBe(false)
    expect(shown('waiting')).toBe(23)
    expect(shown('settled')).toBe(20)
    expect(more().findByType('span').props.children).toEqual(['Show ', 20, ' more'])

    act(() => header('waiting').props.onClick())
    act(() => header('settled').props.onClick())
    act(() => more().props.onClick())
    expect(shown('settled')).toBe(40)
    expect(more().findByType('span').props.children).toEqual(['Show ', 5, ' more'])
    act(() => section('settled').findAllByType('button').find((button) => button.props['aria-label'] === 'Open Session 25')!.props.onClick())
    expect(onOpen).toHaveBeenCalledWith('session-25')
    act(() => view.unmount())

    mount('other-thread')
    expect(header('settled').props['aria-expanded']).toBe(false)
    expect(shown('settled')).toBe(20)
    act(() => view.unmount())

    // The compact popover and full pane read the same thread state.
    mount('remembered-thread', true)
    expect(header('waiting').props['aria-expanded']).toBe(false)
    expect(header('settled').props['aria-expanded']).toBe(true)
    expect(shown('settled')).toBe(40)
    act(() => more().props.onClick())
    expect(shown('settled')).toBe(45)
    expect(view.root.findByType(ShowMoreRow).findAllByType('button')).toHaveLength(0)
  })

  it('folds an Archived section at the foot that opens one quiet section at a time and hides expired rows', () => {
    const NOW = 1_000_000
    vi.useFakeTimers({ now: NOW })
    const archivedRow = (index: number, archivedAt: number): SessionOverviewRow => {
      const base = settledRow(index)
      return { ...base, key: `archived-${index}`, title: `Archived ${index}`, status: 'closed', chat: { ...base.chat!, id: `archived-${index}`, title: `Archived ${index}`, archivedAt } }
    }
    const withArchive: SessionOverview = { ...pagingOverview, archiveKeepMs: 1000, archived: [archivedRow(1, NOW - 10), archivedRow(2, NOW - 500), archivedRow(3, NOW - 5000)] }
    act(() => {
      view = create(<ProjectSessionsOverview bots={[]} threadId="archive-thread" overview={withArchive}
        onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />)
    })
    try {
      const sections = view.root.findAllByType('section')
      expect(sections).toHaveLength(4)
      const archiveHeader = sections[3]!.findAllByType('button').find((button) => button.props['aria-expanded'] !== undefined)!
      expect(archiveHeader.props['aria-expanded']).toBe(false)
      expect(archiveHeader.findAll((node) => node.type === 'span' && String(node.props.className).includes('tabular-nums'))[0]!.props.children).toBe(2)
      act(() => header('settled').props.onClick())
      expect(header('settled').props['aria-expanded']).toBe(true)
      act(() => archiveHeader.props.onClick())
      expect(archiveHeader.props['aria-expanded']).toBe(true)
      expect(header('settled').props['aria-expanded']).toBe(false)
      expect(sections[3]!.findAllByType('li').map((li) => li.findAllByType('span')[0]?.props.children)).toEqual(['Archived 1', 'Archived 2'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a quiet Session under Working its live row with the Done check and Settle, never Unsettle', () => {
    const quiet: SessionOverviewRow = { ...settledRow(1), key: 'quiet', title: 'Quiet', status: 'done', chat: { ...settledRow(1).chat!, id: 'quiet', title: 'Quiet', settledAt: null } }
    const onSetSettled = vi.fn(() => true)
    act(() => {
      view = create(<ProjectSessionsOverview bots={[]} threadId="quiet-thread" overview={{ ...pagingOverview, waiting: [], working: [quiet], settled: [settledRow(2)] }}
        onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={onSetSettled} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />)
    })
    const labels = section('working').findAllByType('button').map((button) => button.props['aria-label'])
    expect(labels).toContain('Settle Quiet')
    expect(labels).not.toContain('Unsettle Quiet')
    expect(section('working').findAll((node) => node.props['aria-label'] === 'Done')).not.toHaveLength(0)
    act(() => section('working').findAllByType('button').find((button) => button.props['aria-label'] === 'Settle Quiet')!.props.onClick())
    expect(onSetSettled).toHaveBeenCalledWith('quiet', true)
  })

  it('opens an empty fold on its own line, and unfolds it at the top once a Session arrives', () => {
    const overviewOf = (working: SessionOverviewRow[]) => (
      <ProjectSessionsOverview bots={[]} threadId="rising-thread" overview={{ ...pagingOverview, waiting: [], working, settled: [] }}
        onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />
    )
    const order = () => view.root.findAllByType('section').map((node) => node.props['aria-label'])
    const says = (group: SessionOverviewGroup, text: string) => section(group).findAll((node) => node.props.children === text).length > 0
    act(() => { view = create(overviewOf([])) })
    expect(header('working').props['aria-expanded']).toBe(false)
    act(() => header('working').props.onClick())
    expect(header('working').props['aria-expanded']).toBe(true)
    expect(says('working', 'Nothing running')).toBe(true)

    act(() => view.update(overviewOf([row({ id: 'first' })])))
    expect(order()).toEqual(['Working', 'Needs you', 'Settled'])
    expect(header('working').props['aria-expanded']).toBe(true)
    expect(shown('working')).toBe(1)

    // Emptied again it goes back to the foot, closed.
    act(() => view.update(overviewOf([])))
    expect(order()).toEqual(['Needs you', 'Working', 'Settled'])
    expect(header('working').props['aria-expanded']).toBe(false)
  })

  it('lists only the folds with a match while searching, settled ones too', () => {
    const search = (query: string) => (
      <ProjectSessionsOverview bots={[]} threadId="search-thread" query={query} overview={{ ...pagingOverview, waiting: [], working: [row({ id: 'live', title: 'Export' })], settled: [settledRow(7)] }}
        onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />
    )
    act(() => { view = create(search('session 7')) })
    expect(view.root.findAllByType('section').map((node) => node.props['aria-label'])).toEqual(['Settled'])
    expect(shown('settled')).toBe(1)
    act(() => view.update(search('nowhere')))
    expect(view.root.findAllByType('section')).toHaveLength(0)
    expect(view.root.findAll((node) => node.props.children === 'No Sessions match')).not.toHaveLength(0)
  })

  it('reads the new thread’s state when its id changes without an unmount', () => {
    mount('switch-from')
    act(() => header('settled').props.onClick())
    act(() => view.update(<ProjectSessionsOverview bots={[]} threadId="switch-to" overview={pagingOverview}
      onOpen={onOpen} onRevealProposal={() => {}} openLabel={(title) => `Open ${title}`} onSetSettled={() => true} onSetArchived={() => true} onDeleteChat={() => {}} project={undefined} />))
    expect(header('settled').props['aria-expanded']).toBe(false)
    expect(shown('settled')).toBe(20)
  })
})

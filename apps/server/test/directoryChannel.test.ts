import { describe, expect, it } from 'vitest'
import { applyDirectoryPatch, type Chat, type DirectoryMessage, type WorkHandoff } from '@manor/contracts'
import { createDirectoryChannel, leanHandoff } from '../src/directoryChannel.js'

const chat = (id: string, title = id): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null },
})
const listing = (chats: Chat[]): DirectoryMessage => ({ type: 'directory', projects: [], chats, workHandoffs: [] })
const PATCHING = '/ws?token=secret&directory=patch'

describe('directory channel', () => {
  it('sends a patching socket its first listing whole and every later one as a patch against it', () => {
    const channel = createDirectoryChannel()
    const socket = {}
    channel.connect(socket, PATCHING)
    const first = listing([chat('a'), chat('b')])
    const second = listing([chat('a'), chat('b', 'Renamed')])
    const whole = JSON.parse(channel.payload(socket, first))
    expect(whole).toEqual({ ...first, listing: expect.any(String) })
    const patch = JSON.parse(channel.payload(socket, second))
    expect(patch).toEqual({ type: 'directory_patch', listing: expect.any(String), projects: { changed: [] }, chats: { changed: [chat('b', 'Renamed')] }, workHandoffs: { changed: [] } })
    expect(patch.listing).not.toBe(whole.listing)
    expect(applyDirectoryPatch(whole, patch)).toEqual({ ...second, listing: patch.listing })
  })

  it('always sends a socket that did not opt in the whole listing', () => {
    const channel = createDirectoryChannel()
    const socket = {}
    channel.connect(socket, '/ws?token=secret')
    const second = listing([chat('a', 'Renamed')])
    channel.payload(socket, listing([chat('a')]))
    expect(JSON.parse(channel.payload(socket, second))).toMatchObject(second)
  })

  it('patches each socket against the listing that socket holds', () => {
    const channel = createDirectoryChannel()
    const early = {}
    const late = {}
    channel.connect(early, PATCHING)
    channel.connect(late, PATCHING)
    const first = listing([chat('a')])
    const second = listing([chat('a'), chat('b')])
    const third = listing([chat('a', 'Renamed'), chat('b')])
    channel.payload(early, first)
    channel.payload(early, second)
    channel.payload(late, second)
    channel.payload(late, third)
    const next = listing([chat('a', 'Renamed'), chat('b'), chat('c')])
    const fromSecond = channel.payload(early, next)
    const fromThird = channel.payload(late, next)
    expect(fromSecond).not.toBe(fromThird)
    expect(applyDirectoryPatch(second, JSON.parse(fromSecond))).toMatchObject(next)
    expect(applyDirectoryPatch(third, JSON.parse(fromThird))).toMatchObject(next)
  })

  it('patches a client that comes back on a new socket from the listing it names', () => {
    const channel = createDirectoryChannel()
    const before = {}
    channel.connect(before, PATCHING)
    const held = JSON.parse(channel.payload(before, listing([chat('a'), chat('b')])))
    const next = listing([chat('a'), chat('b', 'Renamed')])
    const after = {}
    channel.connect(after, `${PATCHING}&since=${held.listing}`)
    const patch = JSON.parse(channel.payload(after, next))
    expect(patch).toMatchObject({ type: 'directory_patch', chats: { changed: [chat('b', 'Renamed')] }, projects: { changed: [] } })
    expect(applyDirectoryPatch(held, patch)).toMatchObject(next)
  })

  it('patches a client from any listing of this boot, however many it missed', () => {
    const channel = createDirectoryChannel()
    const open = {}
    channel.connect(open, PATCHING)
    const lists = [
      [chat('a'), chat('b'), chat('c')],
      [chat('a'), chat('b', 'Renamed'), chat('c')],
      [chat('b', 'Renamed'), chat('a'), chat('c')],
      [chat('b', 'Renamed'), chat('c')],
      // Back as it was: a client from before it left holds it, one from while it was gone does not.
      [chat('a'), chat('b', 'Renamed'), chat('c')],
      ...Array.from({ length: 40 }, (_, index) => [chat('a'), chat('b', 'Renamed'), chat('c', `Title ${index}`)]),
    ]
    const whole = JSON.parse(channel.payload(open, listing([])))
    let last = whole
    const heard = [whole, ...lists.map((chats) => (last = applyDirectoryPatch(last, JSON.parse(channel.payload(open, listing(chats))))))]
    const next = listing([chat('a'), chat('b', 'Renamed'), chat('c', 'Now')])
    for (const base of heard) {
      const back = {}
      channel.connect(back, `${PATCHING}&since=${base.listing}`)
      const patch = JSON.parse(channel.payload(back, next))
      expect(patch.type).toBe('directory_patch')
      expect(applyDirectoryPatch(base, patch)).toEqual({ ...next, listing: patch.listing })
    }
    const recent = {}
    channel.connect(recent, `${PATCHING}&since=${heard.at(-3)!.listing}`)
    expect(JSON.parse(channel.payload(recent, next)).chats).toEqual({ changed: [chat('c', 'Now')] })
  })

  it('patches children that appeared, and drops the list when it goes', () => {
    const channel = createDirectoryChannel()
    const socket = {}
    channel.connect(socket, PATCHING)
    const child = { id: 'child', parentChatId: 'a', title: 'Check', agentId: 'sage', turnId: 't', toolCallId: 'call',
      driver: 'claude' as const, model: 'm', effort: 'high' as const, state: 'running' as const, startedAt: 1, depth: 1 }
    const none = JSON.parse(channel.payload(socket, listing([chat('a')])))
    const some = applyDirectoryPatch(none, JSON.parse(channel.payload(socket, { ...listing([chat('a')]), subagents: [child] })))
    expect(some.subagents).toEqual([child])
    const gone = applyDirectoryPatch(some, JSON.parse(channel.payload(socket, listing([chat('a')]))))
    expect('subagents' in gone).toBe(false)
    expect(applyDirectoryPatch(gone, JSON.parse(channel.payload(socket, { ...listing([chat('a')]), subagents: [child] }))).subagents).toEqual([child])
  })

  it('sends the whole listing for a name it cannot know: unknown, from before a restart, or not sent yet', () => {
    const before = createDirectoryChannel()
    const socket = {}
    before.connect(socket, PATCHING)
    const fromLastBoot = JSON.parse(before.payload(socket, listing([chat('a')]))).listing
    const channel = createDirectoryChannel()
    const first = {}
    channel.connect(first, PATCHING)
    const [boot] = JSON.parse(channel.payload(first, listing([chat('a')]))).listing.split('.')
    const next = listing([chat('a', 'Now')])
    for (const since of ['nonsense', fromLastBoot, boot, `${boot}.0`, `${boot}.1.5`, `${boot}.999`, `${boot}.x`]) {
      const back = {}
      channel.connect(back, `${PATCHING}&since=${since}`)
      expect(JSON.parse(channel.payload(back, next))).toEqual({ ...next, listing: expect.any(String) })
    }
  })
})

describe('lean settled Sessions', () => {
  const completion: NonNullable<WorkHandoff['goalCompletion']> = {
    status: 'complete', operation: 'commit', requestEventId: 'confirm_1',
    repos: [{ path: '/repo', branch: 'main', before: 'a', tree: 'b', files: ['src/a.ts', 'src/b.ts'] }],
  }
  const settled: WorkHandoff = {
    id: 'handoff_1', sourceChatId: 'dm_1', sourceTurnId: 'turn_1', workChatId: 'work_1', projectId: 'project_1',
    projectName: 'Manor', title: 'Ship it', leadAgentId: 'sage', leadAgentName: 'Sage', supportingAgentIds: [],
    supportingAgentNames: [], state: 'settled', result: null, resultAt: null, version: 4, createdAt: 1, acceptedAt: 2,
    task: 'A long brief', kickoff: 'The kickoff', goalReachedAt: 3, goalConfirmedAt: 4, goalChangedFiles: ['src/a.ts', 'src/b.ts'],
    goalReport: {
      result: 'Shipped.', points: ['One line'], evidence: [{ id: 'shot', name: 'shot.png' }],
      learnings: [{ kind: 'note', text: 'A note' }], commit: { subject: 'Ship it', body: 'Why.' },
    },
    goalCompletion: completion, goalConfirmations: [{ confirmedAt: 4, version: 3, completion }],
  }
  const { task: _task, kickoff: _kickoff, goalChangedFiles: _files, ...kept } = settled
  const lean: WorkHandoff = { ...kept, goalReport: { result: 'Shipped.', points: ['One line'], commit: { subject: 'Ship it' } } }

  it('keeps what a landed Session still draws and drops the rest', () => {
    expect(leanHandoff(settled)).toEqual(lean)
  })

  it('sends an active Session, a blocked commit and an unconfirmed one whole', () => {
    const active = { ...settled, state: 'active' as const }
    const blocked = { ...settled, goalCompletion: { ...completion, status: 'blocked' as const } }
    const { goalCompletion: _completion, ...unconfirmed } = settled
    for (const handoff of [active, blocked, unconfirmed]) expect(leanHandoff(handoff)).toBe(handoff)
  })

  it('sends every socket the lean record and patches nothing for an unchanged one', () => {
    const channel = createDirectoryChannel()
    const patching = {}
    const whole = {}
    channel.connect(patching, PATCHING)
    channel.connect(whole, '/ws?token=secret')
    const first: DirectoryMessage = { type: 'directory', projects: [], chats: [], workHandoffs: [settled] }
    expect(JSON.parse(channel.payload(patching, first)).workHandoffs).toEqual([lean])
    expect(JSON.parse(channel.payload(whole, first)).workHandoffs).toEqual([lean])
    const patch = JSON.parse(channel.payload(patching, { ...first, chats: [chat('a')], workHandoffs: [{ ...settled }] }))
    expect(patch.workHandoffs).toEqual({ changed: [] })
  })
})

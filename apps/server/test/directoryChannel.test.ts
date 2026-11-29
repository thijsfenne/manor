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
    expect(JSON.parse(channel.payload(socket, first))).toEqual(first)
    const patch = JSON.parse(channel.payload(socket, second))
    expect(patch).toEqual({ type: 'directory_patch', projects: { changed: [] }, chats: { changed: [chat('b', 'Renamed')] }, workHandoffs: { changed: [] } })
    expect(applyDirectoryPatch(first, patch)).toEqual(second)
  })

  it('always sends a socket that did not opt in the whole listing', () => {
    const channel = createDirectoryChannel()
    const socket = {}
    channel.connect(socket, '/ws?token=secret')
    const second = listing([chat('a', 'Renamed')])
    channel.payload(socket, listing([chat('a')]))
    expect(JSON.parse(channel.payload(socket, second))).toEqual(second)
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
    expect(applyDirectoryPatch(second, JSON.parse(fromSecond))).toEqual(next)
    expect(applyDirectoryPatch(third, JSON.parse(fromThird))).toEqual(next)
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

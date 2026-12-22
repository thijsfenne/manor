import type { Chat, Project, ServerMessage, ThreadEvent, WorkHandoff } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { feedPlaceOf, fileWriteGroups, foldedSessions, foldsCard, followUpLine, forwardedLine, orderedSessions, sessionEntryKey, projectThreadFeed, threadQuestionAdvice, threadUpdates, projectWorkHandoffs, rowsOf, sessionBranches, stackFront, threadCardWaits, threadSpacing, workCardStatus, type Row, type SessionListEntry, type SessionMark, type WorkHandoffRow } from './transcriptState'
import { sessionRuntimeLabel } from './runtimeChoices'
import { emptyThread } from './threadState'
import { clearRunningTurns, withChatArchived, withChatSettled } from './workspaceActions'
import { emptyWorkspace, reduce, type WorkspaceState } from './workspaceState'
import { changeableAnswers, inbox, openThreadQuestion, projectSessionOverview, projectThreads, sessionsDot, projectsByRecentActivity, sessionLiveOf, sessionThreadOf, sitsSettled, threadBriefAgentId, waitingOnYou, withSessionTitle } from './workspaceSelectors'

const project: Project = { id: 'p1', name: 'Manor', icon: 'home', color: '#8A8F98', repoPaths: [], memoryScope: 'project', threadChatId: 'thread' }
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: project.id, kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null }, ...extra,
})
const handoff = (id: string, extra: Partial<WorkHandoff>): WorkHandoff => ({
  id, sourceChatId: 'thread', sourceTurnId: 't', workChatId: null, projectId: project.id, projectName: project.name,
  title: id, leadAgentId: 'wren', leadAgentName: 'Wren', supportingAgentIds: [], supportingAgentNames: [],
  acceptedAt: 1, state: 'active', result: null, resultAt: null, version: 1, createdAt: 1, ...extra,
})

function workspace(handoffs: WorkHandoff[], extra: Partial<Extract<ServerMessage, { type: 'directory' }>> = {}): WorkspaceState {
  return reduce(emptyWorkspace, {
    type: 'directory',
    projects: [project],
    chats: [chat('thread', { mode: 'single', lastMessageAt: 5 }), chat('session', { lastMessageAt: 9 }), chat('loose'), chat('quiet')],
    workHandoffs: handoffs,
    ...extra,
  })
}

describe('project picker order', () => {
  it('uses the latest chat activity, keeps ties and empty projects stable, and leaves sidebar order intact', () => {
    const projects = ['empty-first', 'older', 'newest', 'tie', 'empty-last'].map((id) => ({ ...project, id, name: id }))
    const state = {
      projects,
      chats: [
        chat('thread', { projectId: 'older', lastMessageAt: 10 }),
        chat('session', { projectId: 'newest', lastMessageAt: 5 }),
        chat('follow-up', { projectId: 'newest', lastMessageAt: 30, settledAt: 31 }),
        chat('archived', { projectId: 'older', lastMessageAt: 20, archivedAt: 21 }),
        chat('equal', { projectId: 'tie', lastMessageAt: 20 }),
        chat('household', { projectId: null, lastMessageAt: 100 }),
      ],
    }
    expect(projectsByRecentActivity(state).map((entry) => entry.id)).toEqual(['newest', 'older', 'tie', 'empty-first', 'empty-last'])
    expect(state.projects.map((entry) => entry.id)).toEqual(['empty-first', 'older', 'newest', 'tie', 'empty-last'])
    state.chats.push(chat('old-thread-reused', { projectId: 'older', lastMessageAt: 40 }))
    expect(projectsByRecentActivity(state).map((entry) => entry.id)).toEqual(['older', 'newest', 'tie', 'empty-first', 'empty-last'])
  })
})

describe('project thread selectors', () => {
  const started = handoff('h1', { workChatId: 'session' })

  it('names the DM agent behind a brief the thread was handed, never a brief from elsewhere', () => {
    const chats = [chat('dm', { projectId: null, kind: 'dm', memberIds: ['marlow'] }), chat('group', { projectId: null, kind: 'group' }), chat('thread', { mode: 'single' })]
    const state = { chats, workHandoffs: [
      handoff('old', { sourceChatId: 'dm', authorAgentId: 'sage', task: 'Clone worktrees', forwardedAt: 2 }),
      handoff('brief', { sourceChatId: 'dm', authorAgentId: 'marlow', task: 'Clone worktrees\n', forwardedAt: 5 }),
      handoff('later', { sourceChatId: 'dm', authorAgentId: 'smith', task: 'Clone worktrees', forwardedAt: 50 }),
      handoff('group', { sourceChatId: 'group', authorAgentId: 'sage', task: 'Group brief', forwardedAt: 5 }),
      handoff('card', { authorAgentId: 'manor-single', task: 'Thread card' }),
      handoff('elsewhere', { sourceChatId: 'dm', authorAgentId: 'sage', task: 'Clone worktrees', forwardedAt: 8, projectId: 'p2' }),
    ] }
    expect(threadBriefAgentId(state, project.id, 'Clone worktrees', 10)).toBe('marlow')
    expect(threadBriefAgentId(state, project.id, 'Group brief', 10)).toBeUndefined()
    expect(threadBriefAgentId(state, project.id, 'Thread card', 10)).toBeUndefined()
    expect(threadBriefAgentId(state, project.id, 'Something else', 10)).toBeUndefined()
  })

  it('keeps the thread out of the inbox and its sessions out of the Mac list only', () => {
    const state = workspace([started])
    expect(inbox(state).unsettled.map((row) => [row.chat.id, row.viaThread ?? false])).toEqual([['session', true], ['loose', false], ['quiet', false]])
    expect(inbox(state, { hideThreadSessions: true }).unsettled.map((row) => row.chat.id)).toEqual(['loose', 'quiet'])
    expect(sessionThreadOf(state, 'session')?.threadChatId).toBe('thread')
    expect(sessionThreadOf(state, 'loose')).toBeUndefined()
  })

  it('keeps a hidden project and its archived thread out of every list, and lists its Sessions on their own', () => {
    const hidden = workspace([started], {
      chats: [chat('thread', { mode: 'single', archivedAt: 7 }), chat('session', { settledAt: 6 }), chat('loose'), chat('gone', { archivedAt: 8 })],
    })
    expect(projectThreads(hidden)).toEqual([])
    for (const lists of [inbox(hidden), inbox(hidden, { hideThreadSessions: true })]) {
      expect([...lists.unsettled, ...lists.settled, ...lists.archived].map((row) => row.chat.id)).not.toContain('thread')
      expect(lists.archived.map((row) => row.chat.id)).toEqual(['gone'])
      // No project row carries the Session while its project is hidden, so the list does.
      expect(lists.settled.map((row) => [row.chat.id, row.viaThread ?? false])).toEqual([['session', false]])
    }
    expect(sessionThreadOf(hidden, 'session')).toBeUndefined()
    // Added back through + in Projects, the same thread is the project's row again.
    const back = withChatArchived(hidden, 'thread', false)
    expect(projectThreads(back).map((row) => row.chat.id)).toEqual(['thread'])
    expect(inbox(back, { hideThreadSessions: true }).settled).toEqual([])
    expect(sessionThreadOf(back, 'session')?.threadChatId).toBe('thread')
  })

  it('rereads the sessions a thread started when only the project list changes', () => {
    const state = workspace([started], { projects: [{ ...project, threadChatId: undefined }] })
    expect(sessionThreadOf(state, 'session')).toBeUndefined()
    const threaded = { ...state, projects: [project] }
    expect(threaded.workHandoffs).toBe(state.workHandoffs)
    expect(sessionThreadOf(threaded, 'session')?.threadChatId).toBe('thread')
    expect(inbox(threaded, { hideThreadSessions: true }).unsettled.map((row) => row.chat.id)).toEqual(['loose', 'quiet'])
  })

  it('counts running sessions and says when one waits on the user', () => {
    const running = reduce(workspace([started]), { type: 'turn_state', chatId: 'session', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 1 })
    expect(projectThreads(running)).toMatchObject([{ chat: { id: 'thread' }, running: 1, waiting: false, lastActivityAt: 9 }])
    const asking = workspace([started], { awaitingInput: { session: ['request_1'] } })
    expect(projectThreads(asking)[0]?.waiting).toBe(true)
    const ready = workspace([{ ...started, goalReachedAt: 3, goalReport: { result: 'Done.' } }])
    expect(projectThreads(ready)[0]).toMatchObject({ running: 0, waiting: true })
    const confirmed = workspace([{ ...started, goalReachedAt: 3, goalReport: { result: 'Done.' }, goalConfirmedAt: 4 }])
    expect(projectThreads(confirmed)[0]).toMatchObject({ running: 0, waiting: false })
  })

  it('reads as waiting only for a proposal, question, result or blocked commit, never for handled Sessions', () => {
    const result = { goalReachedAt: 3, goalReport: { result: 'Done.' } }
    const handled = [
      // A no-change result Closed by the user is Confirm underneath.
      handoff('confirmed', { workChatId: 'confirmed', ...result, goalConfirmedAt: 4, goalCompletion: { status: 'complete', operation: 'none', repos: [] } }),
      // A confirmed Session the user reopened and left idle reads `done`: Done under Working, nothing owed (2026-11-28).
      handoff('reopened', { workChatId: 'reopened', ...result, goalConfirmedAt: 4, unsettledAt: 5 }),
      // A no-change investigation ended a turn without a result.
      handoff('investigation', { workChatId: 'investigation' }),
      handoff('closed', { workChatId: 'closed', state: 'settled' }),
    ]
    const chats = ['confirmed', 'reopened', 'investigation', 'closed'].map((id) => chat(id, id === 'closed' ? { settledAt: 6 } : {}))
    const quiet = workspace(handled, { chats: [chat('thread', { mode: 'single' }), ...chats] })
    expect(projectSessionOverview(quiet, 'thread').waiting).toEqual([])
    expect(projectSessionOverview(quiet, 'thread').working.filter((row) => row.status === 'done').map((row) => row.key).sort()).toEqual(['investigation', 'reopened'])
    expect(projectThreads(quiet)[0]?.running).toBe(0)
    expect(projectThreads(quiet)[0]?.waiting).toBe(false)
    const withChats = (extra: Chat[], more: WorkHandoff[]) => workspace([...handled, ...more], { chats: [chat('thread', { mode: 'single' }), ...chats, ...extra] })
    // A proposal waits for Accept, a result for Confirm, a question for an answer, a refused commit for a retry.
    const proposal = handoff('proposal', { acceptedAt: null })
    expect(projectThreads(withChats([], [proposal]))[0]?.waiting).toBe(true)
    const result1 = handoff('result', { workChatId: 'result', ...result })
    expect(projectThreads(withChats([chat('result')], [result1]))[0]?.waiting).toBe(true)
    const asking = workspace([...handled, handoff('question', { workChatId: 'question' })], {
      chats: [chat('thread', { mode: 'single' }), ...chats, chat('question')], awaitingInput: { question: ['request_1'] },
    })
    const asked = reduce(asking, { type: 'turn_state', chatId: 'question', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 2 })
    expect(projectSessionOverview(asked, 'thread').waiting.map((row) => row.status)).toContain('waiting')
    expect(projectThreads(asked)[0]?.waiting).toBe(true)
    const blocked = handoff('blocked', { workChatId: 'blocked', ...result, goalConfirmedAt: 4, goalCompletion: { status: 'blocked', operation: 'commit', repos: [] } })
    expect(projectThreads(withChats([chat('blocked')], [blocked]))[0]?.waiting).toBe(true)
  })

  it('groups the sessions the thread started into Needs you, Working and Settled', () => {
    const handoffs = [
      { ...started, goalReachedAt: 3, goalReport: { result: 'Done.' } },
      handoff('h2', { workChatId: 'busy' }),
      handoff('h3', { workChatId: 'idle' }),
      handoff('h4', { workChatId: 'quiet' }),
      handoff('h5', { workChatId: 'gone' }),
      handoff('h6', { workChatId: 'asking' }),
    ]
    let state = workspace(handoffs, {
      chats: [
        chat('thread', { mode: 'single', lastMessageAt: 5 }),
        chat('session', { lastMessageAt: 9, lastMessagePreview: 'Klaar met de knop' }),
        chat('busy', { lastMessageAt: 7 }),
        chat('idle', { lastMessageAt: 6 }),
        chat('asking', { lastMessageAt: 2 }),
        chat('quiet', { lastMessageAt: 3, settledAt: 4 }),
        chat('gone', { archivedAt: 6 }),
        chat('loose', { lastMessageAt: 8 }),
      ],
      awaitingInput: { asking: ['request_1'] },
    })
    state = reduce(state, { type: 'turn_state', chatId: 'busy', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 7 })
    state = reduce(state, { type: 'turn_state', chatId: 'asking', turnId: 'turn_2', agentId: 'wren', state: 'running', startedAt: 2 })
    const overview = projectSessionOverview(state, 'thread')
    // A result to confirm and a question mid-turn are the user's move; a quiet session never
    // settled reads Done under Working, and Settled holds only the stamped one (2026-11-28).
    expect(overview.waiting.map((row) => [row.key, row.line])).toEqual([['session', 'Klaar met de knop'], ['asking', '']])
    expect(overview.working.map((row) => [row.key, row.status])).toEqual([['busy', 'working'], ['idle', 'done']])
    expect(overview.settled.map((row) => [row.key, row.status])).toEqual([['quiet', 'settled']])
    // Each row's marks come from its status, so the spinner and Waiting say what its card says.
    expect(overview.working[0]).toMatchObject({ running: true, waiting: false, unread: false })
    expect(overview.waiting.map((row) => [row.key, row.status, row.running, row.waiting])).toEqual([
      ['session', 'ready', false, false], ['asking', 'waiting', false, true],
    ])
    expect(projectSessionOverview(state, 'loose')).toMatchObject({ waiting: [], working: [], settled: [], archived: [] })
  })

  it('wears one dot on the Sessions button: waiting beats finished beats working', () => {
    const handoffs = [handoff('a', { workChatId: 'a' }), handoff('b', { workChatId: 'b' })]
    const dot = (state: WorkspaceState) => sessionsDot(projectSessionOverview(state, 'thread'))
    const base = workspace(handoffs, { chats: [chat('thread', { mode: 'single' }), chat('a'), chat('b')] })
    // Two quiet Sessions, read, sit under Working but run nothing.
    expect(projectSessionOverview(base, 'thread').working).toHaveLength(2)
    expect(dot(base)).toBeNull()
    const running = reduce(base, { type: 'turn_state', chatId: 'a', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 2 })
    expect(dot(running)).toBe('working')
    // A turn that ends while the room is elsewhere is unread, and its Session is `done`.
    const finished = reduce(reduce(running, { type: 'turn_state', chatId: 'a', turnId: 'turn_1', agentId: 'wren', state: 'done', startedAt: 2 }), { type: 'turn_state', chatId: 'b', turnId: 'turn_2', agentId: 'wren', state: 'running', startedAt: 3 })
    expect(projectSessionOverview(finished, 'thread').working.find((row) => row.key === 'a')?.unread).toBe(true)
    expect(dot(finished)).toBe('finished')
    const asking = workspace(handoffs, { chats: [chat('thread', { mode: 'single' }), chat('a'), chat('b')], awaitingInput: { b: ['request_1'] } })
    expect(dot(reduce(asking, { type: 'turn_state', chatId: 'a', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 2 }))).toBe('waiting')
    expect(dot(workspace([handoff('p', { acceptedAt: null })]))).toBe('waiting')
  })

  it('counts the Sessions that wait on the user for the sidebar badge, never the working ones', () => {
    const count = (handoffs: WorkHandoff[], extra: Parameters<typeof workspace>[1] = {}) =>
      waitingOnYou(projectSessionOverview(workspace(handoffs, { chats: [chat('thread', { mode: 'single' }), chat('a'), chat('b')], ...extra }), 'thread'))
    const result = { goalReachedAt: 3, goalReport: { result: 'Done.' } }
    const working = reduce(workspace([handoff('a', { workChatId: 'a' })], { chats: [chat('thread', { mode: 'single' }), chat('a')] }),
      { type: 'turn_state', chatId: 'a', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 2 })
    expect(waitingOnYou(projectSessionOverview(working, 'thread'))).toBe(0)
    // A result arrives, then a proposal and a question join it.
    expect(count([handoff('a', { workChatId: 'a', ...result })])).toBe(1)
    expect(count([handoff('a', { workChatId: 'a', ...result }), handoff('p', { acceptedAt: null }), handoff('b', { workChatId: 'b' })], { awaitingInput: { b: ['request_1'] } })).toBe(3)
    // Confirming the result takes it off the badge.
    expect(count([handoff('a', { workChatId: 'a', ...result, goalConfirmedAt: 4, goalCompletion: { status: 'complete', operation: 'none', repos: [] } })])).toBe(0)
  })

  it('orders Sessions archived at the same moment by their last activity', () => {
    const chats = [chat('older', { archivedAt: 100, lastMessageAt: 1 }), chat('newer', { archivedAt: 100, lastMessageAt: 2 })]
    expect(inbox(workspace([], { chats })).archived.map((row) => row.chat.id)).toEqual(['newer', 'older'])
  })

  it('lists the thread’s archived sessions newest archived first, and restoring returns them to their group', () => {
    const handoffs = ['a', 'b', 'c'].map((id) => handoff(id, { workChatId: id }))
    const chats = [chat('thread'), chat('a', { archivedAt: 100 }), chat('b', { archivedAt: 300 }), chat('c', { archivedAt: 200 }), chat('loose', { archivedAt: 400 })]
    const state = workspace(handoffs, { chats })
    const overview = projectSessionOverview(state, 'thread')
    // The Mac sidebar hides a thread's sessions, so this is the only list that shows them.
    expect(overview.archived.map((row) => row.key)).toEqual(['b', 'c', 'a'])
    expect(overview.archived[0]).toMatchObject({ status: 'closed', running: false, waiting: false, chat: { id: 'b' } })
    expect([...overview.waiting, ...overview.working, ...overview.settled]).toEqual([])
    expect(inbox(state, { hideThreadSessions: true }).archived.map((row) => row.chat.id)).toEqual(['loose'])
    expect(inbox(state).archived.map((row) => row.chat.id)).toEqual(['loose', 'b', 'c', 'a'])
    // A session another thread did not start stays out, and the retention window comes with the list.
    expect(overview.archiveKeepMs).toBeGreaterThan(0)
    const restored = projectSessionOverview(withChatArchived(state, 'b', false), 'thread')
    expect(restored.archived.map((row) => row.key)).toEqual(['c', 'a'])
    expect(restored.working.map((row) => [row.key, row.status])).toEqual([['b', 'done']])
  })

  it('moves a session to Settled and back to its live group', () => {
    // The server settles the handoff with the chat; Unsettle reopens both at once.
    const stamped = withChatSettled(workspace([{ ...started, state: 'settled', result: 'Done.' }]), 'session', true, 10)
    expect(projectSessionOverview(stamped, 'thread').settled.map((row) => row.key)).toEqual(['session'])
    // Unsettled, it is live again: Done under Working until it is settled again.
    const reopened = withChatSettled(stamped, 'session', false, 11)
    expect(projectSessionOverview(reopened, 'thread')).toMatchObject({ settled: [], working: [{ key: 'session', status: 'done' }] })
    expect(reopened.workHandoffs[0]).toMatchObject({ state: 'active', result: null })
    const state = workspace([started])
    expect(projectSessionOverview(state, 'thread').working.map((row) => [row.key, row.status])).toEqual([['session', 'done']])
    const settled = withChatSettled(state, 'session', true, 10)
    expect(projectSessionOverview(settled, 'thread')).toMatchObject({ waiting: [], settled: [{ chat: { id: 'session' }, status: 'settled' }] })
    expect(projectSessionOverview(withChatSettled(settled, 'session', false, 11), 'thread').working.map((row) => [row.key, row.status])).toEqual([['session', 'done']])
  })

  it('uses the current confirmation for web and phone after a new result round', () => {
    const confirmed = { ...started, goalReachedAt: 3, goalReport: { result: 'Fixed.' }, goalConfirmedAt: 4 }
    const settled = workspace([confirmed])
    expect(sitsSettled(settled, settled.chats.find((row) => row.id === 'session')!)).toBe(true)
    expect(projectSessionOverview(settled, 'thread').settled.map((row) => row.key)).toEqual(['session'])
    const reopened = { ...started, version: 2, goalConfirmations: [{ confirmedAt: 4, version: 1 }] }
    const active = workspace([reopened])
    expect(sitsSettled(active, active.chats.find((row) => row.id === 'session')!)).toBe(false)
    expect(projectSessionOverview(active, 'thread').working[0]?.status).toBe('done')
    expect(inbox(active).unsettled.map((row) => row.chat.id)).toContain('session')
    const working = reduce(active, { type: 'turn_state', chatId: 'session', turnId: 'follow-up', agentId: 'wren', state: 'running', startedAt: 5 })
    expect(projectSessionOverview(working, 'thread').working[0]?.status).toBe('working')
    const ready = workspace([{ ...reopened, version: 3, goalReachedAt: 6, goalReport: { result: 'Follow up fixed.' } }])
    expect(projectSessionOverview(ready, 'thread').waiting[0]?.status).toBe('ready')
    const again = workspace([{ ...ready.workHandoffs[0]!, goalConfirmedAt: 7, goalCompletion: { status: 'complete', operation: 'commit', repos: [] } }])
    expect(sitsSettled(again, again.chats.find((row) => row.id === 'session')!)).toBe(true)
    expect(projectSessionOverview(again, 'thread').settled[0]?.status).toBe('confirmed')
    expect(inbox(again).unsettled.map((row) => row.chat.id)).not.toContain('session')
  })

  it('reads one settled signal for the control and the group: stamped, confirmed, unsettled after confirm', () => {
    const control = (state: WorkspaceState) => sitsSettled(state, state.chats.find((entry) => entry.id === 'session')!)
    const inSettled = (state: WorkspaceState) => projectSessionOverview(state, 'thread').settled.some((row) => row.key === 'session')
    const confirmed = { ...started, goalReachedAt: 3, goalReport: { result: 'Done.' }, goalConfirmedAt: 4 }

    // Stamped: The user settled it.
    const stamped = withChatSettled(workspace([started]), 'session', true, 10)
    expect([control(stamped), inSettled(stamped)]).toEqual([true, true])

    // Confirmed without a stamp: listed under Settled, so the control is filled too.
    const open = workspace([confirmed])
    expect(open.chats.find((entry) => entry.id === 'session')?.settledAt).toBeNull()
    expect([control(open), inSettled(open)]).toEqual([true, true])

    // Unsettled after confirm: the control offers Settle again and the quiet Session reads
    // Done under Working (2026-11-28); a fresh snapshot keeps both.
    const out = withChatSettled(open, 'session', false, 11)
    expect([control(out), inSettled(out)]).toEqual([false, false])
    expect(projectSessionOverview(out, 'thread').working.map((row) => [row.key, row.status])).toEqual([['session', 'done']])
    const snapshot = workspace(out.workHandoffs)
    expect([control(snapshot), inSettled(snapshot)]).toEqual([false, false])

    // Settling it again stamps it and drops the record, so a later unsettle works again.
    const again = withChatSettled(out, 'session', true, 12)
    expect([control(again), inSettled(again), again.workHandoffs[0]?.unsettledAt]).toEqual([true, true, undefined])
    expect(control(withChatSettled(again, 'session', false, 13))).toBe(false)

    // A stamped, confirmed session that is unsettled stays out as well.
    const stampedConfirmed = withChatSettled(workspace([{ ...confirmed, state: 'settled', result: 'Done.' }]), 'session', true, 10)
    expect(control(withChatSettled(stampedConfirmed, 'session', false, 11))).toBe(false)
  })

  it('files a session under Waiting while work it started outlives its turn, from an older server too', () => {
    const state = reduce(workspace([]), {
      type: 'directory', projects: [project], backgroundChatIds: ['session'],
      workHandoffs: [handoff('h1', { workChatId: 'session' }), handoff('h2', { workChatId: 'quiet' })],
      chats: [chat('thread', { mode: 'single', lastMessageAt: 5 }), chat('session', { lastMessageAt: 9 }), chat('loose'), chat('quiet')],
    })
    const overview = projectSessionOverview(state, 'thread')
    expect(overview.working.map((row) => [row.key, row.status])).toEqual([['quiet', 'done']])
    expect(overview.background).toMatchObject([{ key: 'session', status: 'background', line: 'Waiting on background work', running: false }])
    expect(overview.settled).toEqual([])
  })

  it('offers the oldest session question until it is answered or its turn ends', () => {
    let state = workspace([started], { awaitingInput: { session: ['request_1'] } })
    const asked: ThreadEvent = {
      id: 'e1', ts: 2, type: 'system_note', kind: 'info', text: 'session vraagt: Corners?',
      sessionQuestion: { sessionChatId: 'session', requestId: 'request_1', agentId: 'wren', title: 'Corners', questions: [{ id: 'corners', question: 'Corners?', options: [{ label: 'Round' }, { label: 'Square' }] }] },
    }
    state = reduce(state, { type: 'snapshot', chatId: 'thread', events: [asked], usage: {}, overrides: {} } as ServerMessage)
    expect(openThreadQuestion(state, 'thread')).toMatchObject({ sessionChatId: 'session', requestId: 'request_1', more: 0 })
    const answered: ThreadEvent = {
      id: 'e2', ts: 3, type: 'system_note', kind: 'info', text: 'Answered: Round',
      sessionAnswer: { sessionChatId: 'session', requestId: 'request_1', answers: { corners: 'Round' }, by: 'user' },
    }
    expect(openThreadQuestion(reduce(state, { type: 'event', chatId: 'thread', event: answered }), 'thread')).toBeNull()
  })

  it('offers Other answer on an answer from preferences until the user replaced it', () => {
    const questions = [{ id: 'corners', question: 'Corners?', options: [{ label: 'Round' }, { label: 'Square' }] }]
    const asked: ThreadEvent = { id: 'q', ts: 1, type: 'system_note', kind: 'info', text: 'asks', sessionQuestion: { sessionChatId: 'session', requestId: 'r1', agentId: 'wren', title: 'Corners', questions } }
    const fromThread: ThreadEvent = { id: 'a', ts: 2, type: 'system_note', kind: 'info', text: 'Answered from preferences.md: Round', sessionAnswer: { sessionChatId: 'session', requestId: 'r1', answers: { corners: 'Round' }, by: 'thread', preference: 'Corners are always round' } }
    const changed: ThreadEvent = { id: 'c', ts: 3, type: 'system_note', kind: 'info', text: 'Changed to: Square', sessionAnswer: { sessionChatId: 'session', requestId: 'r1', answers: { corners: 'Square' }, by: 'user' } }
    expect([...changeableAnswers([asked, fromThread])]).toEqual([['a', { sessionChatId: 'session', requestId: 'r1', agentId: 'wren', title: 'Corners', questions, answers: { corners: 'Round' } }]])
    expect(changeableAnswers([asked, fromThread, changed]).size).toBe(0)
  })
})

describe('a DM follow-up for a running Session', () => {
  const note: Row = { kind: 'event', key: 'n1', event: { id: 'n1', ts: 1, type: 'system_note', kind: 'info', text: 'Wacht.', workHandoffId: 'follow', workHandoffVersion: 1, workHandoffPhase: 'created' } }
  const card = (follow: WorkHandoff): WorkHandoffRow => {
    const [row] = projectWorkHandoffs([note], [follow], [chat('thread'), { ...chat('session'), title: 'Export button, renamed' }], [project], [])
    if (row?.kind !== 'work_handoff') throw new Error('no card')
    return row
  }
  const follow = handoff('follow', { sourceChatId: 'dm', acceptedAt: null, followUp: { sessionChatId: 'session', title: 'Export button' } })

  it('names the Session it goes to while it waits, and reads as sent, not deleted, once it went there', () => {
    const pending = card(follow)
    expect(pending).toMatchObject({ status: 'Working', acceptedAt: null, followUp: { sessionChatId: 'session', title: 'Export button, renamed', sent: false } })
    expect(followUpLine(pending.followUp!)).toBe('Follow-up for Session “Export button, renamed”')
    const sent = card({ ...follow, state: 'settled', acceptedAt: 3, followUp: { sessionChatId: 'session', title: 'Export button', sentAt: 3 } })
    expect(sent.status).toBe('Settled')
    expect(followUpLine(sent.followUp!)).toBe('Sent to Session “Export button, renamed”')
  })
})

describe('a DM brief handed to its project thread', () => {
  const note = (version: number): Row => ({
    kind: 'event', key: `n${version}`, event: { id: `n${version}`, ts: version, type: 'system_note', kind: 'info', text: 'Doorgegeven.', workHandoffId: 'brief', workHandoffVersion: version },
  })
  const card = (handoffs: WorkHandoff[]): WorkHandoffRow => {
    const [row] = projectWorkHandoffs([note(2)], handoffs, [chat('thread'), chat('session')], [project], [])
    if (row?.kind !== 'work_handoff') throw new Error('no card')
    return row
  }
  const brief = handoff('brief', { sourceChatId: 'dm', forwardedAt: 2, acceptedAt: 2, version: 2 })

  it('never offers Accept again and follows the session the thread started', () => {
    expect(card([brief])).toMatchObject({ acceptedAt: 2, status: 'Working', forwarded: { threadChatId: 'thread', phase: 'starting' } })
    expect(card([brief]).report).toBeUndefined()
    const linked = handoff('h1', { workChatId: 'session' })
    const withLink = { ...brief, threadHandoffId: 'h1' }
    expect(card([withLink, linked]).forwarded?.phase).toBe('working')
    const ready = { ...linked, goalReachedAt: 3, goalReport: { result: 'Done.' } }
    expect(forwardedLine(card([withLink, ready]))).toBe('Ready, confirm in project thread Manor')
    expect(card([withLink, ready]).report).toBeUndefined()
    expect(forwardedLine(card([withLink, { ...ready, goalConfirmedAt: 4 }]))).toBe('Confirmed in project thread Manor')
    // A report with nothing to commit is Ready and then Closed; working again, it is running, not Ready.
    const report = { ...ready, goalCompletion: { status: 'ready' as const, operation: 'none' as const, repos: [] } }
    expect(forwardedLine(card([withLink, report]))).toBe('Ready in project thread Manor')
    expect(forwardedLine(card([withLink, { ...report, goalConfirmedAt: 4 }]))).toBe('Closed in project thread Manor')
    const [running] = projectWorkHandoffs([note(2)], [withLink, report], [chat('thread'), chat('session')], [project], [], {}, () => ({ running: true, background: false, asking: false }))
    expect(running?.kind === 'work_handoff' && forwardedLine(running)).toBe('Running via project thread Manor')
    // The Session asks: the overview lists it under Needs you, and so does the line.
    const [asking] = projectWorkHandoffs([note(2)], [withLink, linked], [chat('thread'), chat('session')], [project], [], {}, () => ({ running: true, background: false, asking: true }))
    expect(asking?.kind === 'work_handoff' && forwardedLine(asking)).toBe('Needs you in project thread Manor')
    // Waiting on its own background work, with or without a report, it is neither running nor Ready.
    const waiting = () => ({ running: true, background: true, asking: false })
    for (const session of [linked, report]) {
      const [row] = projectWorkHandoffs([note(2)], [withLink, session], [chat('thread'), chat('session')], [project], [], {}, waiting)
      expect(row?.kind === 'work_handoff' && forwardedLine(row)).toBe('Waiting in project thread Manor')
    }
    // A brief whose Session has not started yet is neither running nor waiting.
    expect(forwardedLine(card([brief]))).toBe('To project thread Manor')
  })
})


describe('one status per Session, read by its card, its overview row and its project row', () => {
  const created = (handoffId: string): Row => ({
    kind: 'event', key: `note-${handoffId}`, event: {
      id: `note-${handoffId}`, ts: 1, type: 'system_note', kind: 'info', text: 'Proposed.',
      workHandoffId: handoffId, workHandoffVersion: 1, workHandoffPhase: 'created',
    },
  })
  const card = (state: WorkspaceState, handoffId: string) => {
    const rows = projectWorkHandoffs([created(handoffId)], state.workHandoffs, state.chats, state.projects, state.agents, state.checkoutStatus, sessionLiveOf(state))
    return rows[0] as WorkHandoffRow
  }
  const standing = (state: WorkspaceState, key: string) => {
    const overview = projectSessionOverview(state, 'thread')
    const group = (['waiting', 'working', 'background', 'settled'] as const).find((id) => overview[id].some((row) => row.key === key))
    const row = group === undefined ? undefined : overview[group].find((entry) => entry.key === key)
    return { group, status: row?.status, running: row?.running, waiting: row?.waiting }
  }
  const accepted = handoff('h1', { workChatId: 'session' })

  it('agrees while it works, asks, stops, settles and waits for Accept', () => {
    const running = reduce(workspace([accepted]), { type: 'turn_state', chatId: 'session', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 1 })
    expect(workCardStatus(card(running, 'h1'))?.text).toBe('Working')
    expect(standing(running, 'session')).toEqual({ group: 'working', status: 'working', running: true, waiting: false })
    expect(projectThreads(running)[0]).toMatchObject({ running: 1, waiting: false })

    // A question mid-turn is the user's move, so the card no longer claims Working.
    const asking = reduce(running, { type: 'directory', projects: [project], chats: running.chats, workHandoffs: [accepted], awaitingInput: { session: ['request_1'] } })
    expect(workCardStatus(card(asking, 'h1'))?.text).toBe('Waiting')
    expect(standing(asking, 'session')).toEqual({ group: 'waiting', status: 'waiting', running: false, waiting: true })
    expect(projectThreads(asking)[0]).toMatchObject({ running: 0, waiting: true })

    // Stopped, or a turn that ended without a result, reads Done (2026-11-24): its card and
    // its row in the thread; the overview keeps it under Working until it is settled (2026-11-28),
    // and nothing counts it as the user's move or as running.
    const stopped = reduce(running, { type: 'turn_state', chatId: 'session', turnId: 'turn_1', agentId: 'wren', state: 'done' } as ServerMessage)
    expect(workCardStatus(card(stopped, 'h1'))?.text).toBe('Done')
    expect(threadCardWaits(card(stopped, 'h1'))).toBe(false)
    expect(forwardedLine({ ...card(stopped, 'h1'), forwarded: { threadChatId: 'thread', phase: 'working' } })).toBe('Done in project thread Manor')
    expect(standing(stopped, 'session')).toEqual({ group: 'working', status: 'done', running: false, waiting: false })
    expect(projectThreads(stopped)[0]).toMatchObject({ running: 0, waiting: false })
    expect(sessionsDot(projectSessionOverview(stopped, 'thread'))).not.toBe('waiting')
    // Never stamped, so its settle control and the phone's list keep it live, with Settle.
    expect(sitsSettled(stopped, stopped.chats.find((entry) => entry.id === 'session')!)).toBe(false)
    expect(inbox(stopped).unsettled.find((row) => row.chat.id === 'session')).toMatchObject({ waiting: false })

    // The same quiet Session with changed files and no result is the user's move: its card
    // says what is open, and a running turn or a question takes the sentence away.
    const left = { ...accepted, goalUnpublished: 'stopped' as const }
    const unpublished = reduce(stopped, { type: 'directory', projects: [project], chats: stopped.chats, workHandoffs: [left] })
    expect(card(unpublished, 'h1')).toMatchObject({ unpublished: 'stopped' })
    expect(threadCardWaits(card(unpublished, 'h1'))).toBe(true)
    expect(standing(unpublished, 'session')).toEqual({ group: 'waiting', status: 'waiting', running: false, waiting: true })
    for (const busy of [running, asking]) {
      const state = reduce(busy, { type: 'directory', projects: [project], chats: busy.chats, workHandoffs: [left], runningTurns: busy === running ? { session: ['turn_1'] } : {}, awaitingInput: busy === asking ? { session: ['request_1'] } : {} })
      expect(card(state, 'h1').unpublished).toBeUndefined()
    }

    // Settled is the user's stamp, even with a turn still running.
    const settled = withChatSettled(running, 'session', true, 10)
    expect(workCardStatus(card(settled, 'h1'))?.text).toBe('Settled')
    expect(standing(settled, 'session')).toMatchObject({ group: 'settled', status: 'settled' })
    expect(projectThreads(settled)[0]).toMatchObject({ running: 0, waiting: false })
    // The phone's list card reads the same status, so it shows no spinner on a settled session either.
    expect(inbox(settled).settled.find((row) => row.chat.id === 'session')).toMatchObject({ running: false, waiting: false })

    // A proposal has no session yet; it waits on the user in the overview and on the project row.
    const proposed = workspace([handoff('h2', { acceptedAt: null, title: 'Exportknop', summary: 'Add an export button.' })])
    expect(card(proposed, 'h2')).toMatchObject({ session: 'proposed', acceptedAt: null })
    expect(workCardStatus(card(proposed, 'h2'))).toBeNull()
    expect(standing(proposed, 'work:h2')).toEqual({ group: 'waiting', status: 'proposed', running: false, waiting: true })
    expect(projectSessionOverview(proposed, 'thread').waiting[0]).toMatchObject({ chat: null, title: 'Exportknop', line: 'Add an export button.' })
    expect(projectThreads(proposed)[0]).toMatchObject({ running: 0, waiting: true })
  })

  it('reads a Session still running after a reconnect as Working, not Needs you', () => {
    const running = reduce(workspace([accepted]), { type: 'turn_state', chatId: 'session', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 1 })
    // The socket came back: every dot went dark, and the reconnect directory still lists the turn.
    const reconnected = reduce(clearRunningTurns(running), {
      type: 'directory', projects: [project], chats: running.chats, workHandoffs: [accepted], runningTurns: { session: ['turn_1'] },
    })
    expect(standing(reconnected, 'session')).toEqual({ group: 'working', status: 'working', running: true, waiting: false })
    expect(workCardStatus(card(reconnected, 'h1'))?.text).toBe('Working')
    // A question it still holds reads Needs you after the reconnect too.
    const asking = reduce(clearRunningTurns(running), {
      type: 'directory', projects: [project], chats: running.chats, workHandoffs: [accepted],
      runningTurns: { session: ['turn_1'] }, awaitingInput: { session: ['request_1'] },
    })
    expect(standing(asking, 'session')).toMatchObject({ group: 'waiting', status: 'waiting' })
  })

  it('reads Working once the user writes instead of answering the open question', () => {
    const running = reduce(workspace([accepted]), { type: 'turn_state', chatId: 'session', turnId: 'turn_1', agentId: 'wren', state: 'running', startedAt: 1 })
    const ask: ThreadEvent = { id: 'q1', ts: 2, type: 'user_input_request', agentId: 'wren', turnId: 'turn_1', requestId: 'request_1', questions: [{ id: 'a', question: 'Round?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    const steer: ThreadEvent = { id: 's1', ts: 3, type: 'user_message', text: 'Make it round.', mentions: [], steersTurnId: 'turn_1' }
    const asking = reduce(running, { type: 'event', chatId: 'session', event: ask })
    expect(standing(asking, 'session')).toMatchObject({ status: 'waiting' })

    // The card stays answerable, and the server says when it stops holding the turn: the
    // directory it sends on `supersede` no longer lists the question.
    const steered = reduce(asking, { type: 'event', chatId: 'session', event: steer })
    const superseded = reduce(steered, { type: 'directory', projects: [project], chats: running.chats, workHandoffs: [accepted], runningTurns: { session: ['turn_1'] }, awaitingInput: {} })
    expect(standing(superseded, 'session')).toEqual({ group: 'working', status: 'working', running: true, waiting: false })
    // Opening the Session rebuilds the same reading from its transcript.
    const opened = reduce(running, { type: 'snapshot', chatId: 'session', events: [ask, steer], usage: {}, activeTurn: { turnId: 'turn_1', agentId: 'wren', startedAt: 1 } })
    expect(standing(opened, 'session')).toMatchObject({ status: 'working' })
    // A question the steered turn asks afterwards waits on the user again.
    const again = reduce(superseded, { type: 'event', chatId: 'session', event: { ...ask, id: 'q2', ts: 4, requestId: 'request_2' } })
    expect(standing(again, 'session')).toMatchObject({ status: 'waiting' })
  })

  it('reads Waiting while work an ended turn started runs, and leaves it on a wake, its end, Stop or Settle', () => {
    const chats = workspace([accepted]).chats
    const listing = (extra: Partial<Extract<ServerMessage, { type: 'directory' }>>, handoffs = [accepted]) =>
      reduce(workspace(handoffs), { type: 'directory', projects: [project], chats, workHandoffs: handoffs, ...extra })
    const retry = { backgroundChatIds: ['session'], backgroundWork: { session: [{ title: 'Retry the  phone\nlaunch', kind: 'command' as const }] } }

    // The turn ended while its retry loop runs: Waiting, without a spinner, and not the user's move.
    const waiting = listing(retry)
    expect(standing(waiting, 'session')).toEqual({ group: 'background', status: 'background', running: false, waiting: false })
    expect(projectSessionOverview(waiting, 'thread').background[0]?.line).toBe('Retry the phone launch')
    expect(workCardStatus(card(waiting, 'h1'))).toEqual({ tone: 'ready', text: 'Waiting' })
    expect(card(waiting, 'h1').listed?.mark).toBe('working')
    expect(projectThreads(waiting)[0]).toMatchObject({ running: 0, waiting: false })
    expect(sessionsDot(projectSessionOverview(waiting, 'thread'))).toBeNull()

    // Its wake starts a turn: Working again.
    const woken = reduce(waiting, { type: 'turn_state', chatId: 'session', turnId: 'wake', agentId: 'wren', state: 'running', startedAt: 2 })
    expect(standing(woken, 'session')).toMatchObject({ group: 'working', status: 'working', running: true })

    // The work ended without a wake: back to how the turn ended, Done, or Ready for a result.
    expect(standing(listing({ backgroundChatIds: [], backgroundWork: {} }), 'session')).toMatchObject({ status: 'done' })
    const reported = { ...accepted, goalReport: { result: 'Done.' }, goalReachedAt: 3 }
    expect(standing(listing(retry, [reported]), 'session')).toMatchObject({ status: 'background' })
    expect(standing(listing({ backgroundWork: {} }, [reported]), 'session')).toMatchObject({ status: 'ready' })

    // Stop ends the work, so the next listing names none; a settled Session never waits.
    expect(standing(listing({}), 'session')).toMatchObject({ status: 'done' })
    expect(standing(withChatSettled(waiting, 'session', true, 10), 'session')).toMatchObject({ group: 'settled', status: 'settled' })

    // After Confirm, a blocked commit stays the user's move and a pending one Working, ahead of Waiting.
    const confirmed = { ...reported, goalConfirmedAt: 4 }
    const completion = (extra: Partial<NonNullable<WorkHandoff['goalCompletion']>>) => [{ ...confirmed, goalCompletion: { status: 'complete' as const, operation: 'commit' as const, repos: [], ...extra } }]
    expect(standing(listing(retry, completion({ status: 'blocked' })), 'session')).toMatchObject({ group: 'waiting', status: 'blocked' })
    expect(standing(listing(retry, completion({ status: 'pending' })), 'session')).toMatchObject({ group: 'working', status: 'working' })
    expect(standing(listing(retry, completion({})), 'session')).toMatchObject({ group: 'background', status: 'background' })

    // Several things running are counted, and a running Manor child counts as an agent.
    const child = { id: 'child', parentChatId: 'session', title: 'Review the diff', agentId: 'sage', turnId: 't', toolCallId: 'c', driver: 'claude' as const, model: 'claude-sonnet-5', effort: 'high' as const, state: 'running' as const, startedAt: 1, depth: 1 }
    expect(projectSessionOverview(listing({ subagents: [child] }), 'thread').background[0]?.line).toBe('Review the diff')
    expect(projectSessionOverview(listing({ ...retry, subagents: [child] }), 'thread').background[0]?.line).toBe('Waiting on 1 background agent and 1 command')
    // A question its child asks is the user's move, ahead of Waiting.
    const childAsks = { ...child, ask: { requestId: 'r1', questions: [{ id: 'q', question: 'Go?', options: [{ label: 'Yes' }, { label: 'No' }] }] } }
    expect(standing(listing({ ...retry, subagents: [childAsks] }), 'session')).toMatchObject({ group: 'waiting', status: 'waiting' })
  })

  it('drops a rejected or replaced proposal and files a confirmed result under Settled', () => {
    const rejected = workspace([handoff('h2', { acceptedAt: null, state: 'settled' }), handoff('h3', { acceptedAt: null, supersededById: 'h4' }), handoff('h4', { acceptedAt: null, revision: 2 })])
    expect(projectSessionOverview(rejected, 'thread').waiting.map((row) => row.key)).toEqual(['work:h4'])
    // A legacy proposal that owned its chat before Accept still leads to its card.
    const legacy = workspace([handoff('h5', { acceptedAt: null, workChatId: 'session' })])
    expect(projectSessionOverview(legacy, 'thread').waiting).toMatchObject([{ key: 'work:h5', chat: null, status: 'proposed' }])
    const confirmed = workspace([{ ...accepted, goalReachedAt: 3, goalReport: { result: 'Done.' }, goalConfirmedAt: 4 }])
    expect(workCardStatus(card(confirmed, 'h1'))?.text).toBe('Confirmed')
    expect(standing(confirmed, 'session')).toMatchObject({ group: 'settled', status: 'confirmed' })
    expect(projectThreads(confirmed)[0]).toMatchObject({ waiting: false })
    expect(inbox(confirmed).settled.find((row) => row.chat.id === 'session')).toMatchObject({ running: false, waiting: false })
  })
})

describe('a Session card in its project thread', () => {
  const note: Row = {
    kind: 'event', key: 'created', event: {
      id: 'created', ts: 1, type: 'system_note', kind: 'info', text: 'Proposed.',
      workHandoffId: 'h1', workHandoffVersion: 1, workHandoffPhase: 'created',
    },
  }
  const row = (state: ReturnType<typeof workspace>) =>
    projectWorkHandoffs([note], state.workHandoffs, state.chats, state.projects, state.agents, state.checkoutStatus, sessionLiveOf(state))[0] as WorkHandoffRow
  const settled = (one: WorkHandoff) => threadCardWaits(row(withChatSettled(workspace([one]), 'session', true, 5)))
  const stands = (one: WorkHandoff) => threadCardWaits(row(workspace([one])))
  const confirmed = { workChatId: 'session', goalReachedAt: 3, goalReport: { result: 'Export works.' }, goalConfirmedAt: 4 }

  it('stands while the user can act on it: a proposal to accept and a result to confirm', () => {
    expect(stands(handoff('h1', { acceptedAt: null }))).toBe(true)
    expect(stands(handoff('h1', { workChatId: 'session', goalReachedAt: 3, goalReport: { result: 'Export works.' } }))).toBe(true)
  })

  it('leaves the row to say it once nothing is asked', () => {
    // Accepted and quiet without a result.
    expect(stands(handoff('h1', { workChatId: 'session' }))).toBe(false)
    const busy = reduce(workspace([handoff('h1', { workChatId: 'session' })]), { type: 'turn_state', chatId: 'session', turnId: 't1', agentId: 'wren', state: 'running', startedAt: 1 })
    expect(threadCardWaits(row(busy))).toBe(false)
    expect(stands(handoff('h1', confirmed))).toBe(false)
    // Reopened after Confirm and quiet again: never Needs you.
    expect(stands(handoff('h1', { ...confirmed, unsettledAt: 5 }))).toBe(false)
    expect(settled(handoff('h1', { workChatId: 'session', result: 'Notes written.' }))).toBe(false)
  })

  it('stands for a commit that did not land, not for one on its way', () => {
    const landing = (status: 'pending' | 'blocked') => handoff('h1', { ...confirmed, goalCompletion: { status, operation: 'commit', repos: [] } })
    expect(stands(landing('pending'))).toBe(false)
    expect(stands(landing('blocked'))).toBe(true)
    // Stopped before Git showed the commit.
    expect(settled({ ...landing('pending'), state: 'settled' })).toBe(false)
  })
})

describe('project file writes in the thread', () => {
  const base = { ts: 1, type: 'system_note' as const, kind: 'info' as const }
  const write = (id: string, action: 'add' | 'replace' | 'remove' | 'restore' | 'create', file: string, line: string, turnId?: string): ThreadEvent => ({
    ...base, id, text: line,
    projectFileWrite: { file, action, by: 'Project thread', ...(action === 'remove' ? { old: line } : { line }), ...(turnId === undefined ? {} : { turnId }) },
  })
  const reply = (id: string, turnId: string): ThreadEvent => ({ id, ts: 1, type: 'agent_message', turnId, agentId: '__single__', messageId: id, text: 'Saved.' })
  const end = (id: string, turnId: string): ThreadEvent => ({ id, ts: 2, type: 'turn_result', turnId, agentId: '__single__', usage: { inputTokens: 0, outputTokens: 0 } } as ThreadEvent)

  it('folds each write into the turn that made it and leaves a Session’s write and a restore on their own rows', () => {
    const events = [
      reply('m1', 'turn_1'), write('w1', 'add', 'preferences.md', 'Corners are round', 'turn_1'), end('e1', 'turn_1'),
      reply('m2', 'turn_2'), end('e2', 'turn_2'),
      // A Session's status line names no turn: it never reads as the thread's reply.
      write('w2', 'add', 'notes.md', 'Export shipped'),
      write('w3', 'restore', 'notes.md', ''),
    ]
    const rows = rowsOf({ ...emptyThread, events })
    expect(rows.map((row) => row.kind === 'turn' ? `${row.turnId}:${row.fileWrites?.map((one) => one.file).join(',') ?? ''}` : row.key))
      .toEqual(['turn_1:preferences.md', 'turn_2:', 'w2', 'w3'])
  })

  it('folds a write stored before its turn’s first event into that turn once it exists', () => {
    const early = [write('w1', 'add', 'notes.md', 'First', 'turn_1'), write('w2', 'add', 'notes.md', 'Second', 'turn_1')]
    expect(rowsOf({ ...emptyThread, events: early }).map((row) => row.key)).toEqual(['w1', 'w2'])
    const rows = rowsOf({ ...emptyThread, events: [...early, reply('m1', 'turn_1'), end('e1', 'turn_1')] })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind === 'turn' ? rows[0].fileWrites?.map((one) => one.line) : undefined).toEqual(['First', 'Second'])
  })

  it('groups a turn’s writes per action and file, in the order they happened', () => {
    const writes = [
      write('a', 'add', 'preferences.md', 'Corners are round'),
      write('b', 'add', 'notes.md', 'Export shipped'),
      write('c', 'add', 'preferences.md', 'Rows keep one hairline'),
      write('d', 'replace', 'preferences.md', 'Corners are round, never square'),
      write('e', 'remove', 'notes.md', 'Old status'),
    ].map((event) => (event as Extract<ThreadEvent, { type: 'system_note' }>).projectFileWrite!)
    expect(fileWriteGroups(writes).map(({ label, lines }) => ({ label, lines }))).toEqual([
      { label: 'Saved 2 lines to preferences.md', lines: ['Corners are round', 'Rows keep one hairline'] },
      { label: 'Saved 1 line to notes.md', lines: ['Export shipped'] },
      { label: 'Updated 1 line in preferences.md', lines: ['Corners are round, never square'] },
      { label: 'Removed 1 line from notes.md', lines: ['Old status'] },
    ])
    // Each line keeps its write, which is what its Undo names.
    expect(fileWriteGroups(writes)[0]!.writes).toEqual([writes[0], writes[2]])
  })

  it('names an agent’s own notes as its notes, since the file is named after the agent', () => {
    const own = { file: 'sage.md', action: 'add' as const, line: 'Write in Dutch', agentId: 'sage', by: 'Sage' }
    expect(fileWriteGroups([own]).map((group) => group.label)).toEqual(['Saved 1 line to its notes'])
  })

  it('names a card the thread created, and a dated line it put on one', () => {
    const writes = [
      write('a', 'create', 'project_client_print.md', 'Print keeps square corners (2026-10-19)'),
      write('b', 'add', 'project_client_print.md', 'Bleed is 3 mm (2026-10-19)'),
    ].map((event) => (event as Extract<ThreadEvent, { type: 'system_note' }>).projectFileWrite!)
    expect(fileWriteGroups(writes).map((group) => group.label)).toEqual(['Created project_client_print.md', 'Saved 1 line to project_client_print.md'])
  })
})

describe('the project thread feed', () => {
  const events: ThreadEvent[] = [
    { id: 'e1', ts: 1, type: 'user_message', text: 'Start de export', mentions: [] },
    { id: 'e2', ts: 2, type: 'agent_message', turnId: 't1', agentId: '__single__', messageId: 'm1', text: 'Voorgesteld.' },
    { id: 'e3', ts: 3, type: 'turn_result', turnId: 't1', agentId: '__single__' },
    { id: 'e4', ts: 4, type: 'system_note', kind: 'info', text: 'Export asks: Ronde hoeken?',
      sessionQuestion: { sessionChatId: 's', requestId: 'r1', agentId: 'wren', title: 'Export', questions: [] } },
    { id: 'e5', ts: 5, type: 'user_message', source: 'project_thread', threadReason: 'question', text: 'wake', mentions: [] },
    { id: 'e6', ts: 6, type: 'agent_message', turnId: 't2', agentId: '__single__', messageId: 'm2', text: 'Beantwoord.' },
    { id: 'e7', ts: 7, type: 'turn_result', turnId: 't2', agentId: '__single__' },
    { id: 'e8', ts: 8, type: 'system_note', kind: 'info', text: 'Answered: Rond', sessionAnswer: { sessionChatId: 's', requestId: 'r1', answers: {}, by: 'user' } },
    { id: 'e9', ts: 9, type: 'system_note', kind: 'error', text: 'Verbinding weg' },
    { id: 'e10', ts: 10, type: 'user_message', source: 'project_thread', threadReason: 'brief', text: 'Task:\nBouw', mentions: [] },
    { id: 'e11', ts: 11, type: 'user_message', text: 'Top, bedankt', mentions: [] },
    { id: 'e12', ts: 12, type: 'user_message', source: 'background_wake', text: 'Helper klaar', mentions: [] },
    { id: 'e13', ts: 13, type: 'system_note', kind: 'info', agentId: '__single__', text: 'Manor runs at most 3 wakes per message.' },
  ]
  const rows = rowsOf({ ...emptyThread, events })

  it('keeps the user, the replies to them, errors, a DM brief and a persona\'s own notice, and lists the rest as updates', () => {
    expect(projectThreadFeed(rows).map((row) => row.key)).toEqual(['e1', 'turn:t1:__single__', 'e9', 'e10', 'e11', 'e13'])
    // Newest first; the question reads with its answer, and the wake labels are no update.
    expect(threadUpdates(rows)).toEqual([
      { key: 'e8', tag: 'Answer', text: 'Answered: Rond', at: 8, noteId: 'e8', question: 'Export asks: Ronde hoeken?' },
      { key: 'turn:t2:__single__', tag: 'Update', text: 'Beantwoord.', at: 7 },
    ])
    // The transcript itself is untouched: the context and the memory writer read the same events.
    expect(rows.map((row) => row.key)).toContain('e4')
  })

  it('keeps the thread\'s advice on a question with that question, never as a turn of its own', () => {
    const asked: ThreadEvent[] = [
      { id: 'u1', ts: 1, type: 'user_message', text: 'Start de export', mentions: [] },
      { id: 'q1', ts: 2, type: 'system_note', kind: 'info', text: 'Export asks: Ronde hoeken?', threadPending: 'prompt',
        sessionQuestion: { sessionChatId: 's', requestId: 'r1', agentId: 'wren', title: 'Export', questions: [] } },
      { id: 'w1', ts: 3, type: 'user_message', source: 'project_thread', threadReason: 'question', threadDelivered: ['q1'], text: 'wake', mentions: [] },
      { id: 'm1', ts: 4, type: 'agent_message', turnId: 't1', agentId: '__single__', messageId: 'm1', text: 'Ik zou kiezen voor **Rond**: past bij de rest.' },
      { id: 'e1', ts: 5, type: 'turn_result', turnId: 't1', agentId: '__single__' } as ThreadEvent,
    ]
    const pending = rowsOf({ ...emptyThread, events: asked })
    // While it waits, the card above the composer carries the advice and the thread shows only the user.
    expect(threadQuestionAdvice(pending).get('r1')).toBe('Ik zou kiezen voor Rond: past bij de rest.')
    expect(projectThreadFeed(pending).map((row) => row.key)).toEqual(['u1'])
    expect(threadUpdates(pending)).toEqual([])
    // Answered, the update carries both the question and the advice.
    const answer: ThreadEvent = { id: 'a1', ts: 6, type: 'system_note', kind: 'info', text: 'Answered: Rond', sessionAnswer: { sessionChatId: 's', requestId: 'r1', answers: {}, by: 'user' } }
    const answered = rowsOf({ ...emptyThread, events: [...asked, answer] })
    expect(projectThreadFeed(answered).map((row) => row.key)).toEqual(['u1'])
    expect(threadUpdates(answered)).toMatchObject([{ key: 'a1', question: 'Export asks: Ronde hoeken?', advice: 'Ik zou kiezen voor Rond: past bij de rest.' }])
    // A wake that carried more than questions, or a turn that wrote, is no advice: it stays a reply of its own.
    const mixed = asked.map((event) => event.id === 'w1' ? { ...event, threadDelivered: ['q1', 'l1'] } : event)
    const learning: ThreadEvent = { id: 'l1', ts: 2, type: 'system_note', kind: 'info', text: 'Learned.', threadPending: '- note: "x"' }
    const mixedRows = rowsOf({ ...emptyThread, events: [...mixed.slice(0, 2), learning, ...mixed.slice(2)] })
    expect(threadQuestionAdvice(mixedRows).size).toBe(0)
    const wrote: ThreadEvent = { id: 'x1', ts: 4, type: 'system_note', kind: 'info', text: 'w', projectFileWrite: { file: 'notes.md', action: 'add', line: 'Export waits', by: 'Project thread', turnId: 't1' } }
    const wroteRows = rowsOf({ ...emptyThread, events: [...asked.slice(0, 4), wrote, ...asked.slice(4)] })
    expect(threadQuestionAdvice(wroteRows).size).toBe(0)
    expect(projectThreadFeed(wroteRows).map((row) => row.key)).toEqual(['u1', 'turn:t1:__single__'])
    // Nor is a reply after another wake joined the chain, or one for a question the thread answered itself.
    const report: ThreadEvent = { id: 'w2', ts: 3, type: 'user_message', source: 'project_thread', threadReason: 'report', text: 'wake', mentions: [] }
    expect(threadQuestionAdvice(rowsOf({ ...emptyThread, events: [...asked.slice(0, 3), report, ...asked.slice(3)] })).size).toBe(0)
    const itself: ThreadEvent = { ...answer, sessionAnswer: { sessionChatId: 's', requestId: 'r1', answers: {}, by: 'thread' } }
    expect(threadQuestionAdvice(rowsOf({ ...emptyThread, events: [...asked, itself] })).size).toBe(0)
  })

  it('spaces the user and the row under a reply', () => {
    const card: Row = { kind: 'card_stack', key: 'cards:e1', cards: [] }
    const [mine, turn, error, brief, thanks] = projectThreadFeed(rows)
    expect(threadSpacing(mine!, undefined)).toBeUndefined()
    expect(threadSpacing(thanks!, brief!)).toBeUndefined()
    const list: Row = { kind: 'session_list', key: 'sessions:e1', sessions: [] }
    expect(threadSpacing(brief!, list)).toBe('beat')
    expect(threadSpacing(list, card)).toBeUndefined()
    expect(threadSpacing(card, list)).toBeUndefined()
    expect(threadSpacing(error!, turn!)).toBe('beat')
    expect(threadSpacing(card, turn!)).toBe('beat')
    expect(threadSpacing(turn!, mine!)).toBeUndefined()
    expect(threadSpacing(turn!, turn!)).toBeUndefined()
    expect(threadSpacing({ kind: 'pending', key: 'p', text: 'hoi', images: [], files: [], pageContexts: [] }, turn!)).toBe('beat')
  })
})

describe('the Session list in a project thread', () => {
  const card = (id: string, handoffId: string, ts: number): ThreadEvent => ({
    id, ts, type: 'system_note', kind: 'info', text: 'Proposed.', workHandoffId: handoffId, workHandoffVersion: 1, workHandoffPhase: 'created',
  })
  const note = (id: string, ts: number, file: string, line: string, action: 'add' | 'remove' = 'add'): ThreadEvent => ({
    id, ts, type: 'system_note', kind: 'info', text: line, projectFileWrite: { file, action, line, by: 'Export' },
  })
  const mine = (id: string, ts: number): ThreadEvent => ({ id, ts, type: 'user_message', text: 'Hoe staat het?', mentions: [] })
  const reply = (turnId: string, ts: number, text = 'Klaar.'): ThreadEvent[] => [
    { id: `m_${turnId}`, ts, type: 'agent_message', turnId, agentId: '__single__', messageId: `m_${turnId}`, text },
    { id: `r_${turnId}`, ts: ts + 1, type: 'turn_result', turnId, agentId: '__single__' } as ThreadEvent,
  ]
  const wake = (id: string, ts: number): ThreadEvent => ({ id, ts, type: 'user_message', source: 'project_thread', threadReason: 'report', text: 'wake', mentions: [] })
  const session = (id: string, extra: Partial<Chat> = {}): Chat => chat(id, { mode: 'single', lastTurnEnding: 'finished', ...extra })
  const sessions = [
    session('asks'), session('runs'), chat('fresh', { mode: 'single' }), session('broke', { lastTurnEnding: 'failed' }),
    session('halted', { lastTurnEnding: 'stopped' }), session('quiet'), session('confirmed', { settledAt: 9 }), session('ready'),
  ]
  const runs = (from: WorkspaceState, chatId: string): WorkspaceState =>
    ({ ...from, activity: { ...from.activity, [chatId]: { ...(from.activity[chatId] ?? { awaitingInput: [] }), runningTurns: ['t'] } as WorkspaceState['activity'][string] } })
  const state = runs(workspace([
    ...['asks', 'runs', 'fresh', 'broke', 'halted', 'quiet'].map((id) => handoff(`h_${id}`, { workChatId: id })),
    handoff('h_confirmed', { workChatId: 'confirmed', goalReachedAt: 2, goalReport: { result: 'Export works.' }, goalConfirmedAt: 3 }),
    handoff('h_ready', { workChatId: 'ready', goalReachedAt: 2, goalReport: { result: 'Ready.' } }),
    handoff('h_open', { acceptedAt: null }),
    handoff('h_rejected', { acceptedAt: null, state: 'settled' }),
    handoff('h_follow', { acceptedAt: 4, followUp: { sessionChatId: 'runs', title: 'runs', sentAt: 4 } }),
  ], {
    chats: [chat('thread', { mode: 'single' }), ...sessions],
    awaitingInput: { asks: ['request_1'] },
  }), 'runs')
  const rowsWith = (events: ThreadEvent[], from: WorkspaceState = state) => projectWorkHandoffs(
    rowsOf({ ...emptyThread, events }), from.workHandoffs, from.chats, from.projects, from.agents, from.checkoutStatus, sessionLiveOf(from))
  const feedOf = (events: ThreadEvent[]) => projectThreadFeed(rowsWith(events))
  const lists = (feed: Row[]) => feed.flatMap((row) => row.kind === 'session_list' ? [row] : [])
  const stacks = (feed: Row[]) => feed.flatMap((row) => row.kind === 'card_stack' ? [row.cards.map(({ key }) => key)] : [])
  const marks = (feed: Row[]) => lists(feed).map((row) => row.sessions.map(({ chatId, mark }) => `${chatId} ${mark}`))

  it('gives every status its dot, needs you first and done last', () => {
    const ids = ['confirmed', 'quiet', 'broke', 'fresh', 'runs', 'halted', 'asks']
    expect(marks(feedOf([mine('u1', 1), ...ids.map((id, index) => card(`c_${id}`, `h_${id}`, 2 + index))]))).toEqual([[
      'asks waiting', 'runs working', 'fresh started', 'broke failed', 'halted stopped', 'confirmed done', 'quiet done',
    ]])
  })

  it('stands beside a result that waits on Confirm, and not beside a proposal that still waits', () => {
    const feed = feedOf([mine('u1', 1), card('c1', 'h_open', 2), card('c2', 'h_ready', 3)])
    expect(feed.map((row) => row.key)).toEqual(['u1', 'cards:u1', 'sessions:u1'])
    expect(stacks(feed)).toEqual([['work:h_open', 'work:h_ready']])
    expect(marks(feed)).toEqual([['ready waiting']])
  })

  it('keeps a rejected proposal as a row in its own stretch, after the Sessions', () => {
    const events = [mine('u1', 1), card('c1', 'h_no', 2), card('c2', 'h_runs', 3), card('c3', 'h_quiet', 4), mine('u2', 5)]
    const wait = handoff('h_no', { title: 'Weekly export', acceptedAt: null })
    const withCard = (held: WorkHandoff) => rowsWith(events, { ...state, workHandoffs: [...state.workHandoffs, held] })
    const before = projectThreadFeed(withCard(wait))
    expect(before.map((row) => row.key)).toEqual(['u1', 'cards:u1', 'sessions:u1', 'u2'])
    const rows = withCard({ ...wait, state: 'settled', resultAt: 9 })
    const feed = projectThreadFeed(rows)
    expect(feed.map((row) => row.key)).toEqual(['u1', 'sessions:u1', 'u2'])
    expect(lists(feed)[0]!.sessions.map(({ mark }) => mark)).toEqual(['working', 'done', 'rejected'])
    expect(lists(feed)[0]!.sessions[2]).toEqual({
      chatId: null, title: 'Weekly export', mark: 'rejected', at: 9, cardKeys: ['work:h_no'],
    })
    // It waits on nothing, and a jump to its card lands on the list.
    expect(rows.filter((row) => row.kind === 'work_handoff' && threadCardWaits(row))).toEqual([])
    expect(feedPlaceOf(feed, rows, (row) => row.key === 'work:h_no')).toBe(1)
  })

  it('lists every rejected proposal, a follow-up included, and none that was replaced or deleted', () => {
    const settled = { acceptedAt: null, state: 'settled' as const, resultAt: 5 }
    const events = [mine('u1', 1), ...['h_v1', 'h_v2', 'h_lost', 'h_gone', 'h_later', 'h_first'].map((id, index) => card(`c_${id}`, id, 2 + index))]
    const feed = projectThreadFeed(rowsWith(events, { ...state, workHandoffs: [
      handoff('h_v1', { ...settled, supersededById: 'h_v2' }), handoff('h_v2', { ...settled, revision: 2 }),
      // Its newer version is out of the directory, as while that one starts.
      handoff('h_lost', { ...settled, supersededById: 'h_starting' }),
      handoff('h_gone', { ...settled, state: 'deleted' }),
      handoff('h_later', { ...settled, resultAt: 8, followUp: { sessionChatId: 'runs', title: 'runs' } }),
      handoff('h_first', { ...settled, resultAt: 3 }),
    ] }))
    expect(feed.map((row) => row.key)).toEqual(['u1', 'sessions:u1'])
    expect(lists(feed)[0]!.sessions.map(sessionEntryKey)).toEqual(['work:h_later', 'work:h_v2', 'work:h_first'])
  })

  it('counts a rejected proposal nowhere', () => {
    const rejected = workspace([handoff('h_no', { acceptedAt: null, state: 'settled', resultAt: 5 })])
    const { waiting, working, background, settled, archived } = projectSessionOverview(rejected, 'thread')
    expect([waiting, working, background, settled, archived]).toEqual([[], [], [], [], []])
  })

  it('stacks cards that follow each other, and keeps the stack when one joins or is decided', () => {
    const events = [mine('u1', 1), card('c1', 'h_open', 2), card('c2', 'h_ready', 3), ...reply('t1', 4), card('c3', 'h_later', 6)]
    const later = { ...state, workHandoffs: [...state.workHandoffs, handoff('h_later', { acceptedAt: null })] }
    const rows = rowsWith(events, later)
    const feed = projectThreadFeed(rows)
    // Nothing changed: the same row object, so a streamed delta draws no card again.
    expect(projectThreadFeed([...rows])[1]).toBe(feed[1])
    expect(feed.map((row) => row.key)).toEqual(['u1', 'cards:u1', 'turn:t1:__single__', 'cards:turn:t1:__single__', 'sessions:u1'])
    expect(stacks(feed)).toEqual([['work:h_open', 'work:h_ready'], ['work:h_later']])
    // The first card is decided: the same row, one card fewer.
    const decided = { ...later, workHandoffs: later.workHandoffs.map((entry) => entry.id === 'h_open' ? { ...entry, state: 'settled' as const } : entry) }
    const after = projectThreadFeed(rowsWith(events, decided))
    expect(after.map((row) => row.key)).toEqual(feed.map((row) => row.key))
    expect(stacks(after)).toEqual([['work:h_ready'], ['work:h_later']])
    // A jump to a card lands on its stack, also when its Session is listed below.
    expect(feed[feedPlaceOf(feed, rows, (row) => row.key === 'work:h_ready')]?.key).toBe('cards:u1')
  })

  it('keeps the card the user browsed to in front, then the one that takes its place', () => {
    const cards = ['a', 'b', 'c'].map((key) => ({ key }) as WorkHandoffRow)
    expect(stackFront(cards, undefined)).toBe(0)
    expect(stackFront(cards, { key: 'b', place: 1 })).toBe(1)
    expect(stackFront(cards.slice(1), { key: 'b', place: 1 })).toBe(0)
    expect(stackFront([cards[0]!, cards[2]!], { key: 'b', place: 1 })).toBe(1)
    expect(stackFront(cards.slice(0, 2), { key: 'c', place: 2 })).toBe(1)
  })

  it('draws one line from the title with a branch to every row', () => {
    expect(sessionBranches([15, 47])).toBe('M7 0V40M7 8q0 7 7 7H18M7 40q0 7 7 7H18')
    expect(sessionBranches([])).toBe('')
  })

  it('lists a Session once per stretch, a follow-up to it included, and again after the user writes', () => {
    const feed = feedOf([mine('u1', 1), card('c1', 'h_runs', 2), card('c2', 'h_follow', 3), mine('u2', 4), card('c3', 'h_quiet', 5)])
    expect(feed.map((row) => row.key)).toEqual(['u1', 'sessions:u1', 'u2', 'sessions:u2'])
    expect(marks(feed)).toEqual([['runs working'], ['quiet done']])
    expect(lists(feed)[0]?.sessions[0]?.cardKeys).toEqual(['work:h_runs', 'work:h_follow'])
  })

  it('moves a row when its Session changes, in the same list', () => {
    const events = [mine('u1', 1), card('c1', 'h_runs', 2), card('c2', 'h_fresh', 3)]
    const before = projectThreadFeed(rowsWith(events))
    const later = runs({ ...state, activity: {} }, 'fresh')
    const after = projectThreadFeed(rowsWith(events, later))
    expect(marks(before)).toEqual([['runs working', 'fresh started']])
    expect(marks(after)).toEqual([['fresh working', 'runs done']])
    expect(after.map((row) => row.key)).toEqual(before.map((row) => row.key))
    // Nothing changed: the same row object, so a streamed delta draws no list again.
    expect(lists(projectThreadFeed([...rowsWith(events, later)]))[0]).toBe(lists(after)[0])
  })

  it('names what each Session runs on, and follows a change', () => {
    const events = [mine('u1', 1), card('c1', 'h_runs', 2)]
    const on = (singleOverride?: Chat['singleOverride']) => {
      const { runtime } = lists(projectThreadFeed(rowsWith(events, {
        ...state, chats: state.chats.map((held) => held.id === 'runs' && singleOverride !== undefined ? { ...held, singleOverride } : held),
      })))[0]!.sessions[0]!
      return runtime && [runtime.driver, sessionRuntimeLabel(runtime)]
    }
    expect(on({ driver: 'claude', model: 'claude-opus-5-6', effort: 'high' })).toEqual(['claude', 'Opus 5.6, High'])
    expect(on({ driver: 'codex', model: 'gpt-6.1-sol', effort: 'medium' })).toEqual(['codex', 'GPT-6.1 Sol, Medium'])
    // The effort is unknown: no comma.
    expect(on({ driver: 'claude', model: 'claude-opus-5-6' })).toEqual(['claude', 'Opus 5.6'])
    // No model known, or Auto has not chosen one yet: the title stands alone.
    expect(on()).toBeUndefined()
    expect(on({ driver: 'claude', effort: 'high' })).toBeUndefined()
    expect(on({ driver: 'claude', model: 'claude-opus-5-6', effort: 'high', auto: true })).toBeUndefined()
    expect(on({ driver: 'claude', model: 'claude-opus-5-6', effort: 'high', auto: true, autoResolved: true })).toEqual(['claude', 'Opus 5.6, High'])
  })

  const entry = (chatId: string, mark: SessionMark, at = 1): SessionListEntry => ({ chatId, title: chatId, mark, at, cardKeys: [`work:${chatId}`] })
  const folded = (...entries: SessionListEntry[]) => {
    const { shown, more } = foldedSessions(orderedSessions(entries))
    return [shown.map(({ chatId }) => chatId), more]
  }

  it('folds the oldest finished rows above three, and never one that is not finished', () => {
    expect(folded(entry('a', 'done', 1), entry('b', 'done', 3), entry('c', 'done', 2))).toEqual([['b', 'c', 'a'], null])
    expect(folded(entry('a', 'done', 1), entry('b', 'done', 3), entry('c', 'done', 2), entry('d', 'working'), entry('e', 'started'))).toEqual([['d', 'e', 'b'], '2 more done'])
    expect(folded(entry('a', 'done'), entry('b', 'failed'), entry('c', 'stopped'), entry('d', 'waiting'), entry('e', 'working'))).toEqual([['d', 'e', 'b', 'c'], '1 more done'])
    const row = { kind: 'session_list' as const, key: 'sessions:u', sessions: orderedSessions([1, 2, 3, 4].map((at) => entry(`s${at}`, 'done', at))) }
    expect(foldsCard(row, 'work:s1')).toBe(true)
    expect(foldsCard(row, 'work:s4')).toBe(false)
    expect(foldsCard(row, 'work:other')).toBe(false)
  })

  it('folds rejected proposals away first, and never calls them done', () => {
    expect(folded(entry('no', 'rejected', 9), entry('a', 'done', 1), entry('b', 'working'))).toEqual([['b', 'a', 'no'], null])
    expect(folded(entry('no', 'rejected', 9), entry('a', 'done', 1), entry('b', 'working'), entry('c', 'started'))).toEqual([['b', 'c', 'a'], '1 more rejected'])
    expect(folded(entry('no', 'rejected'), entry('a', 'done', 1), entry('b', 'done', 2), entry('c', 'working'), entry('d', 'waiting'), entry('e', 'failed')))
      .toEqual([['d', 'c', 'e'], '2 more done, 1 rejected'])
  })

  it('draws nothing for a stretch of small updates, and lists them newest first with what they carry', () => {
    const rows = rowsWith([
      mine('u1', 1), note('n1', 2, 'notes.md', '[ ] Import started'), note('n2', 3, 'preferences.md', 'Square corners', 'remove'),
      { id: 'l1', ts: 4, type: 'system_note', kind: 'info', text: 'Export reached its goal with one learning.', threadPending: '- preference: "x"' },
      { id: 'p1', ts: 5, type: 'system_note', kind: 'info', text: 'Reported.', projectReport: { from: 'Export', kind: 'note', text: 'Half way.' } },
      { id: 'b1', ts: 6, type: 'system_note', kind: 'info', text: 'The previous 2 questions from “Export” were answered from preferences.md without asking you.' },
      ...reply('t0', 6), wake('k1', 7), ...reply('t1', 8, 'Vastgelegd.'),
      { id: 'w1', ts: 10, type: 'system_note', kind: 'info', text: 'w', projectFileWrite: { file: 'notes.md', action: 'add', line: 'Export shipped', by: 'Project thread', turnId: 't1' } },
    ])
    expect(projectThreadFeed(rows).map((row) => row.key)).toEqual(['u1', 'turn:t0:__single__'])
    const updates = threadUpdates(rows)
    expect(updates.map(({ key, text, tag }) => [key, text, tag])).toEqual([
      ['turn:t1:__single__#0', 'Export shipped', 'notes.md'],
      ['turn:t1:__single__', 'Vastgelegd.', 'Update'],
      ['b1', 'The previous 2 questions from “Export” were answered from preferences.md without asking you.', 'Update'],
      ['p1', 'Half way.', 'Report'],
      ['l1', 'Export reached its goal with one learning.', 'Learning'],
      ['n2', expect.any(String), 'Removed, preferences.md'],
      ['n1', 'Import started', 'notes.md'],
    ])
    expect(updates.filter((update) => update.write !== undefined).map((update) => update.write?.line)).toEqual(['Export shipped', 'Square corners', '[ ] Import started'])
  })

  it('keeps what fails, and what answers the user, in the thread', () => {
    const feed = feedOf([
      mine('u1', 1), { id: 'x1', ts: 2, type: 'system_note', kind: 'error', text: 'The Session could not start.' },
      { id: 'x2', ts: 3, type: 'system_note', kind: 'info', text: 'Context cleared.' },
    ])
    expect(feed.map((row) => row.key)).toEqual(['u1', 'x1', 'x2'])
  })

  it('leaves out the thread’s turn for a Session report, but never a turn the user started or steered', () => {
    expect(feedOf([mine('u1', 1), wake('k1', 2), ...reply('t1', 3), wake('k2', 10), ...reply('t2', 11)]).map((row) => row.key)).toEqual(['u1', 'turn:t1:__single__'])
    const steered = feedOf([
      mine('u1', 1), ...reply('t1', 2), card('c1', 'h_runs', 4), wake('k1', 5),
      { id: 'm_t2', ts: 6, type: 'agent_message', turnId: 't2', agentId: '__single__', messageId: 'm_t2', text: 'Bezig' },
      { id: 's1', ts: 7, type: 'user_message', text: 'Nee, rond.', mentions: [], steersTurnId: 't2' } as ThreadEvent,
      { id: 'r_t2', ts: 8, type: 'turn_result', turnId: 't2', agentId: '__single__' } as ThreadEvent,
      card('c2', 'h_quiet', 9),
    ])
    expect(steered.map((row) => row.key)).toEqual(['u1', 'turn:t1:__single__', 'sessions:u1', 'turn:t2:__single__', 'sessions:s1'])
  })

  it('shows a wake turn once it asks the user something, never while it only runs', () => {
    const running = rowsOf({
      ...emptyThread,
      events: [wake('k1', 1), { id: 'm1', ts: 2, type: 'agent_message', turnId: 't1', agentId: '__single__', messageId: 'm1', text: 'Bezig' }],
      liveTurns: [{ turnId: 't1', agentId: '__single__', state: 'running', startedAt: 2, messages: [] } as never],
    })
    expect(projectThreadFeed(running)).toEqual([])
    expect(threadUpdates(running)).toEqual([])
    const asking = projectThreadFeed(rowsOf({ ...emptyThread, events: [
      wake('k1', 1),
      { id: 'q1', ts: 2, type: 'user_input_request', turnId: 't1', agentId: '__single__', requestId: 'r1', questions: [{ id: 'a', question: 'Welke?', options: [{ label: 'A' }, { label: 'B' }] }] } as never,
      { id: 'r_t1', ts: 3, type: 'turn_result', turnId: 't1', agentId: '__single__' } as ThreadEvent,
    ] }))
    expect(asking.map((row) => row.kind)).toEqual(['turn'])
    for (const text of ['De vraag blijft op jou wachten: kloppen de labels of niet?', '**Kloppen de labels?**', '“Kloppen de labels?”', '(Kloppen de labels?)']) {
      expect(feedOf([wake('k1', 1), ...reply('t1', 2, text)]).map((row) => row.kind)).toEqual(['turn'])
    }
    expect(feedOf([wake('k1', 1), ...reply('t1', 2, 'Vastgelegd in de notities.')])).toEqual([])
  })

  it('lands a jump on the row itself, on the list of its Session, or on the moment an update belongs to', () => {
    const rows = rowsWith([note('n0', 0, 'notes.md', 'Zero'), mine('u1', 1), ...reply('t1', 2), note('n1', 4, 'notes.md', 'One'), card('c1', 'h_runs', 5), note('n2', 6, 'notes.md', 'Two')])
    const feed = projectThreadFeed(rows)
    const land = (key: string) => feed[feedPlaceOf(feed, rows, (row) => row.key === key)]?.key
    expect(feed.map((row) => row.key)).toEqual(['u1', 'turn:t1:__single__', 'sessions:u1'])
    expect(land('u1')).toBe('u1')
    expect(land('work:h_runs')).toBe('sessions:u1')
    expect(land('n1')).toBe('turn:t1:__single__')
    expect(land('n2')).toBe('sessions:u1')
    // Nothing drawn before it: the first row after it.
    expect(land('n0')).toBe('u1')
    expect(land('gone')).toBeUndefined()
  })
})

import type { Chat, Project, WorkHandoff } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { activeSessionMention, applySessionTitle, insertSessionRef, matchSessions, projectSessionMentions, sessionDraftSpans, sessionDraftToWire } from './sessionMentions'
import { emptyWorkspace, reduce } from './workspaceState'

const project: Project = { id: 'p1', name: 'Manor', icon: 'home', color: '#8A8F98', repoPaths: [], memoryScope: 'project', threadChatId: 'thread' }
const chat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: project.id, kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null }, ...extra,
})
const handoff = (id: string, workChatId: string | null, extra: Partial<WorkHandoff> = {}): WorkHandoff => ({
  id, sourceChatId: 'thread', sourceTurnId: 't', workChatId, projectId: project.id, projectName: project.name,
  title: id, leadAgentId: 'wren', leadAgentName: 'Wren', supportingAgentIds: [], supportingAgentNames: [],
  acceptedAt: 1, state: 'active', result: null, resultAt: null, version: 1, createdAt: 1, ...extra,
})

describe('the Sessions a project thread can name', () => {
  it('lists the thread\'s own Sessions, open first then settled, newest first, without archived, proposals or other chats', () => {
    const state = reduce(emptyWorkspace, {
      type: 'directory',
      projects: [project],
      chats: [
        chat('thread', { mode: 'single' }),
        chat('old-open', { title: 'Export button', lastMessageAt: 3 }),
        chat('new-open', { title: 'New chat', lastMessageAt: 8 }),
        chat('settled', { title: 'Label wraps', lastMessageAt: 9, settledAt: 9 }),
        chat('archived', { title: 'Gone', archivedAt: 4 }),
        chat('loose', { title: 'Not from the thread' }),
      ],
      workHandoffs: [
        handoff('h1', 'old-open'), handoff('h2', 'new-open'), handoff('h3', 'settled'), handoff('h4', 'archived'),
        handoff('h5', null, { acceptedAt: null }),
      ],
    })
    expect(projectSessionMentions(state, 'thread')).toEqual([
      { chatId: 'new-open', title: 'New Session', settled: false },
      { chatId: 'old-open', title: 'Export button', settled: false },
      { chatId: 'settled', title: 'Label wraps', settled: true },
    ])
    expect(projectSessionMentions(state, 'loose')).toEqual([])
  })
})

describe('naming a Session in the composer', () => {
  const rows = [{ chatId: 'a', title: 'Fix the login page' }, { chatId: 'b', title: 'Login copy' }, { chatId: 'c', title: 'Export button' }]

  it('reads a query with spaces after the @ and matches every word, prefix first', () => {
    expect(activeSessionMention('send to @log', 12)).toEqual({ start: 8, query: 'log' })
    expect(activeSessionMention('send to @fix log', 16)).toEqual({ start: 8, query: 'fix log' })
    expect(activeSessionMention('mail me@home', 12)).toBeNull()
    expect(activeSessionMention('@ space', 7)).toBeNull()
    expect(matchSessions(rows, 'log').map((row) => row.chatId)).toEqual(['b', 'a'])
    expect(matchSessions(rows, 'fix log').map((row) => row.chatId)).toEqual(['a'])
    expect(matchSessions(rows, 'and then more words')).toEqual([])
    expect(matchSessions(rows, '').map((row) => row.chatId)).toEqual(['a', 'b', 'c'])
  })

  it('puts a desktop reference in place of the query and keeps one number per Session', () => {
    const first = insertSessionRef('Send to @fix', [], rows[0]!, 12, 8)!
    expect(first).toEqual({ text: 'Send to [Session #1] ', sessions: [{ chatId: 'a', title: 'Fix the login page' }], caret: 21 })
    const again = insertSessionRef(`${first.text}and @fi`, first.sessions, rows[0]!, first.text.length + 7, first.text.length + 4)!
    expect(again.text).toBe('Send to [Session #1] and [Session #1] ')
    expect(again.sessions).toHaveLength(1)
  })

  it('stages a phone title token, lets an edit inside it turn it to prose, and sends numbered references', () => {
    const picked = applySessionTitle('Read @exp', [], rows[2]!, 9, 5)
    expect(picked).toEqual({ text: 'Read @Export button ', staged: [{ chatId: 'c', title: 'Export button' }], caret: 20 })
    const both = applySessionTitle(`${picked.text}then @lo`, picked.staged, rows[1]!, picked.text.length + 8, picked.text.length + 5)
    expect(sessionDraftSpans(both.text, both.staged).map((span) => span.number)).toEqual([1, 2])
    expect(sessionDraftToWire(both.text, both.staged)).toEqual({
      text: 'Read [Session #1] then [Session #2] ',
      sessions: [{ chatId: 'c', title: 'Export button' }, { chatId: 'b', title: 'Login copy' }],
    })
    // "@Export butto" no longer names the Session, so it goes out as typed and the list drops it.
    expect(sessionDraftToWire('Read @Export butto', picked.staged)).toEqual({ text: 'Read @Export butto', sessions: [] })
    expect(sessionDraftToWire('Read @Export buttons', picked.staged).sessions).toEqual([])
  })
})

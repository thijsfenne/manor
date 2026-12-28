import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TrackSchema, WorkHandoffSchema } from '@manor/contracts'
import { expect, it } from 'vitest'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { asOlderManor } from './olderDatabase.js'
import { sage } from './helpers.js'

/** The rows a Manor on version 31 wrote, in its own names. */
const runtime = { driver: 'claude', model: 'claude-opus-5-6', effort: 'high' }
const plan = {
  revision: 2, goal: 'Every chat opens within 100 ms', items: [
    { key: 'measure', title: 'Measure opens', summary: 'Measures each open.', runtime, task: 'Measure how long a chat takes to open.', after: [] },
    { key: 'cache', title: 'Keep a copy', summary: 'Draws a chat from disk.', runtime, task: 'Keep a copy of the newest chats.', after: ['measure'] },
  ],
}
const running = {
  id: 'wt-1', projectId: 'project', chatId: 'thread-chat', sourceChatId: 'project-chat', title: 'Performance', icon: 'target',
  state: 'active', createdAt: 100, approved: plan, extrasSinceUser: 1,
  items: [
    { ...plan.items[0], origin: 'plan', state: 'started', attempt: 1 },
    { ...plan.items[1], origin: 'extra', why: 'The goal needs it.', state: 'planned', attempt: 1 },
  ],
  branch: { name: 'manor/performance', into: 'main' }, landed: { measure: 900 },
}
const settled = {
  id: 'wt-2', projectId: 'project', chatId: 'settled-chat', sourceChatId: 'project-chat', title: 'Code review', icon: 'target',
  state: 'settled', createdAt: 50, approved: { ...plan, revision: 1 }, items: [{ ...plan.items[0], origin: 'plan', state: 'dropped', attempt: 1 }],
  extrasSinceUser: 0, finishedAt: 80, settledAt: 90,
}
const said = 'The work thread asked plan_work_thread about "workThread" and work-thread:wt-1:1.'

it('keeps a work thread from before the rename, with its goal, Sessions and history, as a Track', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'manor-tracks-'))
  const filename = path.join(dir, 'manor.sqlite')
  try {
    const before = createSqliteStore({ filename, seed: true, bots: [sage] })
    const project = await before.createProject('Manor')
    const chat = await before.createChat({ projectId: project.id, title: 'Performance' })
    const session = await before.createChat({ projectId: project.id, title: 'Measure opens' })
    await before.appendEvent(chat.id, { type: 'user_message', text: said, mentions: [] })
    const { handoff: started } = await before.reserveWorkHandoff({
      sourceChatId: chat.id, sourceTurnId: 'work-thread:wt-1:1', assignmentKey: 'measure', projectId: project.id, projectName: 'Manor',
      title: 'Measure opens', task: said, leadBotId: 'sage', leadBotName: 'Sage', supportingBotIds: [], supportingBotNames: [],
    })
    const proposed = await before.finalizeWorkHandoff(started.id, session.id, { type: 'system_note', kind: 'info', text: 'Started.' })
    const put = before.db.prepare('INSERT INTO records (collection, key, value) VALUES (?, ?, ?)')
    const stored = { ...running, projectId: project.id, chatId: chat.id }
    put.run('workThreads', 'wt-1', JSON.stringify(stored))
    put.run('workThreads', 'wt-2', JSON.stringify(settled))
    const event = before.db.prepare('INSERT INTO events (event_id, chat_id, payload) VALUES (?, ?, ?)')
    const write = (id: string, body: object) => event.run(id, chat.id, JSON.stringify({ id, ts: 300, ...body }))
    write('evt-901', { type: 'system_note', kind: 'info', text: 'Work thread proposed: Performance', workThread: { id: 'wt-1', as: 'card', revision: 2 } })
    write('evt-902', { type: 'tool_use', botId: 'sage', turnId: 't', tool: 'mcp__work__plan_work_thread', detail: 'plan_work_thread' })
    write('evt-903', { type: 'tool_result', botId: 'sage', turnId: 't', tool: 'work.plan_work_thread', outcome: 'success' })
    asOlderManor(before.db, 31)
    before.close()

    const after = createSqliteStore({ filename, seed: false, bots: [sage] })
    try {
      expect(await after.listTracks()).toEqual([stored, settled])
      for (const track of await after.listTracks()) expect(TrackSchema.parse(track)).toEqual(track)
      expect(await after.trackForChat(chat.id)).toMatchObject({ id: 'wt-1', state: 'active', approved: { goal: plan.goal } })
      // The Track finds the Session it started by this turn, and starts it a second time without it.
      const handoff = await after.workHandoffForSourceTurn(chat.id, 'track:wt-1:1')
      expect(handoff).toEqual({ ...proposed, sourceTurnId: 'track:wt-1:1' })
      expect(WorkHandoffSchema.parse(handoff).task).toBe(said)

      const events = await after.loadEvents(chat.id)
      expect(events.find((row) => row.type === 'user_message')).toMatchObject({ text: said })
      const card = events.find((row) => row.id === 'evt-901')
      expect(card).toMatchObject({ text: 'Work thread proposed: Performance', track: { id: 'wt-1', as: 'card', revision: 2 } })
      expect(card).not.toHaveProperty('workThread')
      expect(events.find((row) => row.id === 'evt-902')).toMatchObject({ tool: 'mcp__work__plan_track', detail: 'plan_work_thread' })
      expect(events.find((row) => row.id === 'evt-903')).toMatchObject({ tool: 'work.plan_track' })
      expect(await after.getChat(session.id)).toMatchObject({ title: 'Measure opens' })
      // Search still finds each message once.
      expect(after.db.prepare("SELECT count(*) AS n FROM message_search WHERE message_search MATCH 'asked'").get()).toEqual({ n: 1 })
      // The copy made before the update is the way back.
      expect(readdirSync(path.join(dir, 'pre-migration')).some((name) => name.startsWith('manor-v31-'))).toBe(true)
    } finally {
      after.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

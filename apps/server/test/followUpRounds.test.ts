import { modelTextOf, type Driver, type RuntimeEvent, type TurnInput } from '@manor/contracts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { interactionMcpAttachment } from '../src/mcp/interactionAttachment.js'
import { Orchestrator } from '../src/orchestrator.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { GOAL_CONTINUE_NUDGE } from '../src/turnRunner.js'
import { WorkModule } from '../src/workModule.js'
import { roster, scratchFor, seededChat, until } from './helpers.js'

/**
 * A Single Session after its result, against a real Git folder. The message picks what the
 * turn does: `edit` writes the file, `report` calls goal_reached, `settle` and `unsettle`
 * are the user's own clicks while that turn runs.
 */
const roots: string[] = []
afterEach(() => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

async function session() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'manor-follow-up-'))
  roots.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  await writeFile(path.join(root, 'a.ts'), 'before\n')
  git('add', '.')
  git('commit', '-qm', 'Initial')

  const store = createMemoryStore({ bots: roster })
  const { projectId } = await seededChat(store)
  const seen: TurnInput[] = []
  const calls: ({ note: string } | { error: string })[] = []
  let live = { chatId: '', botId: '', turnId: '' }
  let round = 0
  let reportOnWake = false
  let readOnly = false
  let asked = false
  let limited = false
  let chatId = ''
  async function* play(input: TurnInput): AsyncGenerator<RuntimeEvent> {
    if (input.threadId !== chatId) {
      // A subagent that works only once the user has asked how far it is.
      await until(() => asked && orchestrator.activeTurn(chatId) === undefined, 'the end of the status question')
      if (!readOnly) {
        const after = 'export const background = true\n'
        await writeFile(path.join(root, 'b.ts'), after)
        yield { type: 'tool_use', toolCallId: 'child_edit', tool: 'Write', edits: [{ path: path.join(root, 'b.ts'), after }] }
        yield { type: 'tool_result', toolCallId: 'child_edit', outcome: 'success' }
      }
      yield { type: 'result', text: 'Finished.', sessionId: 'child' }
      return
    }
    seen.push(input)
    const turn = live
    const last = [...input.catchUp].reverse().find((event) => event.type === 'user_message')
    const text = last?.type === 'user_message' ? modelTextOf(last) : ''
    const woken = last?.type === 'user_message' && last.source === 'background_wake'
    const nudged = input.catchUp.at(-1)?.type === 'system_note'
    if (text.startsWith('[Manor] The user confirmed')) {
      git('commit', '-qam', `Round ${round}`)
      calls.push(await orchestrator.recordGoalClaims(turn, [{ claim: 'Committed.', level: 'stated' }], { result: 'Committed.' }))
      yield { type: 'result', text: 'Committed.', sessionId: 's' }
      return
    }
    if (text.includes('until the limit')) limited = true
    // The continuation of such a turn is stopped by the plan's limit, once.
    else if (limited && nudged) {
      limited = false
      yield { type: 'error', message: "You've hit your session limit", usageLimit: { resetsAt: Date.now() + 3_600_000 } }
      return
    }
    if (text.startsWith('delegate')) {
      reportOnWake = text.includes('report')
      readOnly = text.includes('read only')
      await orchestrator.subagents.delegate(turn, { task: 'Change a.ts.', model: 'claude-sonnet-5-5', effort: 'high', wait: false })
      yield { type: 'result', text: 'Started.', sessionId: 's' }
      return
    }
    if (text === 'how far is it?') asked = true
    if (woken) {
      yield { type: 'tool_use', toolCallId: 'check_wake', tool: 'Shell', command: 'pnpm test' }
      yield { type: 'tool_result', toolCallId: 'check_wake', outcome: 'success' }
    }
    if (text.includes('edit') && !nudged && !woken) {
      round += 1
      const after = `export const round = ${round}\n`
      await writeFile(path.join(root, 'a.ts'), after)
      // The check below has to land on a later millisecond than the file's own write time.
      await new Promise((resolve) => setTimeout(resolve, 5))
      yield { type: 'tool_use', toolCallId: `edit_${round}`, tool: 'Edit', edits: [{ path: path.join(root, 'a.ts'), after }] }
      yield { type: 'tool_result', toolCallId: `edit_${round}`, outcome: 'success' }
      yield { type: 'tool_use', toolCallId: `check_${round}`, tool: 'Shell', command: 'pnpm test' }
      yield { type: 'tool_result', toolCallId: `check_${round}`, outcome: 'success' }
    }
    if (text.includes('settle')) await module.setSettled(turn.chatId, !text.includes('unsettle'))
    if (woken ? reportOnWake : text.includes('report')) {
      const call = await orchestrator.recordGoalClaims(turn, [{ claim: 'Fixed.', level: 'ran', ref: 'pnpm test' }],
        { result: `Round ${round} works.`, commit: { subject: `Add round ${round}` } })
      calls.push(call)
      yield { type: 'tool_use', toolCallId: `goal_${round}`, tool: 'mcp__manor__goal_reached' }
      yield { type: 'tool_result', toolCallId: `goal_${round}`, outcome: 'error' in call ? 'error' : 'success' }
    }
    yield { type: 'result', text: 'Done.', sessionId: 's' }
  }
  const driver: Driver = { startTurn: (input) => ({ events: play(input), stop: () => undefined }) }
  const orchestrator: Orchestrator = new Orchestrator({
    bots: () => roster, store, mcpServers: () => [], skills: () => [], resolveDriver: () => driver,
    ensureScratchDir: scratchFor, emit: () => undefined, usageLimitResetAt: () => undefined,
    interactionMcp: (chatId, bot, turnId, allowAsk, permissions) => {
      live = { chatId, botId: bot.id, turnId }
      return interactionMcpAttachment('http://127.0.0.1:8787/internal/user-input', 'capability', { allowAsk, allowGoal: permissions?.allowGoal === true })
    },
  })
  const module = new WorkModule({ store, bots: () => roster, orchestrator, broadcast: () => undefined, broadcastDirectory: async () => undefined })

  await store.updateProject(projectId, 'Manor', [root])
  const source = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  const { handoff } = await store.reserveWorkHandoff({
    sourceChatId: source.id, sourceTurnId: 'proposal', projectId, projectName: 'Manor', title: 'Fix the bug',
    task: 'Fix the bug.', authorBotId: 'sage', leadBotId: 'smith', leadBotName: 'Smith', supportingBotIds: [], supportingBotNames: [],
  })
  const { workChatId } = await store.materializeWorkHandoff(handoff.id, { driver: 'claude', model: 'claude-opus-5', effort: 'high' })
  chatId = workChatId!
  await store.acceptWorkHandoff(chatId)

  const current = async () => (await store.workHandoffForTarget(chatId))!
  const say = (text: string) => orchestrator.submitUserMessage(chatId, text)
  /** Confirms the open result and lets the commit land, which settles the Session. */
  const confirm = async () => {
    const held = await current()
    await module.confirmGoal(held.id, undefined, held.version)
    await orchestrator.runExclusive(chatId, async () => undefined)
    await module.reconcileCompletion(chatId)
    expect((await store.getChat(chatId))?.settledAt).toEqual(expect.any(Number))
    return current()
  }
  return { store, orchestrator, module, chatId, sourceChatId: source.id, seen, calls, current, say, confirm, git }
}

describe('follow-up work after a result', () => {
  it.each(['unconfirmed', 'confirmed, then unsettled', 'confirmed, unsettled during the turn', 'confirmed and still settled'] as const)(
    'publishes the same call as a new result when a turn changes files (%s)', async (state) => {
      const h = await session()
      await h.say('edit and report')
      let previous = await h.current()
      if (state !== 'unconfirmed') previous = await h.confirm()
      if (state === 'confirmed, then unsettled') await h.module.setSettled(h.chatId, false)
      const turns = h.seen.length

      await h.say(state === 'confirmed, unsettled during the turn' ? 'edit, unsettle and report' : 'edit and report again')

      expect(h.calls.at(-1)).toEqual({ note: expect.stringContaining('result card') })
      // That one turn is all it took: no continuation asks for the report again.
      expect(h.seen).toHaveLength(turns + 1)
      const next = await h.current()
      expect(next).toMatchObject({ state: 'active', goalReport: { result: 'Round 2 works.', commit: { subject: 'Add round 2' } } })
      expect(next.goalConfirmedAt).toBeUndefined()
      expect(next.goalUnpublished).toBeUndefined()
      expect((await h.store.getChat(h.chatId))?.settledAt).toBeNull()
      expect((await h.store.loadEvents(h.sourceChatId)).at(-1)).toMatchObject({ text: 'Round 2 works.', workHandoffVersion: next.version })
      expect(next.goalConfirmations?.map((entry) => entry.confirmedAt)).toEqual(state === 'unconfirmed' ? undefined : [previous.goalConfirmedAt])

      // The old card is stale; the new one commits its own message's round and settles again.
      await expect(h.module.confirmGoal(previous.id, undefined, previous.version)).rejects.toThrow('has changed')
      expect((await h.confirm()).goalConfirmedAt).toEqual(expect.any(Number))
      expect(h.git('status', '--porcelain')).toBe('')
    }, 20_000)

  it.each(['unconfirmed', 'confirmed'] as const)('makes no new card for a turn without changed files (%s)', async (state) => {
    const h = await session()
    await h.say('edit and report')
    const held = state === 'confirmed' ? await h.confirm() : await h.current()

    await h.say('report once more')

    expect(h.calls.at(-1)).toEqual({ error: expect.stringContaining('changed no files') })
    expect(await h.current()).toEqual(held)
  })

  it('says why there is no result when a settled Session changed files and never reported, and stays open', async () => {
    const h = await session()
    await h.say('edit and report')
    await h.confirm()

    await h.say('edit only')

    // One continuation asks for the result; after that the card says it is missing.
    expect(h.seen.filter((input) => input.catchUp.some((event) => event.type === 'system_note' && event.text === GOAL_CONTINUE_NUDGE))).toHaveLength(1)
    const left = await h.current()
    expect(left).toMatchObject({ state: 'active', goalUnpublished: 'ended' })
    expect(left.goalReachedAt).toBeUndefined()
    expect((await h.store.loadEvents(h.sourceChatId)).at(-1)).toMatchObject({ workHandoffPhase: 'reopened', workHandoffVersion: left.version })
    expect(await h.module.resettleWhenQuiet(h.chatId)).toBe(false)
    expect((await h.store.getChat(h.chatId))?.settledAt).toBeNull()

    await h.say('edit and report')
    expect(await h.current()).toMatchObject({ goalReport: { result: 'Round 3 works.' } })
    expect((await h.current()).goalUnpublished).toBeUndefined()
  }, 20_000)

  it('waits for the reset when the limit stops its continuation too, calls nothing failed, and then reports', async () => {
    const h = await session()
    await h.say('edit until the limit')

    const [pause] = await h.store.listUsageContinuations()
    expect(pause).toMatchObject({ chatId: h.chatId, attempt: 1 })
    expect((await h.current()).goalUnpublished).toBeUndefined()
    expect(JSON.stringify(await h.store.loadEvents(h.sourceChatId))).not.toContain('turn failed')

    await h.store.claimDueUsageContinuations(pause!.continueAt)
    await h.orchestrator.continueAfterUsageLimit(pause!)
    await until(() => h.orchestrator.isIdle(h.chatId), 'the continued turn')
    expect(await h.current()).toMatchObject({ goalReport: { result: 'Round 1 works.' } })
  }, 20_000)

  it('keeps the turns that finish a confirmed result under that Confirm', async () => {
    const h = await session()
    await h.say('edit and report')
    const confirmed = await h.confirm()
    // The commit turn's own call: the user already confirmed this result.
    expect(h.calls.at(-1)).toEqual({ error: expect.stringContaining('already confirmed') })

    const trouble = await h.store.appendEvent(h.chatId, {
      type: 'user_message', text: '', instruction: 'edit the conflict and report', mentions: [], dispatchState: 'pending',
      mergeTrouble: { handoffId: confirmed.id, kind: 'conflict' },
    })
    if (trouble.type !== 'user_message') throw new Error('Missing merge message')
    await h.orchestrator.runStoredUserMessage(h.chatId, trouble)

    expect(h.calls.at(-1)).toEqual({ error: expect.stringContaining('already confirmed') })
    expect(await h.current()).toMatchObject({ version: confirmed.version, goalConfirmedAt: confirmed.goalConfirmedAt })
  }, 20_000)

  it.each([true, false])('takes up what background work changed for a settled Session after its turn ended (reported: %s)', async (reports) => {
    const h = await session()
    await h.say('edit and report')
    const confirmed = await h.confirm()

    await h.say(reports ? 'delegate and report' : 'delegate')
    await h.say('how far is it?')
    await vi.waitFor(async () => expect((await h.current()).version).toBeGreaterThan(confirmed.version), { timeout: 5_000 })
    await h.orchestrator.runExclusive(h.chatId, async () => undefined)

    const next = await h.current()
    expect(next).toMatchObject(reports ? { state: 'active', goalReport: { result: 'Round 1 works.' } } : { state: 'active', goalUnpublished: 'ended' })
    expect(next.goalConfirmations).toHaveLength(1)
    // No turn measured the new file, and Confirm commits exactly this list.
    if (reports) expect(next.goalChangedFiles).toEqual([expect.stringMatching(/b\.ts$/)])
  }, 20_000)

  it('makes no new card when background work only read', async () => {
    const h = await session()
    await h.say('edit and report')
    const confirmed = await h.confirm()
    const calls = h.calls.length

    await h.say('delegate read only and report')
    await h.say('how far is it?')
    await vi.waitFor(() => expect(h.calls.length).toBeGreaterThan(calls), { timeout: 5_000 })
    await h.orchestrator.runExclusive(h.chatId, async () => undefined)

    expect(h.calls.at(-1)).toEqual({ error: expect.stringContaining('changed no files') })
    expect(await h.current()).toEqual(confirmed)
  }, 20_000)

  it('leaves a Session settled when the user settles it during the turn', async () => {
    const h = await session()
    await h.say('edit and report')
    await h.say('edit and settle')
    expect((await h.store.getChat(h.chatId))?.settledAt).toEqual(expect.any(Number))
    expect((await h.current()).state).toBe('settled')
  })
})

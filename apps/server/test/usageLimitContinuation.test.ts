import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BotConfig, RuntimeEvent, TurnInput } from '@manor/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeUsageLimit, codexUsageLimit } from '../src/drivers/usageLimit.js'
import { Orchestrator, type RoutineOrigin } from '../src/orchestrator.js'
import { resumeRoutine, runRoutineNow, tickRoutines } from '../src/routineScheduler.js'
import type { Store } from '../src/store.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { unterminatedTurns } from '../src/turnSweep.js'
import {
  CONTINUE_AFTER_LIMIT_INSTRUCTION,
  CONTINUE_MARGIN_MS,
  continueAtFor,
  MAX_LIMIT_CONTINUATIONS,
  nextAttempt,
  tickUsageContinuations,
  type UsageContinuation,
} from '../src/usageContinuation.js'
import { sage, scratchFor, scripted, seededChat, smith, until } from './helpers.js'

const HOUR = 60 * 60_000

/** Sage on a plan with a limit; the scripted driver stands in for the CLI. */
const claudeSage: BotConfig = { ...sage, driver: 'claude' }
const bots = [claudeSage, smith]

const limitStop = (resetsAt: number | undefined): RuntimeEvent => ({
  type: 'error',
  message: "You've hit your session limit · resets 3am (Europe/Amsterdam)",
  usageLimit: resetsAt === undefined ? {} : { resetsAt },
})
const answer = (text: string): RuntimeEvent[] => [{ type: 'message', messageId: `m-${text}`, text }, { type: 'result', text }]

/**
 * The turn stops on the limit `stops` times, then answers. `resetsAt` is the moment the
 * provider names, so each test owns the clock it waits for.
 */
function limitedDriver(stops: number, resetsAt: () => number | undefined, seen: TurnInput[]) {
  return scripted((_input, attempt) => (attempt <= stops ? [limitStop(resetsAt())] : answer('Finished after the reset.')), seen)
}

function orchestratorOver(store: Store, driver: ReturnType<typeof scripted>, resetAt?: number) {
  return new Orchestrator({
    bots: () => bots,
    store,
    mcpServers: () => [],
    skills: () => [],
    resolveDriver: () => driver,
    ensureScratchDir: scratchFor,
    emit: () => undefined,
    usageLimitResetAt: () => resetAt,
  })
}

/** Runs the continuation tick the way main.ts does for chat turns, as if `at` had come. */
const tickAt = (store: Store, orchestrator: Orchestrator, at: number) => tickUsageContinuations({
  now: at,
  claimDue: (now) => store.claimDueUsageContinuations(now),
  requeue: (continuation) => store.saveUsageContinuation(continuation),
  resume: (continuation) => orchestrator.continueAfterUsageLimit(continuation),
})

const routineOrigin = (routineId: string): RoutineOrigin => ({
  source: 'routine', routineId, routineName: 'Night brief', targetBotId: 'sage', previousRunAt: null,
})

describe('reading a usage-limit stop', () => {
  // 21 Dec 2026, 22:00 in Amsterdam.
  const now = Date.UTC(2026, 11, 21, 21, 0)

  it('reads Claude Code limit lines and the zone they name', () => {
    expect(claudeUsageLimit("You've hit your session limit · resets 3am (Europe/Amsterdam)", now))
      .toEqual({ resetsAt: Date.UTC(2026, 11, 22, 2, 0) })
    expect(claudeUsageLimit("You've hit your weekly limit · resets Dec 24, 9:30am (Europe/Amsterdam)", now))
      .toEqual({ resetsAt: Date.UTC(2026, 11, 24, 8, 30) })
    expect(claudeUsageLimit('Claude AI usage limit reached|1798160400', now)).toEqual({ resetsAt: 1798160400_000 })
    // A spend limit names no reset of its own: a limit, but no moment to wait for.
    expect(claudeUsageLimit("You've hit your individual spend limit · run /usage-credits to add more", now)).toEqual({})
    expect(claudeUsageLimit('The tool failed: limit exceeded', now)).toBeUndefined()
  })

  it('reads Codex limit errors by flag or text, in the Mac\'s own time', () => {
    const local = new Date(now)
    local.setHours(local.getHours() + 3, 24, 0, 0)
    const clock = local.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    expect(codexUsageLimit(`You've hit your usage limit. Upgrade to Pro or try again at ${clock}.`, undefined, now))
      .toEqual({ resetsAt: local.getTime() })
    expect(codexUsageLimit('Rate limited', 'usageLimitExceeded', now)).toEqual({})
    expect(codexUsageLimit('stream disconnected', 'other', now)).toBeUndefined()
  })
})

describe('a chat turn that hits the usage limit', () => {
  it('waits for the reset instead of failing, then continues by itself', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const seen: TurnInput[] = []
    const resetsAt = Date.now() + 2 * HOUR
    const orchestrator = orchestratorOver(store, limitedDriver(1, () => resetsAt, seen))

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')

    const stopped = await store.loadEvents(chatId)
    expect(stopped.some((event) => event.type === 'system_note' && event.kind === 'error')).toBe(false)
    const note = stopped.find((event) => event.type === 'system_note' && event.kind === 'info')
    expect(note).toMatchObject({ botId: 'sage' })
    expect(note?.type === 'system_note' ? note.text : '').toMatch(/^Sage reached the Claude usage limit\. This turn continues at .+, after the limit resets\./)
    // The note ends the turn on the record, so a restart's sweep adds no lost-connection line.
    expect(note).toMatchObject({ pausedUntil: resetsAt + CONTINUE_MARGIN_MS })
    expect(unterminatedTurns(stopped)).toEqual([])
    const [pause] = await store.listUsageContinuations()
    expect(pause).toMatchObject({ chatId, botId: 'sage', driver: 'claude', resetsAt, continueAt: resetsAt + CONTINUE_MARGIN_MS, attempt: 1 })
    expect(orchestrator.backgroundWork([chatId])[chatId]).toEqual([{ title: expect.stringMatching(/^Continues at /), kind: 'agent' }])

    // Before the moment nothing happens; the first tick after it continues the turn.
    expect(await tickAt(store, orchestrator, resetsAt)).toBe(0)
    expect(await tickAt(store, orchestrator, resetsAt + CONTINUE_MARGIN_MS)).toBe(1)
    await until(() => seen.length === 2, 'the continued turn')
    expect(seen[1]!.bot.id).toBe('sage')
    expect(JSON.stringify(seen[1])).toContain('plan usage limit was reached')
    await until(() => orchestrator.backgroundWork([chatId])[chatId] === undefined, 'the pause to clear')
    const events = await store.loadEvents(chatId)
    // The continuation is a model-only line, never a bubble the user did not type.
    expect(events.find((event) => event.type === 'user_message' && event.instruction === CONTINUE_AFTER_LIMIT_INSTRUCTION))
      .toMatchObject({ text: '' })
    expect(await store.listUsageContinuations()).toEqual([])
  })

  it('is cancelled by a new message and by Stop', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const seen: TurnInput[] = []
    // Odd turns stop on the limit, even turns answer.
    const orchestrator = orchestratorOver(store, scripted((_input, attempt) => (
      attempt % 2 === 1 ? [limitStop(Date.now() + HOUR)] : answer('Here.')
    ), seen))

    await orchestrator.submitUserMessage(chatId, '@Sage limit please')
    expect(await store.listUsageContinuations()).toHaveLength(1)
    await orchestrator.submitUserMessage(chatId, '@Sage never mind, answer this instead')
    expect(await store.listUsageContinuations()).toEqual([])
    expect(orchestrator.backgroundWork([chatId])).toEqual({})

    await orchestrator.submitUserMessage(chatId, '@Sage limit please')
    expect(await store.listUsageContinuations()).toHaveLength(1)
    expect(await orchestrator.stopBackgroundWork(chatId)).toBe(true)
    expect(await store.listUsageContinuations()).toEqual([])
    const events = await store.loadEvents(chatId)
    expect(events.at(-1)).toMatchObject({ type: 'system_note', text: 'Stopped. The turn will not continue after the usage limit resets.' })
    // Nothing is left for a later tick to continue.
    expect(await tickAt(store, orchestrator, Date.now() + 2 * HOUR)).toBe(0)

    // Stop that lands after the tick claimed the row still wins.
    await orchestrator.submitUserMessage(chatId, '@Sage hello')
    await orchestrator.submitUserMessage(chatId, '@Sage limit please')
    const [claimed] = await store.claimDueUsageContinuations(Date.now() + 2 * HOUR)
    await orchestrator.stopBackgroundWork(chatId)
    const started = seen.length
    expect(await orchestrator.continueAfterUsageLimit(claimed!)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen).toHaveLength(started)
  })

  it('fails as before when the reset moment is unknown', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const orchestrator = orchestratorOver(store, limitedDriver(1, () => undefined, []))

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')

    expect(await store.listUsageContinuations()).toEqual([])
    const events = await store.loadEvents(chatId)
    expect(events.some((event) => event.type === 'system_note' && event.kind === 'error')).toBe(true)
  })

  it('falls back to the usage reading when the provider names no moment', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const resetAt = Date.now() + 3 * HOUR
    const orchestrator = orchestratorOver(store, limitedDriver(1, () => undefined, []), resetAt)

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')

    expect(await store.listUsageContinuations()).toEqual([expect.objectContaining({ resetsAt: resetAt })])
  })

  it(`stops waiting after ${MAX_LIMIT_CONTINUATIONS} stops on the same reset: the loop guard`, async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const seen: TurnInput[] = []
    const orchestrator = orchestratorOver(store, limitedDriver(Infinity, () => Date.now() + HOUR, seen))

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')
    for (let round = 1; round < MAX_LIMIT_CONTINUATIONS; round += 1) {
      expect(await tickAt(store, orchestrator, Date.now() + 2 * HOUR)).toBe(1)
      await until(() => seen.length === round + 1, `continuation ${round}`)
      await until(() => orchestrator.backgroundWork([chatId])[chatId]?.length === 1, `pause ${round + 1}`)
    }
    expect(await tickAt(store, orchestrator, Date.now() + 2 * HOUR)).toBe(1)
    await until(() => seen.length === MAX_LIMIT_CONTINUATIONS + 1, 'the last continuation')
    await until(() => orchestrator.backgroundWork([chatId])[chatId] === undefined, 'the turn to fail')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await store.listUsageContinuations()).toEqual([])
    const events = await store.loadEvents(chatId)
    expect(events.filter((event) => event.type === 'system_note' && event.kind === 'error')).toHaveLength(1)
  })

  it('goes on through any number of windows, as long as each reset is a later one', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const seen: TurnInput[] = []
    const windows = MAX_LIMIT_CONTINUATIONS * 3
    const start = Date.now()
    const orchestrator = orchestratorOver(store, limitedDriver(windows, () => start + (seen.length + 1) * 5 * HOUR, seen))

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')
    for (let round = 1; round <= windows; round += 1) {
      const [pause] = await store.listUsageContinuations()
      expect(pause).toMatchObject({ attempt: 1 })
      expect(await tickAt(store, orchestrator, pause!.continueAt)).toBe(1)
      await until(() => seen.length === round + 1 && orchestrator.isIdle(chatId) === (round === windows), `window ${round}`)
    }
    const events = await store.loadEvents(chatId)
    expect(events.filter((event) => event.type === 'system_note' && event.kind === 'error')).toEqual([])
    expect(events.some((event) => event.type === 'bot_message' && event.text === 'Finished after the reset.')).toBe(true)
  })

  it('waits longer each time the provider refuses again on the same reset', () => {
    const [resetsAt, now] = [1_000_000, 1_500_000]
    const stop = (attempt: number) => ({ attempt, resetsAt })
    expect(nextAttempt(undefined, resetsAt)).toBe(1)
    expect(nextAttempt(stop(1), resetsAt + 60_000)).toBe(2)
    expect(nextAttempt(stop(3), resetsAt + 5 * HOUR)).toBe(1)
    expect([1, 2, 3].map((attempt) => (continueAtFor(resetsAt, now, attempt)! - now) / 60_000)).toEqual([2, 5, 15])
  })

  it('closes the loop guard on the clock time a provider names, which never says the day', () => {
    const reset = Date.parse('2026-12-21T12:20:00+01:00')
    const refusals = [
      (now: number) => claudeUsageLimit("You've hit your session limit · resets 12:20pm (Europe/Amsterdam)", now),
      (now: number) => codexUsageLimit(`Try again at ${new Date(reset).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`, 'usageLimitExceeded', now),
    ]
    for (const refuse of refusals) {
      let last: { attempt: number; resetsAt: number } | undefined
      let now = reset - HOUR
      const waits: number[] = []
      for (;;) {
        const resetsAt = refuse(now)!.resetsAt!
        last = { attempt: nextAttempt(last, resetsAt), resetsAt }
        if (last.attempt > MAX_LIMIT_CONTINUATIONS || waits.length > 9) break
        now = continueAtFor(resetsAt, now, last.attempt)! + 60_000
        waits.push((now - reset) / 60_000)
      }
      expect(waits).toEqual([3, 9, 25])
    }
  })

  it('counts a chat that waits for the reset as busy until Stop cancels it', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const orchestrator = orchestratorOver(store, limitedDriver(1, () => Date.now() + HOUR, []))
    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')
    expect(orchestrator.isIdle(chatId)).toBe(false)
    orchestrator.stopChat(chatId)
    expect(orchestrator.isIdle(chatId)).toBe(true)
    await vi.waitFor(async () => expect(await store.listUsageContinuations()).toEqual([]))
  })

  it('does not wait when nothing runs the continuation tick', async () => {
    const store = createMemoryStore({ bots })
    const { chatId } = await seededChat(store)
    const orchestrator = new Orchestrator({
      bots: () => bots, store, mcpServers: () => [], skills: () => [],
      resolveDriver: () => limitedDriver(1, () => Date.now() + HOUR, []),
      ensureScratchDir: scratchFor, emit: () => undefined,
    })

    await orchestrator.submitUserMessage(chatId, '@Sage draft the plan')

    expect(await store.listUsageContinuations()).toEqual([])
    expect((await store.loadEvents(chatId)).some((event) => event.type === 'system_note' && event.kind === 'error')).toBe(true)
  })
})

describe('a restart while a turn waits for the reset', () => {
  const directories: string[] = []
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  })

  it('keeps the wait and continues on the first tick after the reset', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'manor-limit-'))
    directories.push(directory)
    const filename = path.join(directory, 'manor.db')
    const resetsAt = Date.now() + 5 * HOUR

    const before = createSqliteStore({ filename, seed: true, bots })
    const { chatId } = await seededChat(before)
    await orchestratorOver(before, limitedDriver(1, () => resetsAt, [])).submitUserMessage(chatId, '@Sage draft the plan')
    expect(await before.listUsageContinuations()).toHaveLength(1)
    before.close()

    const after = createSqliteStore({ filename, seed: false, bots })
    try {
      const seen: TurnInput[] = []
      const orchestrator = orchestratorOver(after, scripted(() => answer('Finished after the reset.'), seen))
      await orchestrator.loadLimitPauses()
      expect(orchestrator.backgroundWork([chatId])[chatId]).toHaveLength(1)

      // The Mac slept through the reset: the first tick, hours late, still continues.
      expect(await tickAt(after, orchestrator, resetsAt + 6 * HOUR)).toBe(1)
      await until(() => seen.length === 1, 'the continued turn')
      await until(() => orchestrator.backgroundWork([chatId])[chatId] === undefined, 'the pause to clear')
      expect(await after.listUsageContinuations()).toEqual([])
    } finally {
      after.close()
    }
  })
})

describe('a routine run that hits the usage limit', () => {
  async function routineHarness(stops: number) {
    const store = createMemoryStore({ bots })
    const { projectId } = await seededChat(store)
    const seen: TurnInput[] = []
    let resetsAt = Date.now() + HOUR
    const orchestrator = orchestratorOver(store, limitedDriver(stops, () => resetsAt, seen))
    const routine = await store.saveRoutine({
      projectId, chatId: null, botId: 'sage', name: 'Night brief', prompt: 'Write the night brief.',
      cron: '0 3 * * *', timezone: 'Europe/Amsterdam', enabled: true, notify: false, model: null, effort: null,
    })
    const scheduler = {
      store,
      runTurn: (entry: { id: string; prompt: string }, chatId: string) =>
        orchestrator.submitUserMessage(chatId, entry.prompt, [], routineOrigin(entry.id)),
    }
    const nextReset = () => {
      resetsAt = Date.now() + HOUR
    }
    return { store, seen, orchestrator, routine, scheduler, nextReset }
  }

  it('does not count as a failure, then continues in its own run after the reset', async () => {
    const { store, seen, orchestrator, routine, scheduler } = await routineHarness(1)

    const paused = await runRoutineNow({ ...scheduler, routineId: routine.id })

    expect(paused).toMatchObject({ kind: 'paused' })
    const [held] = await store.listRoutines()
    expect(held).toMatchObject({ consecutiveFailures: 0, enabled: true, runningSince: null, lastRunAt: null })
    const [run] = await store.listRuns(routine.id)
    const [continuation] = await store.listUsageContinuations()
    expect(continuation).toMatchObject({ routineId: routine.id, chatId: run!.id })
    const errors = (await store.loadEvents(run!.id)).filter((event) => event.type === 'system_note' && event.kind === 'error')
    expect(errors).toEqual([])

    // A scheduled fire while the run waits is skipped, not run beside it.
    const due = await tickRoutines({ ...scheduler, now: Date.now() + 2 * 24 * HOUR })
    expect(due.kind).toBe('skipped')
    expect(await store.listRuns(routine.id)).toHaveLength(1)

    // The tick in main.ts hands a routine's continuation to the scheduler.
    const claimed = await store.claimDueUsageContinuations(continuation!.continueAt)
    const resumed = await resumeRoutine({ ...scheduler, continuation: claimed[0]! })
    expect(resumed.kind).toBe('started')
    orchestrator.noteLimitResume(claimed[0]!)
    const done = resumed.kind === 'started' ? await resumed.done : undefined
    expect(done).toMatchObject({ kind: 'ran', ok: true, disabled: false })
    expect(seen.at(-1)!.bot.id).toBe('sage')
    expect(await store.listRuns(routine.id)).toHaveLength(1)
    const [after] = await store.listRoutines()
    expect(after).toMatchObject({ consecutiveFailures: 0, enabled: true, runningSince: null })
  })

  it('is never turned off by limit stops, however many nights in a row', async () => {
    const { store, routine, scheduler, nextReset } = await routineHarness(Infinity)

    for (let night = 0; night < 4; night += 1) {
      nextReset()
      expect(await runRoutineNow({ ...scheduler, routineId: routine.id })).toMatchObject({ kind: 'paused' })
      // Each night's pause is dropped by the next night's run, as the user would by hand.
      for (const pause of await store.listUsageContinuations()) await store.cancelUsageContinuations(pause.chatId)
    }
    const [held] = await store.listRoutines()
    expect(held).toMatchObject({ consecutiveFailures: 0, enabled: true })
  })

  it('drops the continuation when the routine was switched off meanwhile', async () => {
    const { store, routine, scheduler } = await routineHarness(1)
    await runRoutineNow({ ...scheduler, routineId: routine.id })
    const [held] = await store.listRoutines()
    await store.saveRoutine({ ...held!, enabled: false })
    const [continuation] = await store.claimDueUsageContinuations(Date.now() + 2 * HOUR)
    expect(await resumeRoutine({ ...scheduler, continuation: continuation as UsageContinuation })).toEqual({ kind: 'dropped' })
  })
})

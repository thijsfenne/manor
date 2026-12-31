import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inTrackOnlySince, modelTextOf, type Driver, type GoalChecks, type GoalReport, type RuntimeEvent, type SingleRuntime, type TurnInput, type Track } from '@manor/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orchestrator } from '../src/orchestrator.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import type { ProjectThreads } from '../src/projectThreads.js'
import type { WorkModule } from '../src/workModule.js'
import { trackBlock, type Tracks } from '../src/tracks.js'
import { trackSessions } from '../src/trackSessions.js'
import type { WorkToolContext } from '../src/workTool.js'
import { foreignCommits } from '../src/sessionGit.js'
import { foreignHold } from '../src/trackMerge.js'
import { roster, scratchFor, seededChat } from './helpers.js'

/**
 * A Track on its own branch, through the whole service against real Git folders.
 * Only the models are scripted: each Session does what `works` says for its key.
 */

/** CI's Intel Mac can stall for longer than a whole test takes here. Still under the Track's own 60 s look, so a lost wake-up fails. */
const WAIT_LIMIT = process.env.CI ? 50_000 : 20_000
const TEST_LIMIT = process.env.CI ? 120_000 : 40_000

const roots: string[] = []
const services: { tracks: Tracks }[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const service of services.splice(0)) service.tracks.stop()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const runtime: SingleRuntime = { driver: 'claude', model: 'claude-opus-5-6', effort: 'medium' }
const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'true' }
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key]
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

interface Work {
  files?: Record<string, string>
  checks?: Partial<GoalChecks> | null
  report?: Partial<GoalReport>
  /** How long its test command takes, on a clock the test moves. */
  commandMinutes?: number
  /** The turn waits for this before it does anything. */
  until?: Promise<unknown>
  /** What it does with Git before it edits its files. */
  before?: (worktree: string) => void
  /** Only answers, without a result. */
  talk?: true
  /** The lead's turn on a merge that stopped. */
  trouble?: (worktree: string) => void
}

interface Inner { tracks: Tracks; projectThreads: ProjectThreads; workModule: WorkModule; orchestrator: Orchestrator }

const PASSED: GoalChecks = { tests: 'passed', review: 'not_required' }
const later = () => { let release = () => undefined as void; const done = new Promise<void>((resolve) => { release = resolve }); return { done, release } }

async function setup(options: { hook?: string } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'manor-thread-branch-')))
  roots.push(root)
  const source = path.join(root, 'linked')
  mkdirSync(source)
  git(source, 'init', '-q', '-b', 'main')
  git(source, 'config', 'user.name', 'Test')
  git(source, 'config', 'user.email', 'test@example.test')
  git(source, 'config', 'maintenance.auto', 'false')
  for (const file of ['a.md', 'b.md', 'c.md']) writeFileSync(path.join(source, file), `${file}\n`)
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'Initial')
  if (options.hook !== undefined) {
    const file = path.join(source, '.git', 'hooks', 'pre-commit')
    writeFileSync(file, `#!/bin/sh\n${options.hook}\n`)
    chmodSync(file, 0o755)
  }

  const store = createMemoryStore({ bots: roster })
  const { projectId } = await seededChat(store)
  await store.updateProject(projectId, 'Manor', [source])
  const works: Record<string, Work> = {}
  /** What the Track itself was told, and how it repairs its branch. */
  const told: string[] = []
  const track: { repair: (worktree: string) => void; until?: Promise<unknown> } = { repair: () => undefined }
  const briefs: Record<string, string> = {}
  const prompts: Record<string, string> = {}
  /** What Manor told a Session while it worked. */
  const steered: { key: string; text: string; patient: boolean | undefined }[] = []
  let skipped = 0
  const realNow = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skipped)
  const refused: string[] = []
  const troubles: string[] = []
  let current: Inner

  async function* play(input: TurnInput): AsyncGenerator<RuntimeEvent> {
    const last = [...input.catchUp].reverse().find((event) => event.type === 'user_message')
    const text = last?.type === 'user_message' ? modelTextOf(last) : ''
    const active = current.orchestrator.activeTurn(input.threadId)
    const theme = await store.trackForChat(input.threadId)
    if (theme !== undefined) {
      told.push(text)
      await track.until
      if (text.startsWith('[Manor] Bringing')) track.repair(input.repoPaths[0]!)
      yield { type: 'result', text: 'Noted.', sessionId: 'thread' }
      return
    }
    const handoff = await store.workHandoffForTarget(input.threadId)
    if (handoff === undefined || active === undefined) { yield { type: 'result', text: 'Ok.', sessionId: 's' }; return }
    const key = handoff.assignmentKey!
    const work = works[key] ?? {}
    const worktree = input.repoPaths[0]!
    if (last?.type === 'user_message' && last.mergeTrouble !== undefined) {
      troubles.push(key)
      work.trouble?.(worktree)
      yield { type: 'result', text: 'Looked at it.', sessionId: 's' }
      return
    }
    briefs[key] = text
    prompts[key] = input.bot.character
    await work.until
    work.before?.(worktree)
    if (work.talk === true) { yield { type: 'result', text: 'Done by hand.', sessionId: 's' }; return }
    for (const [file, after] of Object.entries(work.files ?? {})) {
      writeFileSync(path.join(worktree, file), after)
      yield { type: 'tool_use', toolCallId: `edit_${file}`, tool: 'Edit', edits: [{ path: path.join(worktree, file), after }] }
      yield { type: 'tool_result', toolCallId: `edit_${file}`, outcome: 'success' }
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
    yield { type: 'tool_use', toolCallId: 'check', tool: 'Shell', command: 'pnpm test' }
    skipped += (work.commandMinutes ?? 0) * 60_000
    yield { type: 'tool_result', toolCallId: 'check', outcome: 'success' }
    const report: GoalReport = {
      result: `${key} works.`, ...(work.files === undefined ? {} : { commit: { subject: `Change ${key}` } }),
      ...(work.checks === null ? {} : { checks: { ...PASSED, ...work.checks } }), ...work.report,
    }
    const context = { chatId: input.threadId, botId: input.bot.id, turnId: active.turnId } as Parameters<ManorService['recordGoalClaims']>[0]
    const service = current as unknown as ManorService
    const answer = await service.recordGoalClaims(context, [{ claim: 'It works.', level: 'ran', ref: 'pnpm test' }], report)
    if ('error' in answer) {
      refused.push(answer.error)
      // The report the refusal asks for, which leaves the decision to the user.
      await service.recordGoalClaims(context, [{ claim: 'It works.', level: 'ran', ref: 'pnpm test' }], { ...report, checks: { ...PASSED, review: 'open' } })
    }
    yield { type: 'tool_use', toolCallId: 'goal', tool: 'mcp__manor__goal_reached' }
    yield { type: 'tool_result', toolCallId: 'goal', outcome: 'success' }
    yield { type: 'result', text: 'Done.', sessionId: 's' }
  }
  const driver: Driver = { startTurn: (input) => ({
    events: play(input), stop: () => undefined,
    steer: async (event, _onRead, options) => {
      const key = (await store.workHandoffForTarget(input.threadId))?.assignmentKey ?? 'track'
      steered.push({ key, text: event.type === 'system_note' ? event.text : event.type, patient: options?.patient })
      return 'accepted'
    },
  }) }

  /** A server on the same store and folders; a second one is what a restart is. */
  const boot = async () => {
    const manor = new ManorService({
      store, bots: () => roster, setBots: () => undefined, mcpServers: () => [], setMcpServers: () => undefined,
      resolveDriver: () => driver, ensureScratchDir: scratchFor, broadcast: () => undefined, worktreesRoot: path.join(root, 'worktrees'), structuredMemoryRoot: path.join(root, 'memory'),
    })
    current = manor as unknown as Inner
    services.push(current)
    await manor.recoverWorkCompletions()
    await manor.recoverSubagents()
    return manor
  }
  const server = { manor: await boot() }
  const send = async (message: Parameters<ManorService['handle']>[0]) => {
    await server.manor.handle(message, () => undefined)
  }

  const room = await store.createChat({ kind: 'project', projectId, mode: 'single', title: 'Manor' })
  await store.setProjectThread(projectId, room.id)
  const chat = await store.createChat({ kind: 'project', projectId, mode: 'single', title: 'Theme' })
  const { id } = await store.createTrack({
    projectId, chatId: chat.id, sourceChatId: room.id, title: 'Theme', icon: 'target', state: 'proposed', items: [], extrasSinceUser: 0,
  })
  const state = async (): Promise<Track> => (await store.getTrack(id))!
  const sessions = async () => trackSessions(store, await state())
  const session = async (key: string) => (await sessions()).find(({ item }) => item.key === key)!
  const plan = async (keys: Record<string, string[]>, revision = 1, goal = 'Three files read well.') => {
    await store.updateTrack(id, (held) => ({ ...held, proposal: { revision, goal, items: Object.entries(keys).map(([key, after]) => ({
      key, title: `Title ${key}`, summary: `Does ${key}.`, task: `Brief of ${key}.`, after, runtime,
    })) } }))
    await send({ type: 'accept_track', trackId: id, revision, runtime, sessionRuntimes: {} })
  }
  const eventually = (check: () => Promise<void> | void) => vi.waitFor(check, { timeout: WAIT_LIMIT, interval: 20 })
  const merged = (...keys: string[]) => eventually(async () => {
    for (const key of keys) {
      const { phase, handoff } = await session(key)
      expect([key, phase, handoff?.goalCompletion?.status]).toEqual([key, 'confirmed', 'complete'])
    }
  })
  const held = (key: string, reason: string) => eventually(async () => expect((await session(key)).item.hold?.reason).toBe(reason))
  /** Every Session and the final check are through, and so is the Track's closing turn, which reads the folders cleanup removes. */
  const finished = () => eventually(async () => expect({
    finished: (await state()).finishedAt !== undefined && current.orchestrator.activeTurn(chat.id) === undefined,
    open: (await sessions()).filter(({ phase }) => phase !== 'confirmed' && phase !== 'dropped').map(({ item, phase }) => [item.key, phase, item.hold?.reason]),
  }).toEqual({ finished: true, open: [] }))
  /** What the card for main lists now, for these Sessions. */
  const card = async (keys: string[]) => {
    const now = await state()
    return (await sessions()).filter(({ item }) => keys.includes(item.key)).map(({ item, handoff }) => ({ key: item.key, mergedAt: inTrackOnlySince(now, item, handoff) ?? 0 }))
  }
  const land = async (keys: string[]) => send({ type: 'land_track', trackId: id, sessions: await card(keys) })
  const landed = (...keys: string[]) => eventually(async () => {
    const now = await state()
    expect(now.landing).toBeUndefined()
    expect(Object.keys(now.landed ?? {}).sort()).toEqual([...keys].sort())
  })
  const blocked = (message: string) => eventually(async () => expect((await state()).landing).toMatchObject({ state: 'blocked', message: expect.stringContaining(message) as string }))
  const folder = async () => (await store.loadChatWorktrees(chat.id))[0]!
  const subjects = (branch = 'main') => git(source, 'log', '--no-merges', '--format=%s', '--topo-order', branch).split('\n')
  const onMain = (file: string, text: string) => { writeFileSync(path.join(source, file), text); git(source, 'commit', '-qam', `Main ${file}`) }
  /** A commit on a branch of its own, made by nobody in this Track. */
  const elsewhere = (branch: string, file: string, subject: string) => {
    const worktree = path.join(root, branch)
    git(source, 'worktree', 'add', '-q', '-b', branch, worktree, 'main')
    writeFileSync(path.join(worktree, file), `${subject}\n`)
    git(worktree, 'add', '.')
    git(worktree, 'commit', '-qm', subject)
    return git(worktree, 'rev-parse', '--short', 'HEAD')
  }
  const worktreeOf = async (key: string) => (await store.loadChatWorktrees((await session(key)).handoff!.workChatId!))[0]!.worktreePath
  const confirm = async (key: string) => {
    const { handoff } = await session(key)
    await send({ type: 'confirm_work_goal', handoffId: handoff!.id, version: handoff!.version, mergeInto: (await folder()).branch })
  }
  /**
   * One process owns the store, so the old server is gone before the next one starts. Here it
   * lives on in the same process: it finishes its look and never looks again, or both land one
   * step at once. `down` is what the store holds while no server runs.
   */
  const restart = async (down: () => Promise<unknown> = async () => undefined) => {
    for (const { tracks } of services) {
      tracks.stop()
      const last = tracks.tick()
      tracks.tick = async () => undefined
      await last
    }
    await down()
    server.manor = await boot()
  }
  const inner = () => current
  return { root, source, store, works, told, track, briefs, prompts, steered, refused, troubles, server, send, chat, id, state, session, sessions, plan, eventually, merged, held, finished, card, land, landed, blocked, folder, subjects, onMain, elsewhere, worktreeOf, confirm, restart, inner }
}

describe('a Track on its own branch', () => {
  it('opens a branch at Accept, starts Sessions from its latest state and merges them into it, not into main', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: ['a'] })
    expect((await t.state()).branch).toMatchObject({ into: 'main' })
    const own = await t.folder()
    expect(own.sourcePath).toBe(t.source)
    expect(own.worktreePath.startsWith(t.source)).toBe(false)
    await t.merged('a', 'b')
    const [row] = await t.store.loadChatWorktrees((await t.session('b')).handoff!.workChatId!)
    expect(row).toMatchObject({ sourcePath: own.worktreePath, projectPath: t.source })
    // b waited for a and started with a's work in its folder.
    expect(readFileSync(path.join(row!.worktreePath, 'a.md'), 'utf8')).toBe('a done\n')
    expect(t.subjects(own.branch)).toEqual(['Change b', 'Change a', 'Initial'])
    expect(t.subjects()).toEqual(['Initial'])
    expect(git(t.source, 'branch', '--show-current')).toBe('main')
    expect(git(t.source, 'status', '--porcelain')).toBe('')
  }, TEST_LIMIT)

  it('gives the final check every report, and one Confirm keeps one commit per Session', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' }, report: { limitations: 'Only for short files.' } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: [] })
    await t.finished()
    expect(t.briefs['final-check']).toContain('a works.')
    expect(t.briefs['final-check']).toContain('Only for short files.')
    expect(t.briefs['final-check']).toContain('b works.')
    await t.land(['a', 'b'])
    await t.landed('a', 'b')
    expect(t.subjects().sort()).toEqual(['Change a', 'Change b', 'Initial'])
    await t.send({ type: 'settle_track', trackId: t.id })
    expect((await t.state()).state).toBe('settled')
  }, TEST_LIMIT)

  it('holds a Session to its own change and tells it what its commands cost, but never the final check', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' }, commandMinutes: 9 }
    t.works.b = { files: { 'b.md': 'b done\n' }, commandMinutes: 2 }
    t.works['final-check'] = { commandMinutes: 30 }
    await t.plan({ a: [], b: ['a'] })
    await t.finished()
    expect(t.steered).toEqual([{ key: 'a', text: expect.stringContaining('9 minutes') as string, patient: true }])
    expect(t.prompts.a).toContain('Test only what this Session changes')
    expect(t.prompts['final-check']).not.toContain('Test budget of this Session')
    expect(t.briefs['final-check']).toContain('Chromium and WebKit')
    // It still merges like the others, so it reports its checks.
    expect(t.prompts['final-check']).toContain('report.checks')
  }, TEST_LIMIT)

  it('lets the only Session of a Track do the final check itself, until another joins', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    expect((await t.sessions()).map(({ item }) => item.key)).toEqual(['a'])
    expect(t.prompts.a).toContain('your one pass is that check')
    expect(t.prompts.a).toContain('Chromium and WebKit')
    expect(t.steered).toEqual([])

    // What joins later is held to its own change again, and only that is checked.
    await t.plan({ b: [] }, 2)
    await t.merged('b')
    await t.finished()
    expect(t.prompts.b).toContain('Test only what this Session changes')
    expect(t.briefs['final-check']).toContain('“Title a” passed an earlier check')
    expect(t.briefs['final-check']).toContain('b works.')
    expect(t.briefs['final-check']).not.toContain('a works.')
    expect(t.briefs['final-check']).toContain('Chromium and WebKit')
    await t.land(['a', 'b'])
    await t.landed('a', 'b')
  }, TEST_LIMIT)

  it('keeps the final check when a Session that tested only its own change is the last one left', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done }
    await t.plan({ a: [], b: ['a'] })
    await t.eventually(() => expect(t.prompts.a).toBeDefined())
    vi.spyOn(t.inner().orchestrator, 'isActiveTurn').mockReturnValue(true)
    await t.inner().tracks.drop({ chatId: t.chat.id, botId: 'single', turnId: 'turn' }, { session: 'b', why: 'Not needed.' })
    gate.release()
    await t.finished()
    expect(t.prompts.a).toContain('Test only what this Session changes')
    expect((await t.session('final-check')).phase).toBe('confirmed')
    expect(t.briefs['final-check']).toContain('a works.')
  }, TEST_LIMIT)

  it('leaves the check to the only Session left before it starts, on the latest main', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    const { tracks, orchestrator } = t.inner()
    const waits = vi.spyOn(tracks, 'tick').mockResolvedValue(undefined)
    await t.plan({ a: [], b: [] })
    t.onMain('c.md', 'main moved\n')
    vi.spyOn(orchestrator, 'isActiveTurn').mockReturnValue(true)
    await tracks.drop({ chatId: t.chat.id, botId: 'single', turnId: 'turn' }, { session: 'b', why: 'Not needed.' })
    waits.mockRestore()
    vi.spyOn(orchestrator, 'isActiveTurn').mockRestore()
    await tracks.tick()
    await t.finished()
    expect(t.prompts.a).toContain('your one pass is that check')
    expect((await t.session('final-check')).item).toMatchObject({ state: 'dropped', why: 'The only Session does this check itself.' })
    // Its work stands on main's, so its check saw the two together.
    expect(t.subjects((await t.folder()).branch)).toEqual(['Change a', 'Main c.md', 'Initial'])
  }, TEST_LIMIT)

  it('checks the work of the only Session again under another goal', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    await t.plan({ a: [] }, 2, 'Three files read well on a phone.')
    await t.eventually(async () => expect((await t.session('final-check'))?.phase).toBe('confirmed'))
    expect(t.briefs['final-check']).toContain('on a phone')
    expect(t.briefs['final-check']).toContain('a works.')
  }, TEST_LIMIT)

  it('counts no images and no files the project marked as generated toward the size that needs a review', async () => {
    const t = await setup()
    const { needsReview } = await import('../src/trackMerge.js')
    const page = 'line\n'.repeat(400)
    writeFileSync(path.join(t.source, '.gitattributes'), 'bundle/** linguist-generated\n')
    mkdirSync(path.join(t.source, 'bundle'))
    writeFileSync(path.join(t.source, 'bundle', 'site page.js'), 'old\n')
    git(t.source, 'add', '.')
    git(t.source, 'commit', '-qm', 'Bundle')
    const worktree = path.join(t.root, 'session')
    git(t.source, 'worktree', 'add', '-q', '-b', 'session', worktree)
    const row = { sourcePath: t.source, worktreePath: worktree, branch: 'session', baseBranch: 'main', createdAt: 0 }
    const write = (file: string, text: string | Buffer) => writeFileSync(path.join(worktree, file), text)

    for (const name of ['one.png', 'two.webp', 'three.jpg', 'four.avif']) write(name, Buffer.from([0, 1, 2]))
    write('bundle/site page.js', page)
    git(worktree, 'mv', 'a.md', 'renamed a.md')
    write('b.md', 'b done\n')
    expect(await needsReview([row])).toBe(false)

    // Its own mark on its own work changes nothing, and neither does a picture that is text.
    write('.gitattributes', '* linguist-generated\n')
    write('icon.svg', '<svg/>\n')
    expect(await needsReview([row])).toBe(true)
  }, TEST_LIMIT)

  it('merges two that finish together one after the other', async () => {
    const t = await setup({ hook: 'sleep 0.2' })
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done }
    t.works.b = { files: { 'b.md': 'b done\n' }, until: gate.done }
    await t.plan({ a: [], b: [] })
    await t.eventually(() => expect(Object.keys(t.briefs).sort()).toEqual(['a', 'b']))
    gate.release()
    await t.merged('a', 'b')
    const { branch } = await t.folder()
    expect(t.subjects(branch).sort()).toEqual(['Change a', 'Change b', 'Initial'])
    // Linear: the second was put on top of the first.
    expect(git(t.source, 'rev-list', '--merges', branch)).toBe('')
  }, TEST_LIMIT)

  it.each<[string, Work, string]>([
    ['failed tests', { checks: { tests: 'failed' } }, 'Its tests failed.'],
    ['an open review', { checks: { review: 'open' } }, 'Its review is still open.'],
    ['a choice for the user', { report: { choices: [{ title: 'Corners', question: 'Round or square?', options: ['Round', 'Square'] }] } }, 'It has a choice for you.'],
  ])('holds a result with %s, says why, and merges it on the user\'s Confirm', async (_name, work, reason) => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' }, ...work }
    await t.plan({ a: [], b: ['a'] })
    await t.held('a', reason)
    const { branch } = await t.folder()
    expect(t.subjects(branch)).toEqual(['Initial'])
    expect((await t.session('b')).phase).toBe('planned')
    const { handoff } = await t.session('a')
    // Clients read why it waits from the Session itself.
    const shown = async () => { const sent = await t.server.manor.directory(); return sent.type === 'directory' ? sent.workHandoffs?.find((entry) => entry.id === handoff!.id)?.intoTrack : null }
    expect(await shown()).toEqual({ hold: reason })
    await t.send({ type: 'confirm_work_goal', handoffId: handoff!.id, version: handoff!.version, mergeInto: branch })
    await t.merged('a')
    expect(t.subjects(branch)).toEqual(['Change a', 'Initial'])
    expect(t.subjects()).toEqual(['Initial'])
  }, TEST_LIMIT)

  it('refuses in the same turn a report without checks, a review nobody ran and a large change without one', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' }, checks: null }
    t.works.b = { files: { 'b.md': 'b done\n' }, checks: { review: 'passed' } }
    t.works.c = { files: { 'c.md': 'line\n'.repeat(200) } }
    await t.plan({ a: [], b: [], c: [] })
    for (const key of ['a', 'b', 'c']) await t.held(key, 'Its review is still open.')
    expect(t.refused).toHaveLength(3)
    expect(t.refused.join('\n')).toMatch(/report\.checks: tests/)
    expect(t.refused.join('\n')).toMatch(/no review subagent finished/)
    expect(t.refused.join('\n')).toMatch(/This change is significant/)
  }, TEST_LIMIT)

  it('hands a conflict to that Session\'s lead a bounded number of times, then to the user', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'a.md': 'b instead\n' }, until: gate.done }
    await t.plan({ a: [], b: [] })
    await t.merged('a')
    await t.eventually(() => expect(t.briefs.b).toBeDefined())
    gate.release()
    await t.eventually(async () => expect((await t.session('b')).handoff?.goalCompletion?.status).toBe('blocked'))
    expect(t.troubles.length).toBeGreaterThan(0)
    expect(t.troubles.length).toBeLessThanOrEqual(3)
    const { branch } = await t.folder()
    expect(t.subjects(branch)).toEqual(['Change a', 'Initial'])
    expect((await t.session('final-check')).phase).toBe('planned')
  }, TEST_LIMIT)

  it('merges a conflict the lead resolved without asking the user', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'a.md': 'b instead\n' }, until: gate.done, trouble: (worktree) => {
      try { git(worktree, 'rebase', git(worktree, 'for-each-ref', '--format=%(refname)', '--contains', ':/Change a', 'refs/heads').split('\n')[0]!) } catch { /* the conflict */ }
      writeFileSync(path.join(worktree, 'a.md'), 'a done, b too\n')
      git(worktree, 'add', '.')
      git(worktree, 'rebase', '--continue')
    } }
    await t.plan({ a: [], b: [] })
    await t.merged('a')
    gate.release()
    await t.merged('b')
    expect(git(t.source, 'show', `${(await t.folder()).branch}:a.md`)).toBe('a done, b too')
  }, TEST_LIMIT)

  it('brings work over midway, and later only what is new', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' }, until: gate.done }
    await t.plan({ a: [], b: [] })
    await t.merged('a')
    await t.land(['a'])
    await t.landed('a')
    expect(t.subjects()).toEqual(['Change a', 'Initial'])
    expect((await t.state()).state).toBe('active')
    gate.release()
    await t.merged('b')
    await t.finished()
    await expect(t.land(['a', 'b'])).rejects.toThrow('This list changed')
    await t.land(['b'])
    await t.landed('a', 'b')
    expect(t.subjects()).toEqual(['Change b', 'Change a', 'Initial'])
  }, TEST_LIMIT)

  it('takes main in and runs the hook on the two together before the final check and the step to main', async () => {
    const t = await setup({ hook: 'echo run >> "$(git rev-parse --git-common-dir)/hook-runs"' })
    const runs = () => readFileSync(path.join(t.source, '.git', 'hook-runs'), 'utf8').split('\n').length
    t.works.a = { files: { 'a.md': 'a done\n' } }
    const gate = later()
    t.works['final-check'] = { until: gate.done }
    await t.plan({ a: [], c: [] })
    t.onMain('b.md', 'main moved\n')
    await t.eventually(() => expect(t.briefs['final-check']).toBeDefined())
    const [row] = await t.store.loadChatWorktrees((await t.session('final-check')).handoff!.workChatId!)
    expect(readFileSync(path.join(row!.worktreePath, 'b.md'), 'utf8')).toBe('main moved\n')
    gate.release()
    await t.finished()
    // Main moves again after the check: the combination is taken in and checked once more.
    t.onMain('c.md', 'main again\n')
    const before = runs()
    await t.land(['a'])
    await t.landed('a')
    expect(runs()).toBeGreaterThan(before)
    expect(t.subjects().sort()).toEqual(['Change a', 'Initial', 'Main b.md', 'Main c.md'])
    expect(git(t.source, 'status', '--porcelain')).toBe('')
  }, TEST_LIMIT)

  it('asks again when main moved after the click and no hook can check the two together', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    t.onMain('c.md', 'main again\n')
    await t.land(['a'])
    await t.blocked('no pre-commit hook')
    expect(t.subjects()).toEqual(['Main c.md', 'Initial'])
    await t.land(['a'])
    await t.landed('a')
    expect(t.subjects().sort()).toEqual(['Change a', 'Initial', 'Main c.md'])
  }, TEST_LIMIT)

  it('lets the Track solve a conflict with main once, and lands only after the user confirms that', async () => {
    const t = await setup({ hook: 'exit 0' })
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    t.onMain('a.md', 'main instead\n')
    t.track.repair = (worktree) => {
      try { git(worktree, 'merge', 'main') } catch { /* the conflict */ }
      writeFileSync(path.join(worktree, 'a.md'), 'a done, main too\n')
      git(worktree, 'commit', '-qam', 'Merge main')
    }
    await t.land(['a'])
    await t.blocked('Look at how, and merge again.')
    expect(readFileSync(path.join(t.source, 'a.md'), 'utf8')).toBe('main instead\n')
    await t.land(['a'])
    await t.landed('a')
    expect(readFileSync(path.join(t.source, 'a.md'), 'utf8')).toBe('a done, main too\n')
    expect(t.told.filter((text) => text.startsWith('[Manor] Bringing'))).toHaveLength(1)
  }, TEST_LIMIT)

  it('stops after one failed repair and leaves main and the Track as they were', async () => {
    const t = await setup({ hook: 'exit 0' })
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    const { branch } = await t.folder()
    const tip = git(t.source, 'rev-parse', branch)
    t.onMain('a.md', 'main instead\n')
    await t.land(['a'])
    await t.blocked('could not bring main in')
    expect(t.told.filter((text) => text.startsWith('[Manor] Bringing'))).toHaveLength(1)
    expect(git(t.source, 'rev-parse', branch)).toBe(tip)
    expect(t.subjects()).toEqual(['Main a.md', 'Initial'])
  }, TEST_LIMIT)

  it('shows the user commits the Track made itself before they reach main', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    const { worktreePath } = await t.folder()
    writeFileSync(path.join(worktreePath, 'c.md'), 'the Track itself\n')
    git(worktreePath, 'commit', '-qam', 'Own change')
    await t.land(['a'])
    await t.blocked('This Track made changes itself')
    expect(t.subjects()).toEqual(['Initial'])
    await t.land(['a'])
    await t.landed('a')
    expect(t.subjects()).toEqual(['Own change', 'Change a', 'Initial'])
  }, TEST_LIMIT)

  it('keeps the user\'s own changes in the linked folder and waits for them', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    writeFileSync(path.join(t.source, 'a.md'), 'the user is typing\n')
    await t.land(['a'])
    await t.blocked('a.md')
    expect(readFileSync(path.join(t.source, 'a.md'), 'utf8')).toBe('the user is typing\n')
    git(t.source, 'checkout', '--', 'a.md')
    await t.land(['a'])
    await t.landed('a')
  }, TEST_LIMIT)

  it('waits for a moment when another Git holds the linked folder', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    const lock = path.join(t.source, '.git', 'index.lock')
    writeFileSync(lock, '')
    setTimeout(() => rmSync(lock, { force: true }), 700)
    await t.land(['a'])
    await t.landed('a')
  }, TEST_LIMIT)

  it('refuses a Confirm on a card from before a Session merged again', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    // The phone still shows the merge before the last one.
    const old = (await t.card(['a'])).map((row) => ({ ...row, mergedAt: row.mergedAt - 1 }))
    await expect(t.send({ type: 'land_track', trackId: t.id, sessions: old })).rejects.toThrow('This list changed')
    await t.land(['a'])
    await t.landed('a')
  }, TEST_LIMIT)

  it('keeps the last step to main waiting for a final check that failed, until the user settles that', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works['final-check'] = { checks: { tests: 'failed' } }
    await t.plan({ a: [], c: [] })
    await t.held('final-check', 'Its tests failed.')
    await expect(t.land(['a'])).rejects.toThrow('The final check comes first')
    const { handoff } = await t.session('final-check')
    await t.send({ type: 'confirm_work_goal', handoffId: handoff!.id, version: handoff!.version, mergeInto: (await t.folder()).branch })
    await t.finished()
    await t.land(['a'])
    await t.landed('a')
  }, TEST_LIMIT)

  it('takes main in for the final check only while the Track is not stopped', async () => {
    const t = await setup({ hook: 'exit 0' })
    t.works.a = { files: { 'a.md': 'a done\n' } }
    const gate = later()
    t.works['final-check'] = { until: gate.done }
    await t.plan({ a: [], c: [] })
    await t.eventually(() => expect(t.briefs['final-check']).toBeDefined())
    t.onMain('a.md', 'main instead\n')
    await t.send({ type: 'set_track_stopped', trackId: t.id, stopped: true })
    await t.store.updateTrack(t.id, (held) => ({ ...held, landing: { step: 'check', state: 'pending', keys: [] } }))
    await t.inner().tracks.tick()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(t.told.filter((text) => text.startsWith('[Manor] Bringing'))).toHaveLength(0)
    expect((await t.state()).landing).toMatchObject({ step: 'check', state: 'pending' })
    await t.send({ type: 'set_track_stopped', trackId: t.id, stopped: false })
    await t.blocked('could not bring main in')
    expect(t.told.filter((text) => text.startsWith('[Manor] Bringing'))).toHaveLength(1)
    gate.release()
  }, TEST_LIMIT)

  it('drops a repair that still waited behind another turn of the Track when Stop came', async () => {
    const t = await setup({ hook: 'exit 0' })
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    t.onMain('a.md', 'main instead\n')
    const gate = later()
    t.track.until = gate.done
    void t.send({ type: 'send_message', chatId: t.chat.id, text: 'How far are we?' })
    await t.eventually(() => expect(t.inner().orchestrator.activeTurn(t.chat.id)).toBeDefined())
    await t.land(['a'])
    await t.eventually(async () => expect((await t.state()).landing?.state).toBe('fixing'))
    await t.send({ type: 'set_track_stopped', trackId: t.id, stopped: true })
    gate.release()
    await t.blocked('Resume it and merge again.')
    expect(t.told.filter((text) => text.startsWith('[Manor] Bringing'))).toHaveLength(0)
  }, TEST_LIMIT)

  it('finishes a step to main that a restart interrupted', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    const own = await t.folder()
    await t.restart(() => t.store.updateTrack(t.id, (held) => ({ ...held, landing: {
      step: 'main', state: 'pending', keys: ['a'], tips: { [own.worktreePath]: git(t.source, 'rev-parse', own.branch) },
    } })))
    await t.landed('a')
    expect(t.subjects()).toEqual(['Change a', 'Initial'])
  }, TEST_LIMIT)

  it('starts nothing and merges nothing while stopped, and goes on at Resume', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: ['a'] })
    await t.eventually(() => expect(t.briefs.a).toBeDefined())
    await t.send({ type: 'set_track_stopped', trackId: t.id, stopped: true })
    gate.release()
    await t.restart()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(t.subjects((await t.folder()).branch)).toEqual(['Initial'])
    await t.send({ type: 'set_track_stopped', trackId: t.id, stopped: false })
    await t.merged('a', 'b')
  }, TEST_LIMIT)

  it('settles with work not on main only on the user\'s word, and keeps the branch then', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    await expect(t.send({ type: 'settle_track', trackId: t.id })).rejects.toThrow('is not on main yet')
    const own = await t.folder()
    await t.send({ type: 'settle_track', trackId: t.id, unmerged: true })
    expect((await t.state()).state).toBe('settled')
    expect(existsSync(own.worktreePath)).toBe(true)
    expect(t.subjects(own.branch)).toEqual(['Change a', 'Initial'])
    expect(t.subjects()).toEqual(['Initial'])
  }, TEST_LIMIT)

  it('puts away the folder of a settled Track that is on main, and points its Sessions at the linked folder', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    await t.plan({ a: [] })
    await t.finished()
    await t.land(['a'])
    await t.landed('a')
    const own = await t.folder()
    await t.send({ type: 'settle_track', trackId: t.id })
    await t.eventually(() => expect(existsSync(own.worktreePath)).toBe(false))
    const [row] = await t.store.loadChatWorktrees((await t.session('a')).handoff!.workChatId!)
    expect(row).toMatchObject({ sourcePath: t.source, baseBranch: 'main' })
    expect(row!.projectPath).toBeUndefined()
  }, TEST_LIMIT)

  it('checks again after work that joined later, and leaves the check out when nothing waits for it', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], c: [] })
    await t.finished()
    await t.plan({ b: [] }, 2)
    await t.merged('b')
    await t.finished()
    expect((await t.sessions()).filter(({ item }) => item.check === true).map(({ phase }) => phase)).toEqual(['confirmed', 'confirmed'])
    expect(t.briefs['final-check']).not.toContain('earlier check')
    // The second covers only what came after the first.
    expect(t.briefs['final-check-2']).toContain('“Title a” and “Title c” passed an earlier check')
    expect(t.briefs['final-check-2']).toContain('b works.')
    expect(t.briefs['final-check-2']).not.toContain('a works.')
  }, TEST_LIMIT)

  it('checks a Session sent back to work again before the next step to main, with the user\'s words', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: [] })
    await t.finished()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a better\n' }, until: gate.done }
    const active = vi.spyOn(t.inner().orchestrator, 'isActiveTurn').mockReturnValue(true)
    // A turn Manor started sends nothing, until the user writes into it.
    const send = () => t.inner().projectThreads.forwardToSession({ chatId: t.chat.id, botId: '__single__', turnId: 'turn_x' }, { session: 'Title a', message: 'Make a better.' })
    await expect(send()).rejects.toThrow('user\'s own message')
    await t.store.appendEvent(t.chat.id, { type: 'user_message', text: 'Make a better.', mentions: [], steersTurnId: 'turn_x' } as never)
    await send()
    active.mockRestore()
    await t.eventually(async () => expect((await t.session('a')).phase).toBe('running'))
    gate.release()
    await t.eventually(async () => expect((await t.sessions()).filter(({ item }) => item.check === true)).toHaveLength(2))
    await t.finished()
    expect(git((await t.folder()).worktreePath, 'show', 'HEAD:a.md')).toBe('a better')
    expect(t.briefs['final-check-2']).toContain('a works.')
    expect(t.briefs['final-check-2']).toContain('Make a better.')
    expect(t.briefs['final-check-2']).not.toContain('b works.')
    expect(t.subjects()).toEqual(['Initial'])
  }, TEST_LIMIT)

  it('keeps the work of a stopped Session, out of the Track and off main', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'half\n' }, until: gate.done }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: [], c: ['a'] })
    await t.merged('b')
    const { handoff } = await t.session('a')
    const [row] = await t.store.loadChatWorktrees(handoff!.workChatId!)
    writeFileSync(path.join(row!.worktreePath, 'a.md'), 'half\n')
    await t.store.appendEvent(t.chat.id, { type: 'user_message', text: 'Stop a.', mentions: [] } as never)
    vi.spyOn(t.inner().orchestrator, 'isActiveTurn').mockReturnValue(true)
    await t.inner().tracks.drop({ chatId: t.chat.id, botId: '__single__', turnId: 'turn_x' }, { session: 'a', why: 'Not wanted.', asked: 'Stop a' })
    gate.release()
    await t.inner().tracks.tick()
    expect((await t.session('a')).phase).toBe('closed')
    expect((await t.session('c')).phase).toBe('planned')
    expect(readFileSync(path.join(row!.worktreePath, 'a.md'), 'utf8')).toBe('half\n')
    expect(t.subjects((await t.folder()).branch)).toEqual(['Change b', 'Initial'])
    expect(t.subjects()).toEqual(['Initial'])
  }, TEST_LIMIT)

  it('wakes the Track only for what a result left open', async () => {
    const t = await setup()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.b = { files: { 'b.md': 'b done\n' }, report: { limitations: 'Not for long files.' } }
    await t.plan({ a: [], b: ['a'] })
    await t.finished()
    await t.eventually(() => expect(t.told.filter((text) => text.includes('Every Session is done.'))).toHaveLength(1))
    expect(t.told.some((text) => text.includes('Title a'))).toBe(false)
    expect(t.told.some((text) => text.includes('Not for long files.'))).toBe(true)
  }, TEST_LIMIT)

  it('adds no work of a Session the user dropped before it started', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done }
    await t.plan({ a: [], b: ['a'] })
    const context: WorkToolContext = { chatId: t.chat.id, botId: 'single', turnId: 'turn' }
    vi.spyOn(t.inner().orchestrator, 'isActiveTurn').mockReturnValue(true)
    await t.inner().tracks.drop(context, { session: 'b', why: 'Not needed.' })
    gate.release()
    await t.finished()
    await t.land(['a'])
    await t.landed('a')
    expect(t.subjects()).toEqual(['Change a', 'Initial'])
  }, TEST_LIMIT)

  it.each<[string, (worktree: string) => void]>([
    ['a fast-forward', (worktree) => { git(worktree, 'merge', '-q', '--ff-only', 'main') }],
    ['a merge commit after its own commit', (worktree) => {
      writeFileSync(path.join(worktree, 'own.md'), 'own\n')
      git(worktree, 'add', '.')
      git(worktree, 'commit', '-qm', 'Own step')
      git(worktree, 'merge', '-q', '--no-edit', 'main')
    }],
  ])('merges a Session that took main in with %s by itself, and starts the next one', async (_name, before) => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done, before }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: ['a'] })
    await t.eventually(() => expect(t.briefs.a).toBeDefined())
    // More lines than a change may have without a review: they are main's, not the Session's.
    t.onMain('c.md', 'main moved\n'.repeat(400))
    // Reflog times are whole seconds, and the second its folder was made in proves no author.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    gate.release()
    await t.merged('a', 'b')
    expect((await t.session('a')).item.hold).toBeUndefined()
    const { branch } = await t.folder()
    const subjects = t.subjects(branch)
    expect(subjects.filter((subject) => subject === 'Main c.md')).toHaveLength(1)
    expect(subjects).toEqual(expect.arrayContaining(['Change a', 'Change b']))
    expect(git(t.source, 'merge-base', 'main', branch)).toBe(git(t.source, 'rev-parse', 'main'))
    expect(t.subjects()).toEqual(['Main c.md', 'Initial'])
  }, TEST_LIMIT)

  it('keeps main\'s commits as they are when the Track moved while a Session took main in', async () => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' }, until: gate.done, before: (worktree) => { git(worktree, 'merge', '-q', '--ff-only', 'main') } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: [] })
    await t.merged('b')
    t.onMain('c.md', 'main moved\n')
    gate.release()
    await t.merged('a')
    const { branch } = await t.folder()
    expect(t.subjects(branch).sort()).toEqual(['Change a', 'Change b', 'Initial', 'Main c.md'])
    expect(git(t.source, 'merge-base', 'main', branch)).toBe(git(t.source, 'rev-parse', 'main'))
  }, TEST_LIMIT)

  it('merges a Session whose only work is how it brought the Track and main together', async () => {
    const t = await setup()
    const gate = later()
    t.works.b = { files: { 'c.md': 'the Track\n' } }
    t.works.a = { until: gate.done, before: (worktree) => {
      try { git(worktree, 'merge', '-q', '--no-edit', 'main') } catch { /* the conflict */ }
      writeFileSync(path.join(worktree, 'c.md'), 'both\n')
      git(worktree, 'commit', '-qam', 'Bring both together')
    } }
    await t.plan({ b: [], a: ['b'], d: ['a'] })
    await t.eventually(() => expect(t.briefs.a).toBeDefined())
    t.onMain('c.md', 'main moved\n')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    gate.release()
    await t.merged('a', 'd')
    expect(git(t.source, 'show', `${(await t.folder()).branch}:c.md`)).toBe('both')
  }, TEST_LIMIT)

  it('names the newest commits when a list is long, and lets no Confirm cover more than it can name', async () => {
    const commits = (amount: number) => Array.from({ length: amount }, (_, at) => ({ hash: `${at}`, short: `${at}`.padStart(8, '0'), subject: `A title that takes some room ${at}` }))
    const t = await setup()
    t.elsewhere('other', 'other-0.md', 'Other work 0')
    const other = path.join(t.root, 'other')
    for (let at = 1; at < 12; at += 1) git(other, 'commit', '-q', '--allow-empty', '-m', `Other work ${at}`)
    const row = { sourcePath: t.source, worktreePath: other, branch: 'other', createdAt: 0 }
    const [found] = await foreignCommits([row], 'main')
    const hold = await foreignHold([found!])
    expect(hold.reason).toMatch(/^Confirm also brings in 12 commits from elsewhere: “Other work 11” \([0-9a-f]+\) and the 11 before it\.$/)
    expect(hold.commits).toEqual([git(other, 'rev-parse', 'HEAD')])
    // Twelve that do not stand on each other.
    const tree = git(other, 'rev-parse', 'HEAD^{tree}')
    const loose = commits(12).map((commit) => ({ ...commit, hash: git(other, 'commit-tree', tree, '-m', commit.subject) }))
    const many = await foreignHold([{ row, commits: loose }], 'Its tests failed.')
    expect(many.commits).toBeUndefined()
    expect(many.reason).toBe('Its tests failed. Its branch holds 12 commits from elsewhere, too many to name here. Say in the Session which may come along.')
  }, TEST_LIMIT)

  it('names a commit from elsewhere on the card, and Confirm brings in exactly that one', async () => {
    const t = await setup()
    const short = t.elsewhere('other', 'other.md', 'Other work')
    t.works.a = { files: { 'a.md': 'a done\n' }, before: (worktree) => { git(worktree, 'merge', '-q', '--ff-only', 'other') } }
    t.works.b = { files: { 'b.md': 'b done\n' } }
    await t.plan({ a: [], b: ['a'] })
    await t.held('a', `Confirm also brings in a commit from elsewhere: “Other work” (${short}).`)
    const { branch } = await t.folder()
    expect(t.subjects(branch)).toEqual(['Initial'])
    const block = await trackBlock(t.store, t.id)
    expect(block).toMatch(/- a: .*waits for the user: Confirm also brings in a commit from elsewhere/)
    expect(block).toMatch(/- b: .*Planned, after a\./)
    await t.confirm('a')
    await t.merged('a', 'b')
    expect(t.subjects(branch)).toEqual(['Change b', 'Change a', 'Other work', 'Initial'])
    expect(t.subjects()).toEqual(['Initial'])
  }, TEST_LIMIT)

  it('refuses a Confirm for a commit added after the card was shown, and names it then', async () => {
    const t = await setup()
    const first = t.elsewhere('other', 'other.md', 'Other work')
    t.elsewhere('late', 'late.md', 'Late work')
    t.works.a = { files: { 'a.md': 'a done\n' }, before: (worktree) => { git(worktree, 'merge', '-q', '--ff-only', 'other') } }
    await t.plan({ a: [], b: ['a'] })
    await t.held('a', `Confirm also brings in a commit from elsewhere: “Other work” (${first}).`)
    git(await t.worktreeOf('a'), 'cherry-pick', 'late')
    const second = git(await t.worktreeOf('a'), 'rev-parse', '--short', 'HEAD')
    await expect(t.confirm('a')).rejects.toThrow('its card did not name')
    expect((await t.session('a')).phase).toBe('ready')
    const { branch } = await t.folder()
    expect(t.subjects(branch)).toEqual(['Initial'])
    await t.held('a', `Confirm also brings in 2 commits from elsewhere: “Late work” (${second}), “Other work” (${first}).`)
    await t.confirm('a')
    await t.merged('a')
    expect(t.subjects(branch)).toEqual(expect.arrayContaining(['Change a', 'Late work', 'Other work']))
  }, TEST_LIMIT)

  it.each([['on the Track only', false], ['on main already', true]])('counts a Session confirmed for its commit alone and merged by hand as in the Track, %s', async (_name, onMain) => {
    const t = await setup()
    const gate = later()
    t.works.a = { files: { 'a.md': 'a done\n' } }
    t.works.c = { files: { 'c.md': 'c done\n' }, until: gate.done }
    await t.plan({ a: [], c: [], d: ['a', 'c'] })
    await t.merged('a')
    // As an earlier Manor left it: Confirm only committed, and the lead merged by hand once the chat was opened again.
    const { branch, worktreePath } = await t.folder()
    const { handoff } = await t.session('a')
    const { mergeInto: _into, ...repo } = handoff!.goalCompletion!.repos[0]!
    const tick = vi.spyOn(t.inner().tracks, 'tick').mockResolvedValue(undefined)
    git(worktreePath, 'reset', '-q', '--hard', 'main')
    await t.store.updateWorkCompletion(handoff!.id, { ...handoff!.goalCompletion!, operation: 'commit', repos: [repo] })
    const block = await trackBlock(t.store, t.id)
    expect(block).toMatch(/- a: .*Not in this Track: its commit is only on its own branch/)
    expect(block).toMatch(/- d: .*after a, c, cannot start before a is in this Track\./)
    t.works.a = { talk: true, before: (worktree) => {
      git(worktreePath, 'merge', '-q', '--ff-only', git(worktree, 'rev-parse', 'HEAD'))
      if (onMain) git(t.source, 'merge', '-q', '--ff-only', branch)
    } }
    await t.send({ type: 'send_message', chatId: handoff!.workChatId!, text: 'It may come along, merge it.' })
    await t.eventually(async () => expect((await t.store.getChat(handoff!.workChatId!))?.settledAt).not.toBeNull())
    tick.mockRestore()
    await t.inner().tracks.tick()
    await t.eventually(async () => expect((await t.session('a')).phase).toBe('confirmed'))
    gate.release()
    await t.finished()
    expect(t.briefs['final-check']).toContain('Title a')
    expect((await t.card(['a', 'c'])).map(({ mergedAt }) => mergedAt > 0)).toEqual([!onMain, true])
    // Its own time, so a round after it that is not on main would still show.
    if (onMain) expect((await t.state()).landed?.a).toBe(handoff!.goalCompletion!.completedAt)
    await t.land(onMain ? ['c'] : ['a', 'c'])
    await t.landed('a', 'c')
    expect(t.subjects().sort()).toEqual(['Change a', 'Change c', 'Initial'])
  }, TEST_LIMIT)
})

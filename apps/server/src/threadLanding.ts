import { inThreadOnlySince, openFinalCheck, type WorkThread, type WorkThreadLanding } from '@manor/contracts'
import { linkedFolder, type Store } from './store.js'
import type { DirtyOwnersLookup } from './workCompletion.js'
import { mergeThread, threadLanded, threadRepaired, threadTips, type ThreadFolder, type ThreadStepOutcome } from './workMerge.js'
import { workThreadSessions, type WorkThreadSession } from './workThreadSessions.js'
import { worktreeBase } from './worktree.js'

/**
 * A work thread's step to main (2026-12-27): only the user's Confirm brings its branch
 * there, for exactly the Sessions their card listed and the commits those left. The same
 * module takes main's new commits into the thread before the final check. Both wait their
 * turn with every Session's merge in the same folders, and the thread row keeps where they
 * stand, so a restart picks them up again.
 */

export interface ThreadLandingOptions {
  store: Store
  /** Runs `run` in the merge line of these folders; ignored while one with this id waits or runs. */
  queue: (id: string, folders: readonly string[], run: () => Promise<void>) => void
  /**
   * One turn in the thread's own chat; resolves when it is over, whatever came of it.
   * `compose` runs when its turn comes, and answers nothing when it should not start any more.
   */
  repair: (chatId: string, compose: () => Promise<string | undefined>) => Promise<void>
  dirtyOwners?: DirtyOwnersLookup
  /** Something moved: clients read it and the thread looks what may go on. */
  changed: () => Promise<void>
  now: () => number
}

/** A Session on the card for main, with the merge the card showed. */
export interface LandingSession { key: string; mergedAt: number }

const MESSAGE_MAX = 500
/** The branch's own commits are waiting on Git right now, so no Session starts from it or merges by itself. */
export const landingRuns = (thread: Pick<WorkThread, 'landing'>): boolean =>
  thread.landing !== undefined && thread.landing.state !== 'blocked'

const sameTips = (left: Readonly<Record<string, string>> | undefined, right: Readonly<Record<string, string>>): boolean =>
  left !== undefined && Object.keys(right).length === Object.keys(left).length && Object.entries(right).every(([folder, tip]) => left[folder] === tip)

/** What the thread is asked when bringing main in stopped. It repairs its own branch and nothing else. */
export function threadTroubleRequest({ kind, worktree, branch, into, text }: Extract<ThreadStepOutcome, { kind: 'trouble' }>['trouble']): string {
  const ask = kind === 'conflict'
    ? `In the folder ${worktree}, on ${branch}, run git merge ${into} yourself and resolve the conflict so the work of your Sessions and the new commits on ${into} both keep their behaviour. Run the focused tests for the files involved and commit the merge.`
    : `Fix the cause in the folder ${worktree}, on ${branch}, and commit the fix there. Let the pre-commit hook run.`
  return [
    `[Manor] Bringing ${into} into this work thread stopped. The user did not write this.\n\`\`\`\n${text}\n\`\`\``,
    `This is the one time you change files yourself. ${ask} Never pass --no-verify, never rebase, reset or push, and leave the linked folder alone. Manor does the rest when your turn ends. If it cannot be solved without giving up one side's behaviour, leave the branch as it is. Close with one sentence for the user: what you did, or what they have to decide.`,
  ].join('\n')
}

export class ThreadLanding {
  /** Per thread folder the commit the pre-commit hook passed with main in it. */
  private readonly verified = new Map<string, string>()
  /** Per thread the commits that had main in them when it was last taken in for the final check. */
  private readonly taken = new Map<string, Record<string, string>>()
  /** Threads whose repair turn this process waits for; after a restart nobody does. */
  private readonly repairing = new Set<string>()

  constructor(private readonly options: ThreadLandingOptions) {}

  private async folders(thread: WorkThread): Promise<ThreadFolder[]> {
    return (await this.options.store.loadChatWorktrees(thread.chatId)).map((row) => ({
      worktree: row.worktreePath, source: linkedFolder(row), branch: row.branch, into: worktreeBase(row),
    }))
  }

  /**
   * The user's Confirm for the step to main, for `seen`: what their card listed. While the
   * final check cannot start, because main did not go in, it tries that again instead.
   */
  async confirm(threadId: string, seen: readonly LandingSession[]): Promise<void> {
    const { store } = this.options
    const thread = await store.getWorkThread(threadId)
    if (thread === undefined || thread.state !== 'active' || thread.branch === undefined) throw new Error('This work thread has nothing to bring over.')
    // A second click while the first one runs.
    if (thread.landing?.step === 'main' && thread.landing.state !== 'blocked') return
    if (landingRuns(thread)) throw new Error(`This thread is taking in ${thread.branch.into} for its final check. Merge again in a moment.`)
    const folders = await this.folders(thread)
    // Read before the list: a Session that merges in between is on the list and not on the card.
    const tips = await threadTips(folders)
    const sessions = await workThreadSessions(store, thread)
    const listed = listOf(thread, sessions)
    if (listed.length === 0) throw new Error(`Everything in this thread is on ${thread.branch.into} already.`)
    if (listed.length !== seen.length || listed.some(({ key, mergedAt }) => !seen.some((entry) => entry.key === key && entry.mergedAt === mergedAt))) {
      throw new Error('This list changed. Read the current one before merging it.')
    }
    const merging = sessions.find(({ handoff }) => handoff?.goalCompletion?.operation === 'merge' && handoff.goalCompletion.status === 'pending')
    if (merging !== undefined) throw new Error(`“${merging.item.title}” is merging into this thread. Merge again in a moment.`)
    if (openFinalCheck(sessions) !== undefined) {
      if (thread.landing?.step !== 'check') throw new Error('The final check comes first. Merge once it is done.')
      await this.write(threadId, { step: 'check', state: 'pending', keys: [] })
      this.resume((await store.getWorkThread(threadId))!)
      await this.options.changed()
      return
    }
    await store.updateWorkThread(threadId, (held) => ({ ...held, landing: {
      step: 'main', state: 'pending', keys: listed.map(({ key }) => key), tips,
      ...(held.landing?.step === 'main' && sameTips(held.landing.tips, tips) ? { seen: true as const } : {}),
    } }))
    this.resume((await store.getWorkThread(threadId))!)
    await this.options.changed()
  }

  /** The Sessions whose work is on the thread's branch and not on main. */
  async waiting(thread: WorkThread): Promise<string[]> {
    return listOf(thread, await workThreadSessions(this.options.store, thread)).map(({ key }) => key)
  }

  /** Picks up what a thread's row says is under way: after a click, and after a restart. */
  resume(thread: WorkThread): void {
    const { landing } = thread
    // Nobody confirmed a check's step, so that one waits while the thread is stopped.
    if (landing === undefined || landing.state === 'blocked' || (landing.step === 'check' && thread.stoppedAt !== undefined)) return
    if (landing.state === 'pending') {
      void this.folders(thread).then((folders) =>
        this.options.queue(thread.id, folders.flatMap(({ source, worktree }) => [source, worktree]), () => this.run(thread.id)))
        .catch((error: unknown) => this.stop(thread.id, error))
    } else if (!this.repairing.has(thread.id)) {
      // Its turn ended with the process that waited for it.
      void this.afterRepair(thread.id, landing.tips ?? {}).catch((error: unknown) => this.stop(thread.id, error))
    }
  }

  /**
   * Whether main is in the thread and passed the hook with it, so the final check may read
   * the combined work. When not, it starts that and answers false; a stop shows on the
   * thread until its branch moves or the user confirms.
   */
  async hasMain(thread: WorkThread): Promise<boolean> {
    const folders = await this.folders(thread)
    const tips = await threadTips(folders)
    if (sameTips(this.taken.get(thread.id), tips) && !await this.behind(folders)) return true
    if (thread.landing?.step === 'check' && sameTips(thread.landing.tips, tips)) return false
    await this.write(thread.id, { step: 'check', state: 'pending', keys: [] })
    this.resume((await this.options.store.getWorkThread(thread.id))!)
    return false
  }

  private behind(folders: readonly ThreadFolder[]): Promise<boolean> {
    return threadLanded(folders.map(({ branch, into, ...folder }) => ({ ...folder, branch: into, into: branch }))).then((inside) => !inside)
  }

  private write(threadId: string, landing: WorkThreadLanding | undefined, more: Partial<WorkThread> = {}): Promise<WorkThread | undefined> {
    return this.options.store.updateWorkThread(threadId, ({ landing: _landing, ...held }) => ({ ...held, ...more, ...(landing === undefined ? {} : { landing }) }))
  }

  private async stop(threadId: string, error: unknown): Promise<void> {
    const landing = (await this.options.store.getWorkThread(threadId))?.landing
    if (landing === undefined) return
    await this.write(threadId, blocked(landing, `Manor could not merge this thread: ${error instanceof Error ? error.message : String(error)}`))
    await this.options.changed()
  }

  private async run(threadId: string): Promise<void> {
    const { store } = this.options
    const thread = await store.getWorkThread(threadId)
    const landing = thread?.landing
    if (thread === undefined || landing?.state !== 'pending' || (landing.step === 'check' && thread.stoppedAt !== undefined)) return
    const folders = await this.folders(thread)
    let outcome: ThreadStepOutcome
    try {
      outcome = await mergeThread(folders, this.verified,
        landing.step === 'main' ? { tips: landing.tips ?? {}, seen: landing.seen === true } : undefined, this.options.dirtyOwners)
    } catch (error) {
      outcome = { kind: 'blocked', message: `Manor could not merge this thread: ${error instanceof Error ? error.message : String(error)}` }
    }
    const tips = await threadTips(folders)
    if (outcome.kind === 'done') {
      const now = this.options.now()
      this.taken.set(threadId, tips)
      await this.write(threadId, undefined, landing.step === 'check' ? {} : { landed: { ...thread.landed, ...Object.fromEntries(landing.keys.map((key) => [key, now])) } })
    } else if (outcome.kind === 'blocked') {
      // A stopped check goes on once the branch moves, so it keeps where that was.
      await this.write(threadId, blocked(landing, outcome.message, landing.step === 'check' ? tips : outcome.tips))
    } else if (landing.repaired === true) {
      await this.write(threadId, blocked(landing, outcome.trouble.text.split('\n')[0]!, landing.step === 'check' ? tips : undefined))
    } else {
      await this.write(threadId, { ...landing, state: 'fixing', tips })
      this.repair(thread, tips, threadTroubleRequest(outcome.trouble))
    }
    await this.options.changed()
  }

  /** Holds only the thread's own folders meanwhile: its Sessions wait, everyone else's merges go on. */
  private repair(thread: WorkThread, tips: Record<string, string>, instruction: string): void {
    this.repairing.add(thread.id)
    this.options.queue(`${thread.id}:repair`, Object.keys(tips), async () => {
      try {
        await this.options.repair(thread.chatId, () => this.unlessStopped(thread.id, instruction)).catch(() => undefined)
      } finally {
        this.repairing.delete(thread.id)
      }
      await this.afterRepair(thread.id, tips).catch((error: unknown) => this.stop(thread.id, error))
    })
  }

  /** Stop starts no turns: the check goes on at Resume, the user's own step on their word. */
  private async unlessStopped(threadId: string, instruction: string): Promise<string | undefined> {
    const thread = await this.options.store.getWorkThread(threadId)
    const landing = thread?.landing
    if (thread?.stoppedAt === undefined || landing === undefined) return instruction
    await this.write(threadId, landing.step === 'check' ? { ...landing, state: 'pending' }
      : blocked(landing, `The thread was stopped before it could solve a problem with ${thread.branch!.into}. Resume it and merge again.`))
    await this.options.changed()
    return undefined
  }

  private async afterRepair(threadId: string, before: Readonly<Record<string, string>>): Promise<void> {
    const thread = await this.options.store.getWorkThread(threadId)
    const landing = thread?.landing
    if (thread === undefined || landing?.state !== 'fixing') return
    const folders = await this.folders(thread)
    const solved = await threadRepaired(folders, before)
    const tips = await threadTips(folders)
    if (solved && landing.step === 'check') {
      await this.write(threadId, { ...landing, state: 'pending', repaired: true })
      this.resume((await this.options.store.getWorkThread(threadId))!)
    } else {
      const { into } = thread.branch!
      await this.write(threadId, blocked(landing, solved
        ? `The thread solved a problem between its work and ${into}. Look at how, and merge again.`
        : `The thread could not bring ${into} in. Its last message says why.`, solved || landing.step === 'check' ? tips : undefined))
    }
    await this.options.changed()
  }
}

const listOf = (thread: WorkThread, sessions: readonly WorkThreadSession[]): LandingSession[] => sessions.flatMap(({ item, handoff }) => {
  const mergedAt = inThreadOnlySince(thread, item, handoff)
  return mergedAt === undefined ? [] : [{ key: item.key, mergedAt }]
})

function blocked({ step, keys }: WorkThreadLanding, message: string, tips?: Record<string, string>): WorkThreadLanding {
  return { step, state: 'blocked', keys, message: message.slice(0, MESSAGE_MAX), ...(tips === undefined ? {} : { tips }) }
}

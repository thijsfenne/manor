import { inTrackOnlySince, openFinalCheck, type Track, type TrackLanding } from '@manor/contracts'
import { linkedFolder, type Store } from './store.js'
import type { DirtyOwnersLookup } from './workCompletion.js'
import { mergeTrack, trackLanded, trackRepaired, trackTips, type TrackFolder, type TrackStepOutcome } from './workMerge.js'
import { trackSessions, type TrackSession } from './trackSessions.js'
import { worktreeBase } from './worktree.js'

/**
 * A Track's step to main (2026-12-27): only the user's Confirm brings its branch
 * there, for exactly the Sessions their card listed and the commits those left. The same
 * module takes main's new commits into the Track before the final check. Both wait their
 * turn with every Session's merge in the same folders, and the Track row keeps where they
 * stand, so a restart picks them up again.
 */

export interface TrackLanderOptions {
  store: Store
  /** Runs `run` in the merge line of these folders; ignored while one with this id waits or runs. */
  queue: (id: string, folders: readonly string[], run: () => Promise<void>) => void
  /**
   * One turn in the Track's own chat; resolves when it is over, whatever came of it.
   * `compose` runs when its turn comes, and answers nothing when it should not start any more.
   */
  repair: (chatId: string, compose: () => Promise<string | undefined>) => Promise<void>
  dirtyOwners?: DirtyOwnersLookup
  /** Something moved: clients read it and the Track looks what may go on. */
  changed: () => Promise<void>
  now: () => number
}

/** A Session on the card for main, with the merge the card showed. */
export interface LandingSession { key: string; mergedAt: number }

const MESSAGE_MAX = 500
/** The branch's own commits are waiting on Git right now, so no Session starts from it or merges by itself. */
export const landingRuns = (track: Pick<Track, 'landing'>): boolean =>
  track.landing !== undefined && track.landing.state !== 'blocked'

const sameTips = (left: Readonly<Record<string, string>> | undefined, right: Readonly<Record<string, string>>): boolean =>
  left !== undefined && Object.keys(right).length === Object.keys(left).length && Object.entries(right).every(([folder, tip]) => left[folder] === tip)

/** What the Track is asked when bringing main in stopped. It repairs its own branch and nothing else. */
export function trackTroubleRequest({ kind, worktree, branch, into, text }: Extract<TrackStepOutcome, { kind: 'trouble' }>['trouble']): string {
  const ask = kind === 'conflict'
    ? `In the folder ${worktree}, on ${branch}, run git merge ${into} yourself and resolve the conflict so the work of your Sessions and the new commits on ${into} both keep their behaviour. Run the focused tests for the files involved and commit the merge.`
    : `Fix the cause in the folder ${worktree}, on ${branch}, and commit the fix there. Let the pre-commit hook run.`
  return [
    `[Manor] Bringing ${into} into this Track stopped. The user did not write this.\n\`\`\`\n${text}\n\`\`\``,
    `This is the one time you change files yourself. ${ask} Never pass --no-verify, never rebase, reset or push, and leave the linked folder alone. Manor does the rest when your turn ends. If it cannot be solved without giving up one side's behaviour, leave the branch as it is. Close with one sentence for the user: what you did, or what they have to decide.`,
  ].join('\n')
}

export class TrackLander {
  /** Per Track folder the commit the pre-commit hook passed with main in it. */
  private readonly verified = new Map<string, string>()
  /** Per Track the commits that had main in them when it was last taken in for the final check. */
  private readonly taken = new Map<string, Record<string, string>>()
  /** Tracks whose repair turn this process waits for; after a restart nobody does. */
  private readonly repairing = new Set<string>()

  constructor(private readonly options: TrackLanderOptions) {}

  private async folders(track: Track): Promise<TrackFolder[]> {
    return (await this.options.store.loadChatWorktrees(track.chatId)).map((row) => ({
      worktree: row.worktreePath, source: linkedFolder(row), branch: row.branch, into: worktreeBase(row),
    }))
  }

  /**
   * The user's Confirm for the step to main, for `seen`: what their card listed. While the
   * final check cannot start, because main did not go in, it tries that again instead.
   */
  async confirm(trackId: string, seen: readonly LandingSession[]): Promise<void> {
    const { store } = this.options
    const track = await store.getTrack(trackId)
    if (track === undefined || track.state !== 'active' || track.branch === undefined) throw new Error('This Track has nothing to bring over.')
    // A second click while the first one runs.
    if (track.landing?.step === 'main' && track.landing.state !== 'blocked') return
    if (landingRuns(track)) throw new Error(`This Track is taking in ${track.branch.into} for its final check. Merge again in a moment.`)
    const folders = await this.folders(track)
    // Read before the list: a Session that merges in between is on the list and not on the card.
    const tips = await trackTips(folders)
    const sessions = await trackSessions(store, track)
    const listed = listOf(track, sessions)
    if (listed.length === 0) throw new Error(`Everything in this Track is on ${track.branch.into} already.`)
    if (listed.length !== seen.length || listed.some(({ key, mergedAt }) => !seen.some((entry) => entry.key === key && entry.mergedAt === mergedAt))) {
      throw new Error('This list changed. Read the current one before merging it.')
    }
    const merging = sessions.find(({ handoff }) => handoff?.goalCompletion?.operation === 'merge' && handoff.goalCompletion.status === 'pending')
    if (merging !== undefined) throw new Error(`“${merging.item.title}” is merging into this Track. Merge again in a moment.`)
    if (openFinalCheck(track, sessions) !== undefined) {
      if (track.landing?.step !== 'check') throw new Error('The final check comes first. Merge once it is done.')
      await this.write(trackId, { step: 'check', state: 'pending', keys: [] })
      this.resume((await store.getTrack(trackId))!)
      await this.options.changed()
      return
    }
    await store.updateTrack(trackId, (held) => ({ ...held, landing: {
      step: 'main', state: 'pending', keys: listed.map(({ key }) => key), tips,
      ...(held.landing?.step === 'main' && sameTips(held.landing.tips, tips) ? { seen: true as const } : {}),
    } }))
    this.resume((await store.getTrack(trackId))!)
    await this.options.changed()
  }

  /** The Sessions whose work is on the Track's branch and not on main. */
  async waiting(track: Track): Promise<string[]> {
    return listOf(track, await trackSessions(this.options.store, track)).map(({ key }) => key)
  }

  /** Picks up what a Track's row says is under way: after a click, and after a restart. */
  resume(track: Track): void {
    const { landing } = track
    // Nobody confirmed a check's step, so that one waits while the Track is stopped.
    if (landing === undefined || landing.state === 'blocked' || (landing.step === 'check' && track.stoppedAt !== undefined)) return
    if (landing.state === 'pending') {
      void this.folders(track).then((folders) =>
        this.options.queue(track.id, folders.flatMap(({ source, worktree }) => [source, worktree]), () => this.run(track.id)))
        .catch((error: unknown) => this.stop(track.id, error))
    } else if (!this.repairing.has(track.id)) {
      // Its turn ended with the process that waited for it.
      void this.afterRepair(track.id, landing.tips ?? {}).catch((error: unknown) => this.stop(track.id, error))
    }
  }

  /**
   * Whether main is in the Track and passed the hook with it, so the final check may read
   * the combined work. When not, it starts that and answers false; a stop shows on the
   * Track until its branch moves or the user confirms.
   */
  async hasMain(track: Track): Promise<boolean> {
    const folders = await this.folders(track)
    const tips = await trackTips(folders)
    if (sameTips(this.taken.get(track.id), tips) && !await this.behind(folders)) return true
    if (track.landing?.step === 'check' && sameTips(track.landing.tips, tips)) return false
    await this.write(track.id, { step: 'check', state: 'pending', keys: [] })
    this.resume((await this.options.store.getTrack(track.id))!)
    return false
  }

  private behind(folders: readonly TrackFolder[]): Promise<boolean> {
    return trackLanded(folders.map(({ branch, into, ...folder }) => ({ ...folder, branch: into, into: branch }))).then((inside) => !inside)
  }

  private write(trackId: string, landing: TrackLanding | undefined, more: Partial<Track> = {}): Promise<Track | undefined> {
    return this.options.store.updateTrack(trackId, ({ landing: _landing, ...held }) => ({ ...held, ...more, ...(landing === undefined ? {} : { landing }) }))
  }

  private async stop(trackId: string, error: unknown): Promise<void> {
    const landing = (await this.options.store.getTrack(trackId))?.landing
    if (landing === undefined) return
    await this.write(trackId, blocked(landing, `Manor could not merge this Track: ${error instanceof Error ? error.message : String(error)}`))
    await this.options.changed()
  }

  private async run(trackId: string): Promise<void> {
    const { store } = this.options
    const track = await store.getTrack(trackId)
    const landing = track?.landing
    if (track === undefined || landing?.state !== 'pending' || (landing.step === 'check' && track.stoppedAt !== undefined)) return
    const folders = await this.folders(track)
    let outcome: TrackStepOutcome
    try {
      outcome = await mergeTrack(folders, this.verified,
        landing.step === 'main' ? { tips: landing.tips ?? {}, seen: landing.seen === true } : undefined, this.options.dirtyOwners)
    } catch (error) {
      outcome = { kind: 'blocked', message: `Manor could not merge this Track: ${error instanceof Error ? error.message : String(error)}` }
    }
    const tips = await trackTips(folders)
    if (outcome.kind === 'done') {
      const now = this.options.now()
      this.taken.set(trackId, tips)
      await this.write(trackId, undefined, landing.step === 'check' ? {} : { landed: { ...track.landed, ...Object.fromEntries(landing.keys.map((key) => [key, now])) } })
    } else if (outcome.kind === 'blocked') {
      // A stopped check goes on once the branch moves, so it keeps where that was.
      await this.write(trackId, blocked(landing, outcome.message, landing.step === 'check' ? tips : outcome.tips))
    } else if (landing.repaired === true) {
      await this.write(trackId, blocked(landing, outcome.trouble.text.split('\n')[0]!, landing.step === 'check' ? tips : undefined))
    } else {
      await this.write(trackId, { ...landing, state: 'fixing', tips })
      this.repair(track, tips, trackTroubleRequest(outcome.trouble))
    }
    await this.options.changed()
  }

  /** Holds only the Track's own folders meanwhile: its Sessions wait, everyone else's merges go on. */
  private repair(track: Track, tips: Record<string, string>, instruction: string): void {
    this.repairing.add(track.id)
    this.options.queue(`${track.id}:repair`, Object.keys(tips), async () => {
      try {
        await this.options.repair(track.chatId, () => this.unlessStopped(track.id, instruction)).catch(() => undefined)
      } finally {
        this.repairing.delete(track.id)
      }
      await this.afterRepair(track.id, tips).catch((error: unknown) => this.stop(track.id, error))
    })
  }

  /** Stop starts no turns: the check goes on at Resume, the user's own step on their word. */
  private async unlessStopped(trackId: string, instruction: string): Promise<string | undefined> {
    const track = await this.options.store.getTrack(trackId)
    const landing = track?.landing
    if (track?.stoppedAt === undefined || landing === undefined) return instruction
    await this.write(trackId, landing.step === 'check' ? { ...landing, state: 'pending' }
      : blocked(landing, `The Track was stopped before it could solve a problem with ${track.branch!.into}. Resume it and merge again.`))
    await this.options.changed()
    return undefined
  }

  private async afterRepair(trackId: string, before: Readonly<Record<string, string>>): Promise<void> {
    const track = await this.options.store.getTrack(trackId)
    const landing = track?.landing
    if (track === undefined || landing?.state !== 'fixing') return
    const folders = await this.folders(track)
    const solved = await trackRepaired(folders, before)
    const tips = await trackTips(folders)
    if (solved && landing.step === 'check') {
      await this.write(trackId, { ...landing, state: 'pending', repaired: true })
      this.resume((await this.options.store.getTrack(trackId))!)
    } else {
      const { into } = track.branch!
      await this.write(trackId, blocked(landing, solved
        ? `The Track solved a problem between its work and ${into}. Look at how, and merge again.`
        : `The Track could not bring ${into} in. Its last message says why.`, solved || landing.step === 'check' ? tips : undefined))
    }
    await this.options.changed()
  }
}

const listOf = (track: Track, sessions: readonly TrackSession[]): LandingSession[] => sessions.flatMap(({ item, handoff }) => {
  const mergedAt = inTrackOnlySince(track, item, handoff)
  return mergedAt === undefined ? [] : [{ key: item.key, mergedAt }]
})

function blocked({ step, keys }: TrackLanding, message: string, tips?: Record<string, string>): TrackLanding {
  return { step, state: 'blocked', keys, message: message.slice(0, MESSAGE_MAX), ...(tips === undefined ? {} : { tips }) }
}

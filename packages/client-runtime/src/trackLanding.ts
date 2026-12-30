import { inTrackOnlySince, isDoneTrackItem, openFinalCheck, trackItemPhase, type Track } from '@manor/contracts'
import type { WorkspaceShape } from './quietState'

/**
 * What a Track's card for main says (2026-12-27): the Sessions whose work goes along,
 * and why a try stopped. While the final check still has to finish there is nothing to press
 * and no card; the list of Sessions shows that check. Read the same on the Mac and the phone.
 */
export interface TrackLandingView {
  into: string
  sessions: readonly { key: string; title: string; mergedAt: number }[]
  /** Why the last try stopped. */
  problem?: string
  /** Manor or the Track is at it, so there is nothing to press. */
  busy: boolean
  /** The button's word: main did not go in for the final check, so a press tries that again. */
  action: 'Merge' | 'Try again'
  /** Every Session is done, so the Track can also be put away without this step. */
  finished: boolean
}

type State = Pick<WorkspaceShape, 'workHandoffs' | 'chats'>

const sessionsOf = (state: State, track: Track) => track.items.map((item) => {
  const handoff = item.handoffId === undefined ? undefined : state.workHandoffs.find((entry) => entry.id === item.handoffId)
  return { item, handoff, phase: trackItemPhase(item, handoff, state.chats.find((chat) => chat.id === handoff?.workChatId)) }
})

/** Whether every Session is confirmed or dropped, and merged where it had to go. */
export const trackFinished = (state: State, track: Track): boolean =>
  track.items.length > 0 && sessionsOf(state, track).every(({ phase, handoff }) => isDoneTrackItem(phase, handoff))

/** Undefined while nothing in the Track waits for main, or the final check comes first. */
export function trackLandingView(state: State, track: Track): TrackLandingView | undefined {
  const { branch, landing } = track
  if (branch === undefined || track.state !== 'active') return undefined
  const all = sessionsOf(state, track)
  const sessions = all.flatMap(({ item, handoff }) => {
    const mergedAt = inTrackOnlySince(track, item, handoff)
    return mergedAt === undefined ? [] : [{ key: item.key, title: item.title, mergedAt }]
  })
  if (sessions.length === 0) return undefined
  const busy = landing !== undefined && landing.state !== 'blocked'
  const waits = openFinalCheck(track, all) !== undefined
  const retry = waits && landing?.step === 'check' && landing.state === 'blocked'
  // A step the user confirmed before the check came up shows until it ends.
  if (waits && !retry && !(busy && landing.step === 'main')) return undefined
  const { into } = branch
  return {
    into, sessions, busy, action: retry ? 'Try again' : 'Merge',
    finished: track.proposal === undefined && all.every(({ phase, handoff }) => isDoneTrackItem(phase, handoff)),
    ...(landing?.state === 'blocked' && landing.message !== undefined ? { problem: landing.message } : {}),
  }
}

/** The step to main once it is the user's move: every Session is done, or the last try stopped. */
export function landingAsks(state: State, track: Track | undefined): TrackLandingView | undefined {
  if (track === undefined || track.stoppedAt !== undefined) return undefined
  const landing = trackLandingView(state, track)
  return landing !== undefined && !landing.busy && (landing.finished || landing.problem !== undefined) ? landing : undefined
}

/**
 * How a branch reads where a Session merges into it: a Track's own branch has a name
 * only Git needs. A linked folder on such a branch is another Session's worktree.
 */
export const mergeTargetName = (branch: string): string => /^manor\/[0-9a-f]{8}$/.test(branch) ? 'the Track' : branch

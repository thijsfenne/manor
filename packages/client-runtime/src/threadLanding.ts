import { inThreadOnlySince, isDoneWorkThreadItem, openFinalCheck, workThreadItemPhase, type WorkThread } from '@manor/contracts'
import type { WorkspaceShape } from './quietState'

/**
 * What a work thread's card for main says (2026-12-27): the Sessions whose work goes along,
 * and why a try stopped. The list of Sessions already shows the final check, so the card
 * does not. Read the same on the Mac and the phone.
 */
export interface ThreadLandingView {
  into: string
  sessions: readonly { key: string; title: string; mergedAt: number }[]
  /** Why the last try stopped. */
  problem?: string
  /** Manor or the thread is at it, so there is nothing to press. */
  busy: boolean
  /** The final check comes first, so Merge waits for it. */
  waits: boolean
  /** The button's word: main did not go in for the final check, so a press tries that again. */
  action: 'Merge' | 'Try again'
  /** Every Session is done, so the thread can also be put away without this step. */
  finished: boolean
}

type State = Pick<WorkspaceShape, 'workHandoffs' | 'chats'>

const sessionsOf = (state: State, thread: WorkThread) => thread.items.map((item) => {
  const handoff = item.handoffId === undefined ? undefined : state.workHandoffs.find((entry) => entry.id === item.handoffId)
  return { item, handoff, phase: workThreadItemPhase(item, handoff, state.chats.find((chat) => chat.id === handoff?.workChatId)) }
})

/** Whether every Session is confirmed or dropped, and merged where it had to go. */
export const threadFinished = (state: State, thread: WorkThread): boolean =>
  thread.items.length > 0 && sessionsOf(state, thread).every(({ phase, handoff }) => isDoneWorkThreadItem(phase, handoff))

/** Undefined while nothing in the thread waits for main. */
export function threadLandingView(state: State, thread: WorkThread): ThreadLandingView | undefined {
  const { branch, landing } = thread
  if (branch === undefined || thread.state !== 'active') return undefined
  const all = sessionsOf(state, thread)
  const sessions = all.flatMap(({ item, handoff }) => {
    const mergedAt = inThreadOnlySince(thread, item, handoff)
    return mergedAt === undefined ? [] : [{ key: item.key, title: item.title, mergedAt }]
  })
  if (sessions.length === 0) return undefined
  const busy = landing !== undefined && landing.state !== 'blocked'
  const waits = openFinalCheck(all) !== undefined
  const retry = waits && landing?.step === 'check' && landing.state === 'blocked'
  const { into } = branch
  return {
    into, sessions, busy, waits: waits && !retry, action: retry ? 'Try again' : 'Merge',
    finished: thread.proposal === undefined && all.every(({ phase, handoff }) => isDoneWorkThreadItem(phase, handoff)),
    ...(landing?.state === 'blocked' && landing.message !== undefined ? { problem: landing.message } : {}),
  }
}

/** The step to main once it is the user's move: every Session is done, or the last try stopped. */
export function landingAsks(state: State, thread: WorkThread | undefined): ThreadLandingView | undefined {
  if (thread === undefined || thread.stoppedAt !== undefined) return undefined
  const landing = threadLandingView(state, thread)
  return landing !== undefined && !landing.busy && (landing.finished || landing.problem !== undefined) ? landing : undefined
}

/**
 * How a branch reads where a Session merges into it: a work thread's own branch has a name
 * only Git needs. A linked folder on such a branch is another Session's worktree.
 */
export const mergeTargetName = (branch: string): string => /^manor\/[0-9a-f]{8}$/.test(branch) ? 'the work thread' : branch

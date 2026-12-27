import type { BackgroundWork, Chat, WorkHandoff } from '@manor/contracts'
import type { SessionMark } from './transcriptState'

/**
 * What is live in a session's chat right now. The workspace fills it once per chat
 * (`sessionLiveOf`); a reader without a workspace passes `QUIET_SESSION`.
 */
export interface SessionLive {
  /** A turn runs, or work it started does. */
  running: boolean
  /** No turn runs, but background work an ended turn started does, and its end wakes the session. */
  background: boolean
  /** A question of the session's is open and nobody has answered it. */
  asking: boolean
}

export const QUIET_SESSION = { running: false, background: false, asking: false }

/**
 * Where one Session stands, the single reading its card, its overview row and its
 * project row all draw from (2026-10-11). A card that said Working beside an overview
 * that said Needs you was two computations drifting apart.
 *
 * - `proposed`: waits for Accept.
 * - `working`: a turn runs, or work it started does while it runs.
 * - `background`: the turn ended and background work it started still runs; its end wakes
 *   the Session. It reads Waiting, and owes the user nothing (2026-11-18).
 * - `waiting`: a question waits on the user, or the round left changed files without a
 *   result, so only the user's next message moves it (`goalUnpublished`).
 * - `ready`: a result waits for Confirm and nothing runs. One that merges into its work
 *   thread by itself stays `working` until it has (2026-12-27).
 * - `done`: nothing runs, nothing is asked and no changed files wait for a result. It reads
 *   Done everywhere (2026-11-24).
 * - `confirmed`: The user confirmed the result and nothing is left to do. It counts as
 *   settled until the user unsettles it (`unsettledAt`); then it reads `done` and stays
 *   active until it is settled again (2026-10-12).
 * - `blocked`: The user confirmed, nothing runs, and Git does not show the commit or merge
 *   landing (2026-10-11). The card said Merging… while the merge sat blocked.
 * - `settled`: The user's own stamp, whatever else is true.
 * - `closed`: rejected, replaced, deleted or archived; no list shows it.
 */
export type SessionStatus = 'proposed' | 'working' | 'background' | 'waiting' | 'ready' | 'done' | 'confirmed' | 'blocked' | 'settled' | 'closed'

export function sessionStatus(handoff: WorkHandoff, chat: Chat | undefined, live: SessionLive): SessionStatus {
  if (handoff.state === 'deleted' || chat?.archivedAt != null) return 'closed'
  const pending = handoff.acceptedAt === null
  // A Session whose chat the directory no longer lists is gone, not waiting.
  if (chat === undefined && (handoff.workChatId !== null || !pending)) return 'closed'
  if (handoff.state === 'settled' || chat?.settledAt != null) {
    // A proposal settled before it ran was rejected or replaced, so nothing is left to settle.
    return pending && handoff.workChatId === null ? 'closed' : 'settled'
  }
  if (pending) return 'proposed'
  if (live.asking) return 'waiting'
  if (handoff.goalConfirmedAt !== undefined) {
    if (live.running && !live.background) return 'working'
    // A commit Git says did not land is the user's move again.
    if (handoff.goalCompletion?.status === 'blocked') return 'blocked'
    // Manor holds a conflict fix for the user's approval before it merges.
    if (handoff.goalCompletion?.merge?.stage === 'approve') return 'blocked'
    if (handoff.goalCompletion?.status === 'pending') return 'working'
    if (live.background) return 'background'
    return handoff.unsettledAt === undefined ? 'confirmed' : 'done'
  }
  // A result stays open while the user's new instruction runs, but the Session is working, not ready.
  if (live.running) return live.background ? 'background' : 'working'
  if (handoff.goalUnpublished !== undefined) return 'waiting'
  if (handoff.goalReport === undefined || handoff.goalReachedAt === undefined) return 'done'
  // Manor merges it into its work thread next, so it asks the user nothing.
  return handoff.intoThread !== undefined && handoff.intoThread.hold === undefined ? 'working' : 'ready'
}

/**
 * The group a status reads as on a thread's card; null for one no list shows. A quiet or
 * reopened `done` Session reads Done there, like the finished ones. The overview itself
 * lists it under Working until it is settled (2026-11-28), and `sitsSettled` reads it as
 * live, so its row keeps Settle.
 */
export function sessionGroup(status: SessionStatus) {
  switch (status) {
    case 'proposed':
    case 'waiting':
    case 'ready':
    case 'blocked':
      return 'waiting'
    case 'working':
      return 'working'
    case 'background':
      return 'background'
    case 'done':
    case 'confirmed':
    case 'settled':
      return 'settled'
    case 'closed':
      return null
  }
}

/**
 * The dot a Session wears in its thread's list. It reads `sessionStatus` and adds what
 * that leaves out: a Session whose last turn failed or was stopped says so instead of
 * Done, and one nobody has worked in yet reads as started. Waiting on work it began
 * itself owes the user nothing and is still under way, so it reads as working.
 */
export function sessionMark(handoff: WorkHandoff, chat: Chat, live: SessionLive): SessionMark {
  const cutShort = chat.lastTurnEnding === 'finished' ? undefined : chat.lastTurnEnding
  switch (sessionStatus(handoff, chat, live)) {
    case 'working':
    case 'background':
      return 'working'
    case 'proposed':
    case 'ready':
    case 'blocked':
      return 'waiting'
    case 'waiting':
      // Changed files without a result wait on the user too, but how the turn ended says more.
      return live.asking ? 'waiting' : cutShort ?? 'waiting'
    case 'done':
      return chat.lastTurnEnding === undefined ? 'started' : cutShort ?? 'done'
    case 'confirmed':
    case 'settled':
    case 'closed':
      return 'done'
  }
}

/** Whether the user can act on this status. A quiet or reopened `done` Session owes the user nothing. */
export const needsUser = (status: SessionStatus) =>
  status === 'proposed' || status === 'waiting' || status === 'ready' || status === 'blocked'

/**
 * What a Session in `background` says it waits on: the work's own title when one thing
 * runs, else a count in the words its turn's status line uses.
 */
export function backgroundReason(work: readonly BackgroundWork[]): string {
  const title = work.length === 1 ? work[0]!.title.replace(/\s+/g, ' ').trim() : ''
  if (title !== '') return title
  const agents = work.filter((item) => item.kind === 'agent').length
  return waitingOn(agents, work.length - agents) ?? 'Waiting on background work'
}

/** "Waiting on 3 background subagents", "on 1 background command", or both kinds named. */
export function waitingOn(agentCount: number, commandCount: number): string | undefined {
  if (agentCount + commandCount === 0) return undefined
  const agents = `${agentCount} background ${agentCount === 1 ? 'subagent' : 'subagents'}`
  const commands = `${commandCount} ${agentCount > 0 ? '' : 'background '}${commandCount === 1 ? 'command' : 'commands'}`
  if (commandCount === 0) return `Waiting on ${agents}`
  if (agentCount === 0) return `Waiting on ${commands}`
  return `Waiting on ${agents} and ${commands}`
}

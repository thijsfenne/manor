import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GoalChecks, GoalReport, WorkHandoff } from '@manor/contracts'
import { gitBinary } from './gitBinary.js'
import { waiverTimes } from './goalEvidence.js'
import { sessionChangedFiles } from './goalReview.js'
import { gitEnv, unreviewedCommits } from './sessionGit.js'
import type { ChatWorktree, Store } from './store.js'
import { captureTurnTree } from './turnFileSnapshots.js'
import { worktreeBase } from './worktree.js'

/**
 * Whether a finished Session of a work thread may merge into the thread's own branch
 * without the user (2026-12-27). Their approval of the goal covers it only when the
 * Session's checks hold. Manor reads what it can itself, the size of the change, whether a
 * reviewer ran and whether the user waived the proof, and takes the Session's word for the rest.
 */

/** From this size on a change needs a review whatever the Session thinks of it; the prompt names more reasons. */
const REVIEW_FILES = 4
const REVIEW_LINES = 150

const run = promisify(execFile)
const git = async (cwd: string, args: readonly string[]): Promise<string> =>
  (await run(gitBinary(), [...args], { cwd, env: gitEnv(), encoding: 'utf8', maxBuffer: 64_000_000 })).stdout.trim()

/** Whether these worktrees belong to a Session that merges into its work thread instead of the linked folder. */
export const mergesIntoThread = (worktrees: readonly ChatWorktree[]): boolean =>
  worktrees.length > 0 && worktrees.every((row) => row.projectPath !== undefined)

/** Whether what these worktrees hold beyond their base, committed or not, is large enough to need a review. */
export async function needsReview(worktrees: readonly ChatWorktree[]): Promise<boolean> {
  let files = 0
  let lines = 0
  for (const row of worktrees) {
    const base = await git(row.worktreePath, ['merge-base', 'HEAD', `refs/heads/${worktreeBase(row)}`])
    const tree = await captureTurnTree(row.worktreePath)
    for (const line of (await git(row.worktreePath, ['diff', '--numstat', base, tree])).split('\n').filter(Boolean)) {
      const [added = '', removed = ''] = line.split('\t')
      files += 1
      // A binary file counts as a file and has no lines.
      lines += (Number(added) || 0) + (Number(removed) || 0)
    }
  }
  return files >= REVIEW_FILES || lines >= REVIEW_LINES
}

/** Whether a reviewer Manor started for this chat finished since the user last confirmed a result there. */
async function wasReviewed(store: Store, chatId: string, handoff: WorkHandoff): Promise<boolean> {
  const since = Math.max(0, ...(handoff.goalConfirmations ?? []).map((round) => round.confirmedAt))
  return (await store.listChats()).some((chat) => chat.kind === 'subagent' && chat.parentChatId === chatId &&
    chat.subagent?.review === true && chat.subagent.state === 'done' && chat.subagent.startedAt > since)
}

/** What a claim about the review misses, in the words after "the review". */
async function reviewGap(store: Store, chatId: string, handoff: WorkHandoff, checks: GoalChecks, worktrees: readonly ChatWorktree[]): Promise<'unseen' | 'required' | undefined> {
  if (checks.review === 'passed' && !await wasReviewed(store, chatId, handoff)) return 'unseen'
  if (checks.review === 'not_required' && await needsReview(worktrees)) return 'required'
  return undefined
}

/**
 * Refuses a report whose checks cannot be right while the Session can still fix it, in the
 * same turn. Undefined for every Session that does not merge into a work thread.
 */
export async function checksRefusal(store: Store, chatId: string, report: GoalReport | undefined): Promise<string | undefined> {
  const worktrees = await store.loadChatWorktrees(chatId)
  if (!mergesIntoThread(worktrees)) return undefined
  if (report?.checks === undefined) {
    return 'This Session merges into its work thread by itself once its checks hold. Call goal_reached again with report.checks: tests is passed, failed or not_needed, and review is passed, open (a must finding is unresolved) or not_required.'
  }
  const handoff = await store.workHandoffForTarget(chatId)
  const gap = handoff === undefined ? undefined : await reviewGap(store, chatId, handoff, report.checks, worktrees)
  if (gap === 'unseen') return 'report.checks.review says passed, but no review subagent finished in this Session since its last confirmed result. Start one with delegate_task and review set to true, or say open when no reviewer is available.'
  if (gap === 'required') return `This change is significant (${REVIEW_FILES} or more files, or ${REVIEW_LINES} or more lines), so it needs a review. Start one with delegate_task and review set to true, or say open when no reviewer is available.`
  return undefined
}

/** Why a ready result does not merge into the thread by itself, for its row and card, or undefined when it may. */
export async function threadMergeHold(store: Store, handoff: WorkHandoff, chatId: string, branch: string): Promise<string | undefined> {
  const { goalReport: report } = handoff
  if (report === undefined) return 'It has no report.'
  if ((report.choices?.length ?? 0) > 0) return 'It has a choice for you.'
  if (handoff.goalUnpublished !== undefined) return 'It changed files after its report.'
  const { checks } = report
  if (checks === undefined) return 'It did not report its checks.'
  if (checks.tests === 'failed') return 'Its tests failed.'
  if (checks.review === 'open') return 'Its review is still open.'
  const events = await store.loadEvents(chatId)
  if ((handoff.goalChangedFiles ?? sessionChangedFiles(events)).length === 0) return undefined
  const since = Math.max(0, ...(handoff.goalConfirmations ?? []).map((round) => round.confirmedAt))
  if (waiverTimes(events).some((at) => at > since)) return 'It reported without proof.'
  const worktrees = await store.loadChatWorktrees(chatId)
  const gap = await reviewGap(store, chatId, handoff, checks, worktrees)
  if (gap === 'unseen') return 'No reviewer finished.'
  if (gap === 'required') return 'It needs a review.'
  if ((await unreviewedCommits(worktrees, branch)).length > 0) return 'Its branch holds commits from elsewhere.'
  return undefined
}

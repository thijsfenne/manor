import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GoalChecks, GoalReport, TrackItem, WorkHandoff } from '@manor/contracts'
import { gitBinary } from './gitBinary.js'
import { waiverTimes } from './goalEvidence.js'
import { sessionChangedFiles } from './goalReview.js'
import { foreignCommits, gitEnv, type ForeignCommits } from './sessionGit.js'
import type { ChatWorktree, Store } from './store.js'
import { captureTurnTree } from './turnFileSnapshots.js'
import { worktreeBase } from './worktree.js'

/**
 * Whether a finished Session of a Track may merge into the Track's own branch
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

/** Whether these worktrees belong to a Session that merges into its Track instead of the linked folder. */
export const mergesIntoTrack = (worktrees: readonly ChatWorktree[]): boolean =>
  worktrees.length > 0 && worktrees.every((row) => row.projectPath !== undefined)

/** The branch the Track of this Session goes into, whose commits are nobody's unreviewed work; undefined outside a Track. */
export const trackTarget = async (store: Store, handoff: Pick<WorkHandoff, 'sourceChatId'> | undefined, worktrees: readonly ChatWorktree[]): Promise<string | undefined> =>
  handoff !== undefined && mergesIntoTrack(worktrees) ? (await store.trackForChat(handoff.sourceChatId))?.branch?.into : undefined

const IMAGE = /\.(png|jpe?g|webp|avif|gif|heic|ico)$/i

interface ChangedFile { path: string; lines: number }

/** The files between two trees with their changed lines; a renamed one goes by its new path. */
async function changedFiles(cwd: string, base: string, tree: string): Promise<ChangedFile[]> {
  // NUL-separated, so no path is quoted: `added TAB removed TAB path`, and for a rename an empty path with the old and new one after it.
  const fields = (await git(cwd, ['diff', '--numstat', '-z', base, tree])).split('\0')
  const files: ChangedFile[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const [added = '', removed = '', ...rest] = fields[index]!.split('\t')
    if (rest.length === 0) continue
    // A binary file has no lines.
    files.push({ path: rest.join('\t') || fields[index += 2]!, lines: (Number(added) || 0) + (Number(removed) || 0) })
  }
  return files
}

/**
 * The files the project marked `linguist-generated` before this change, the mark Git hosts
 * read too. The base's own `.gitattributes` decides, so a Session cannot mark its own work.
 * A Git too old to read it there marks nothing, and everything counts.
 */
async function generatedFiles(cwd: string, base: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const fields = (await git(cwd, ['check-attr', '-z', `--source=${base}`, 'linguist-generated', '--', ...paths]).catch(() => '')).split('\0')
  return new Set(fields.flatMap((value, index) => index % 3 === 2 && (value === 'set' || value === 'true') ? [fields[index - 2]!] : []))
}

/**
 * Whether what these worktrees hold beyond their base, committed or not, is large enough to
 * need a review. Images and generated files count for nothing here (2026-12-28): a reviewer
 * reads neither. An SVG is text that can hold a script, so it counts. What a Session took in
 * from `target`, the branch the Track goes into, is not its change.
 */
export async function needsReview(worktrees: readonly ChatWorktree[], target?: string): Promise<boolean> {
  let files = 0
  let lines = 0
  for (const row of worktrees) {
    const fork = await git(row.worktreePath, ['merge-base', 'HEAD', `refs/heads/${worktreeBase(row)}`])
    // The tree of both forks together; where Git cannot make it, everything since the first counts.
    const base = target === undefined ? fork : await git(row.worktreePath, ['merge-base', 'HEAD', `refs/heads/${target}`])
      .then((taken) => git(row.worktreePath, ['merge-tree', '--write-tree', fork, taken])).catch(() => fork)
    const tree = await captureTurnTree(row.worktreePath)
    const changed = (await changedFiles(row.worktreePath, base, tree)).filter((file) => !IMAGE.test(file.path))
    const generated = await generatedFiles(row.worktreePath, base, changed.map((file) => file.path))
    const written = changed.filter((file) => !generated.has(file.path))
    files += written.length
    lines += written.reduce((sum, file) => sum + file.lines, 0)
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
  if (checks.review === 'not_required' && await needsReview(worktrees, await trackTarget(store, handoff, worktrees))) return 'required'
  return undefined
}

/**
 * Refuses a report whose checks cannot be right while the Session can still fix it, in the
 * same turn. Undefined for every Session that does not merge into a Track.
 */
export async function checksRefusal(store: Store, chatId: string, report: GoalReport | undefined): Promise<string | undefined> {
  const worktrees = await store.loadChatWorktrees(chatId)
  if (!mergesIntoTrack(worktrees)) return undefined
  if (report?.checks === undefined) {
    return 'This Session merges into its Track by itself once its checks hold. Call goal_reached again with report.checks: tests is passed, failed or not_needed, and review is passed, open (a must finding is unresolved) or not_required.'
  }
  const handoff = await store.workHandoffForTarget(chatId)
  const gap = handoff === undefined ? undefined : await reviewGap(store, chatId, handoff, report.checks, worktrees)
  if (gap === 'unseen') return 'report.checks.review says passed, but no review subagent finished in this Session since its last confirmed result. Start one with delegate_task and review set to true, or say open when no reviewer is available.'
  if (gap === 'required') return `This change is significant (${REVIEW_FILES} or more files, or ${REVIEW_LINES} or more lines, images and generated files left out), so it needs a review. Start one with delegate_task and review set to true, or say open when no reviewer is available.`
  return undefined
}

type Hold = Omit<NonNullable<TrackItem['hold']>, 'version'>
const HOLD_MAX = 300
const TITLE_MAX = 60

/**
 * Why a ready result does not merge into the Track by itself, for its row and card, or
 * undefined when it may. Commits from elsewhere are named whatever else holds it, since the
 * user's Confirm brings them along.
 */
export async function trackMergeHold(store: Store, handoff: WorkHandoff, chatId: string, branch: string): Promise<Hold | undefined> {
  const worktrees = await store.loadChatWorktrees(chatId)
  const reason = await checksHold(store, handoff, chatId, worktrees)
  const foreign = await foreignCommits(worktrees, branch, await trackTarget(store, handoff, worktrees))
  return foreign.length > 0 ? foreignHold(foreign, reason) : reason === undefined ? undefined : { reason }
}

/** The newest foreign commits of one worktree; every other one is in their history. */
export const foreignHeads = async ({ row, commits }: ForeignCommits): Promise<string[]> => commits === undefined ? []
  : (await git(row.worktreePath, ['merge-base', '--independent', ...commits.map(({ hash }) => hash)])).split('\n')

/**
 * The hold for commits from elsewhere: what else holds the result, then which commits a
 * Confirm brings along. Every one is named, or else the newest with how many stand before
 * them; where even that does not fit, no Confirm covers them.
 */
export async function foreignHold(foreign: readonly ForeignCommits[], reason?: string): Promise<Hold> {
  const lead = reason === undefined ? '' : `${reason} `
  if (foreign.some(({ commits }) => commits === undefined)) return { reason: `${lead}Manor could not read its commits.` }
  const all = foreign.flatMap(({ commits }) => commits ?? [])
  const commits = (await Promise.all(foreign.map(foreignHeads))).flat()
  const named = (listed: typeof all) => listed.map(({ short, subject }) => `“${subject.length > TITLE_MAX ? `${subject.slice(0, TITLE_MAX - 1).trimEnd()}…` : subject}” (${short})`).join(', ')
  const intro = `${lead}Confirm also brings in ${all.length === 1 ? 'a commit' : `${all.length} commits`} from elsewhere: `
  const before = all.length - commits.length
  const text = [`${intro}${named(all)}.`, `${intro}${named(all.filter(({ hash }) => commits.includes(hash)))}${
    before === 0 ? '' : ` and the ${before === 1 ? 'one' : before} before ${commits.length === 1 ? 'it' : 'them'}`}.`].find((line) => line.length <= HOLD_MAX)
  return text === undefined
    ? { reason: `${lead}Its branch holds ${all.length} commits from elsewhere, too many to name here. Say in the Session which may come along.` }
    : { reason: text, commits }
}

/** What in the result itself keeps it from merging without the user. */
async function checksHold(store: Store, handoff: WorkHandoff, chatId: string, worktrees: readonly ChatWorktree[]): Promise<string | undefined> {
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
  const gap = await reviewGap(store, chatId, handoff, checks, worktrees)
  if (gap === 'unseen') return 'No reviewer finished.'
  if (gap === 'required') return 'It needs a review.'
  return undefined
}

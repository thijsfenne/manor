import { INSTRUCTIONS_OFFER_MAX, type BotConfig } from '@manor/contracts'
import { InvalidUserInputCapabilityError, type UserInputCapabilities, type UserInputContext } from './interactionCapability.js'
import { isRecord } from './isRecord.js'

/** The longest document the interview may write. The user's own edits in Settings have no such cap. */
export const INTERVIEW_INSTRUCTIONS_MAX = 12_000

/** What a refused write tells the model: the path is gone, and why. */
export const INSTRUCTIONS_CLOSED =
  'Your instructions are already written, or this is not your interview. Only the user can change them now, in your settings.'

/**
 * The interview a new chat bot opens its DM with (bot setup 2/4, 2026-11-13). The
 * bot asks a few questions, then writes its instructions once with `write_instructions`.
 * The path exists only for the turn the kickoff starts: it closes at the write or when that
 * turn ends, written or not. After that only the user changes the instructions. Held in
 * memory on purpose: a restart mid-interview closes the path too, and the bot keeps the
 * starter instructions the form wrote.
 */
export class BotInterviews {
  /** Bot id to the kickoff message its interview turn answers. */
  private readonly open = new Map<string, string>()

  begin(botId: string, kickoffId: string): void {
    this.open.set(botId, kickoffId)
  }

  /** Whether this message starts the bot's interview turn, the only turn offered the write. */
  isKickoff(botId: string, messageId: string): boolean {
    return this.open.get(botId) === messageId
  }

  /** Takes the one write: the kickoff id the first time, undefined for good after. */
  claim(botId: string): string | undefined {
    const kickoffId = this.open.get(botId)
    this.open.delete(botId)
    return kickoffId
  }

  /** The interview turn ended, with or without a write. */
  end(botId: string, kickoffId: string): void {
    if (this.open.get(botId) === kickoffId) this.open.delete(botId)
  }
}

/** An app the user connected a minute ago is used, never asked for again. */
const nextStep = (apps: readonly string[]): string => apps.length === 0
  ? 'No app is connected to you yet: when your job clearly needs one, such as a calendar for planning, that step may be to connect it.'
  : `The user already connected these apps to you: ${apps.join(', ')}. When one fits your job, read something small and useful in it first and build the step on what you found. Never ask them to connect an app from this list, and change nothing in an app now.`

/** The kickoff the interview turn answers. Model-only: the DM shows the bot's cards, not this. */
export function interviewInstruction(bot: Pick<BotConfig, 'name' | 'description'>, userName: string | undefined, apps: readonly string[] = []): string {
  const job = bot.description.trim()
  return [
    `[Manor] The user just created you with a short form. Your name: ${bot.name}. What you should help with: ${job === '' ? '(left blank)' : job}`,
    ...(userName === undefined ? [] : [`The user's name: ${userName}.`]),
    '',
    'Before anything else, interview them so you can write your own instructions. Ask three short questions in one ask_user call that build on your name and job: what they most want from you, how you should sound and answer, and what you must always or never do. Give each two to four concrete options. Ask a fourth question in a second call only when an answer opens something that would change your instructions. Do not explain the process; the cards speak for themselves.',
    'An answer that says it was skipped leaves the choice to you: take a sensible default from the form. When every question is skipped, write the instructions from your name and job alone.',
    'Then call write_instructions once with the whole document: markdown, addressed to yourself ("You are …"), short and concrete, in English unless the user answered in another language, built only on the form and the answers. It becomes your whole system prompt from your next turn on; Manor adds its workspace rules around it. You may write it only in this turn and only once; after that only the user can change it.',
    `After writing, send one short first message in the user's language, also when every question was skipped: greet the user by name (without a name when you do not know it), say in one sentence what you left out of your instructions and why, or that you left nothing out, then offer exactly one next step that fits your job and your new instructions, so the work starts right away. ${nextStep(apps)} Call them your instructions, never AGENTS.md.`,
  ].join('\n')
}

/**
 * The `write_instructions` call as the broker answers it, shared by the HTTP route and
 * its tests. Only a capability issued to an interview turn passes, and the bot's open
 * interview takes the write once.
 */
export async function answerInstructionsCall(
  capabilities: Pick<UserInputCapabilities, 'take'>,
  write: (context: UserInputContext, instructions: string) => Promise<void>,
  capability: string | undefined,
  body: unknown,
): Promise<{ status: number; payload: { note: string } | { error: string } }> {
  let context: UserInputContext
  try {
    context = capabilities.take(capability, 'instructions')
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) return { status: 404, payload: { error: 'Not found.' } }
    return { status: 409, payload: { error: error instanceof Error ? error.message : INSTRUCTIONS_CLOSED } }
  }
  const instructions = isRecord(body) && typeof body.instructions === 'string' ? body.instructions.trim() : ''
  if (instructions === '') return { status: 422, payload: { error: 'write_instructions needs the whole document in instructions.' } }
  if (instructions.length > INTERVIEW_INSTRUCTIONS_MAX) {
    return { status: 422, payload: { error: `Keep the instructions under ${INTERVIEW_INSTRUCTIONS_MAX} characters; shorter works better.` } }
  }
  try {
    await write(context, instructions)
  } catch (error: unknown) {
    return { status: 409, payload: { error: error instanceof Error ? error.message : INSTRUCTIONS_CLOSED } }
  }
  return { status: 200, payload: { note: 'Saved. These are your instructions from your next turn on. Now tell the user in a short message what you left out.' } }
}

/**
 * A memory-off persona's `offer_instructions_line`, on the interview's route: the line
 * waits for the turn's result, where the chat shows it as "Add to instructions". It
 * writes nothing; the user makes any edit on the Instructions page.
 */
export function answerInstructionsOffer(
  capabilities: Pick<UserInputCapabilities, 'take'>,
  offer: (context: UserInputContext, line: string) => void,
  capability: string | undefined,
  body: unknown,
): { status: number; payload: { note: string } | { error: string } } {
  let context: UserInputContext
  try {
    context = capabilities.take(capability, 'offer')
  } catch (error: unknown) {
    if (error instanceof InvalidUserInputCapabilityError) return { status: 404, payload: { error: 'Not found.' } }
    return { status: 409, payload: { error: error instanceof Error ? error.message : 'Not offered here.' } }
  }
  const line = isRecord(body) && typeof body.line === 'string' ? body.line.replace(/\s+/g, ' ').trim() : ''
  if (line === '') return { status: 422, payload: { error: 'offer_instructions_line needs the rule in line.' } }
  if (line.length > INSTRUCTIONS_OFFER_MAX) return { status: 422, payload: { error: `Keep the line under ${INSTRUCTIONS_OFFER_MAX} characters.` } }
  offer(context, line)
  return { status: 200, payload: { note: 'Offered. Nothing was written. Now tell the user in one short sentence that with memory off you keep nothing, and that they can add it to your instructions.' } }
}

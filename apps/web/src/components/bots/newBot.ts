import type { BotConfig, BotDraft } from '@manor/contracts'
import { cleanDraft, emptyDraft } from '../../persona'
import { hasModelOn, readOffModels } from '../../runtimeChoices'
import { CATALOG_DRIVERS, MODELS, defaultModel, effortsFor, landingModel } from '../../runtimes'

type Driver = BotDraft['driver']

/**
 * A blank bot on `driver` with that provider's default model, or its first model still
 * on when Settings, Models has the default off, for the short New bot form. Memory starts on: the standing files and the daily log hang on it, and the
 * switch in Bot settings is the way to turn it off.
 */
export function newBotDraft(bots: BotConfig[], preferred: Driver = 'claude'): BotDraft {
  const off = readOffModels()
  // A provider with every model off is skipped for the first one that still has one.
  const driver = hasModelOn(preferred, off) ? preferred : CATALOG_DRIVERS.find((entry) => hasModelOn(entry, off)) ?? preferred
  const model = landingModel(driver, off)
  return { ...emptyDraft(bots), driver, ...(model === undefined ? {} : { model }), memoryScope: true }
}

/**
 * Moves the draft to another provider or model. A provider switch takes that provider's
 * default model, and the effort stays wherever the new model accepts it, else High.
 */
export function withRuntime(draft: BotDraft, driver: Driver, model?: string): BotDraft {
  const { model: _model, ...rest } = draft
  const nextModel = model !== undefined && MODELS[driver].some((option) => option.value === model) ? model : defaultModel(driver)
  const keepsEffort = effortsFor(driver, nextModel).some((option) => option.value === draft.effort)
  return { ...rest, driver, ...(nextModel === undefined ? {} : { model: nextModel }), ...(keepsEffort ? {} : { effort: 'high' }) }
}

/**
 * The instructions a bot starts with until the interview writes its own. The server
 * refuses a bot without instructions, so the form writes these from what it asked.
 */
export function starterInstructions({ name, description, isCos }: Pick<BotDraft, 'name' | 'description' | 'isCos'>): string {
  const job = description.trim()
  return [
    `You are ${name.trim() || 'an assistant'} in this workspace.`,
    job === '' ? null : `You help with this: ${job}`,
    isCos ? 'Every message that is not addressed to someone else comes to you.' : null,
    'Answer directly and completely, in plain language. Say so when you are unsure, and ask one question when a request is unclear.',
  ].filter((line) => line !== null).join(' ')
}

/** What Create sends: the draft with its starter instructions, cleaned for the wire. */
export const draftToCreate = (draft: BotDraft): BotDraft =>
  cleanDraft({ ...draft, character: starterInstructions(draft) })

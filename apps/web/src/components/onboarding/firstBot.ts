import type { AvatarFinish, BotConfig, BotDraft, ConnectAppId, Effort, ProviderConnection } from '@manor/contracts'
import { blobShapeOf, BLOB_SHAPES } from '../../blobShapes'
import { draftOf, PERSONA_COLOR_OPTIONS } from '../../persona'
import { hasModelOn, readOffModels } from '../../runtimeChoices'
import { MODELS, defaultModel, effortsFor, landingModel } from '../../runtimes'
import { draftToCreate, newBotDraft } from '../bots/newBot'

export type Provider = ProviderConnection['provider']

/** Which provider the first bot runs on when several are ready. */
const PREFERENCE: readonly Provider[] = ['claude', 'codex', 'grok', 'antigravity']

/** What routing reads for a first bot whose job the user left blank. */
const CATCH_ALL = 'Takes anything not addressed to someone specific.'

const inState = (connections: readonly ProviderConnection[], state: ProviderConnection['state']): Provider[] =>
  PREFERENCE.filter((provider) => connections.some((row) => row.provider === provider && row.state === state))

/**
 * The providers a new bot can run on right now, in the order they are offered. One
 * that is signed in comes first. One that is installed but did not say whether it is
 * signed in still counts, as it does for the server's own side jobs: its CLI may only
 * have been slow, and refusing it would leave the user with nothing to press.
 */
export const usableProviders = (connections: readonly ProviderConnection[]): Provider[] =>
  // Antigravity has no models to run until its account lists them.
  [...inState(connections, 'ready'), ...inState(connections, 'attention')].filter((provider) => hasModelOn(provider, []))

/** A starting point for the first bot. The words are the user's to change. */
export interface FirstJob {
  id: string
  label: string
  name: string
  text: string
  /** The apps this job is helped by most, offered first in the next step. */
  apps: readonly ConnectAppId[]
}

export const FIRST_JOBS: readonly FirstJob[] = [
  { id: 'assistant', label: 'Assistant', name: 'Nora', apps: ['notion', 'granola'], text: 'Be my main assistant. Take any question, keep track of what is open and help me decide what comes first.' },
  { id: 'week', label: 'Plan my week', name: 'Juno', apps: ['google-calendar', 'todoist'], text: 'Plan my week, keep track of what is still open and warn me when a day gets too full.' },
  { id: 'research', label: 'Research', name: 'Otis', apps: ['notion', 'dropbox'], text: 'Research a question, compare sources and give me a short answer with links.' },
  { id: 'writing', label: 'Writing', name: 'Wilma', apps: ['notion'], text: 'Draft and sharpen my emails, posts and documents in my own voice.' },
  { id: 'meetings', label: 'Meetings', name: 'Bram', apps: ['granola', 'notion'], text: 'Prepare my meetings, sum up what was agreed and follow up on open actions.' },
]

/** A job picked over another one replaces only the words that were still a starting point's own. */
export function withJob(draft: BotDraft, job: FirstJob): BotDraft {
  const own = (typed: string, known: readonly string[]) => typed.trim() !== '' && !known.includes(typed)
  return {
    ...draft,
    name: own(draft.name, FIRST_JOBS.map(({ name }) => name)) ? draft.name : job.name,
    description: own(draft.description, FIRST_JOBS.map(({ text }) => text)) ? draft.description : job.text,
  }
}

/** One line of the first bot's model list. */
export interface FirstModel {
  driver: Provider
  model: string
  label: string
  effort: Effort
  effortLabel: string
  note: string
  /** What a provider starts on. */
  best: boolean
}

const STRONG = 'Strong at most work'
const LIGHT = 'Faster, uses less of your plan'

/** The few worth choosing between on a first day, a provider's start first. The rest is in the bot's settings. */
const PICKS: Partial<Record<Provider, readonly { model: string; effort: Effort; note: string }[]>> = {
  claude: [
    { model: 'claude-opus-5-6', effort: 'medium', note: STRONG },
    { model: 'claude-sonnet-5-6', effort: 'medium', note: LIGHT },
    { model: 'claude-fable-5-2', effort: 'high', note: 'For the hardest work, has its own weekly limit' },
  ],
  codex: [
    { model: 'gpt-6.1-sol', effort: 'medium', note: STRONG },
    { model: 'gpt-6-luna', effort: 'medium', note: LIGHT },
  ],
}

/** What the first bot can run on: the picks still switched on, else what the provider itself starts with. */
export function firstModels(providers: readonly Provider[]): FirstModel[] {
  const off = readOffModels()
  return providers.flatMap((driver) => {
    const label = (model: string) => MODELS[driver].find((option) => option.value === model)?.label
    const picks = (PICKS[driver] ?? []).filter(({ model }) => label(model) !== undefined && !off.includes(model))
    const landing = landingModel(driver, off) ?? defaultModel(driver)
    const offered = picks.length > 0 ? picks : landing === undefined ? [] : [{ model: landing, effort: 'medium' as const, note: 'The default model of your plan' }]
    return offered.map((pick, index) => {
      const efforts = effortsFor(driver, pick.model)
      const effort = efforts.find(({ value }) => value === pick.effort) ?? efforts.at(-1)
      return {
        driver,
        model: pick.model,
        label: label(pick.model) ?? pick.model,
        effort: effort?.value ?? pick.effort,
        effortLabel: effort?.label ?? '',
        note: pick.note,
        best: index === 0,
      }
    })
  })
}

export const withModel = (draft: BotDraft, { driver, model, effort }: FirstModel): BotDraft => {
  const { speed: _speed, ...rest } = draft
  return { ...rest, driver, model, effort }
}

/** The finishes in the order the onboarding offers them: Flat first, the one it starts with. */
export const FIRST_FINISHES: readonly AvatarFinish[] = ['flat', 'clay', 'fluffy', 'glass']

/**
 * The first bot: the short New bot form's draft with a job filled in, plus the one thing
 * a workspace with one bot needs. It takes every unaddressed message.
 */
export function firstBotDraft(provider: Provider, job: FirstJob = FIRST_JOBS[0]!): BotDraft {
  const draft: BotDraft = { ...newBotDraft([], provider), color: PERSONA_COLOR_OPTIONS[0]!.value, avatarFinish: 'flat', isCos: true, name: job.name, description: job.text }
  const start = firstModels([provider])[0]
  return start === undefined ? draft : withModel(draft, start)
}

const another = <T,>(options: readonly T[], worn: (option: T) => boolean): T => {
  const others = options.filter((option) => !worn(option))
  return others[Math.floor(Math.random() * others.length)]!
}

/** Another face: the colour, the shape and the finish all change every time. */
export const shuffled = (draft: BotDraft): BotDraft => ({
  ...draft,
  color: another(PERSONA_COLOR_OPTIONS, ({ value }) => value === draft.color).value,
  avatarShape: another(BLOB_SHAPES, ({ id }) => id === blobShapeOf(draft.name, draft.avatarShape)?.id).id,
  avatarFinish: another(FIRST_FINISHES, (finish) => finish === (draft.avatarFinish ?? 'clay')),
})

/** What Create sends for the first bot: a blank job falls back to the catch-all line. */
export function firstBotToCreate(draft: BotDraft): BotDraft {
  const created = draftToCreate(draft)
  return created.description === '' ? { ...created, description: CATCH_ALL } : created
}

/** The bot this onboarding already made, back in its form. */
export function draftOfFirstBot(bot: BotConfig): BotDraft {
  const draft = draftOf(bot)
  return draft.description === CATCH_ALL ? { ...draft, description: '' } : draft
}

import type { AvatarFinish, BotConfig, BotDraft } from '@manor/contracts'
import { PERSONA_COLOR_OPTIONS, expandHex } from '@manor/client-runtime/persona-colors'

export { PERSONA_COLOR_OPTIONS, personaColorChoices, safeHex } from '@manor/client-runtime/persona-colors'

const FIRST_COLOR = '#8B7EC8'
const PALETTE = PERSONA_COLOR_OPTIONS.map(({ value }) => value)

/** The first colour nobody in the house is wearing, or the next one round the ring. */
export function nextColor(bots: BotConfig[]): string {
  const taken = new Set(bots.map((bot) => bot.color.toLowerCase()))
  const free = PALETTE.find((color) => !taken.has(color.toLowerCase()))
  return free ?? PALETTE[bots.length % PALETTE.length] ?? FIRST_COLOR
}

/**
 * A persona that does not exist yet. No id: that is what makes the save a create,
 * and the server mints the real one.
 */
export const emptyDraft = (bots: BotConfig[]): BotDraft => ({
  name: '',
  color: nextColor(bots),
  character: '',
  driver: 'claude',
  effort: 'high',
  mcpServers: [],
  skillIds: [],
  memoryScope: false,
  description: '',
  role: '',
  isCos: false,
  placement: 'chat',
})

/** An existing persona, opened for editing. Every field the form owns is copied. */
export const draftOf = (bot: BotConfig): BotDraft => ({
  id: bot.id,
  name: bot.name,
  color: bot.color,
  character: bot.character,
  driver: bot.driver,
  model: bot.model,
  effort: bot.effort,
  ...(bot.speed === 'fast' ? { speed: 'fast' as const } : {}),
  mcpServers: bot.mcpServers,
  skillIds: bot.skillIds ?? [],
  mentionAllowlist: [...(bot.mentionAllowlist ?? [])],
  memoryScope: bot.memoryScope,
  description: bot.description,
  role: bot.role,
  isCos: bot.isCos,
  ...(bot.placement === undefined ? {} : { placement: bot.placement }),
  pinned: bot.pinned ?? false,
  railPinned: bot.railPinned ?? false,
  avatar: bot.avatar,
  avatarShape: bot.avatarShape,
  avatarTone: bot.avatarTone,
  avatarFinish: bot.avatarFinish,
})

/**
 * What actually goes on the wire: trimmed, and absent rather than empty. A model
 * of '' is not "no model", it is a model named nothing, and the driver would pass
 * it straight to the CLI.
 */
export function cleanDraft(draft: BotDraft): BotDraft {
  const clean: BotDraft = {
    ...draft,
    name: draft.name.trim(),
    description: draft.description.trim(),
    role: draft.role.trim(),
    character: draft.character.trim(),
    color: expandHex(draft.color.trim()),
  }
  const model = draft.model?.trim() ?? ''
  if (model === '') delete clean.model
  else clean.model = model
  if (draft.avatar === undefined || draft.avatar === '') delete clean.avatar
  // Absent, not empty: '' would be a shape named nothing, and the fallback reads
  // "she has not chosen one" off the field being missing.
  if (draft.avatarShape === undefined || draft.avatarShape === '') delete clean.avatarShape
  if ((draft.mentionAllowlist ?? []).length === 0) delete clean.mentionAllowlist
  if (draft.id === undefined) delete clean.id
  if (draft.speed !== 'fast') delete clean.speed
  return clean
}

/** Who holds the chief-of-staff flag, or nobody. At most one bot ever does. */
export const cosOf = (bots: BotConfig[]): BotConfig | null =>
  bots.find((bot) => bot.isCos) ?? null

export interface CastBot {
  name: string
  color: string
  shape: string
  finish: AvatarFinish
}

/** The bots on the onboarding's stage before the user has one. */
export const CAST: readonly CastBot[] = [
  { name: 'Otis', color: '#52BCCF', shape: 'cloud', finish: 'glass' },
  { name: 'Bram', color: '#E0AF68', shape: 'sun', finish: 'flat' },
  { name: 'Nora', color: '#8B7EC8', shape: 'boxy', finish: 'fluffy' },
  { name: 'Wilma', color: '#EE8E64', shape: 'flower', finish: 'clay' },
  { name: 'Pip', color: '#E183A1', shape: 'heart', finish: 'glass' },
  { name: 'Juno', color: '#9ECE6A', shape: 'ghost', finish: 'flat' },
  { name: 'Moss', color: '#7AA2F7', shape: 'star', finish: 'fluffy' },
]

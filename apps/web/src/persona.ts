import { supportsFastMode, type AgentConfig, type AgentDraft } from '@manor/contracts'
import { PERSONA_COLOR_OPTIONS, expandHex } from '@manor/client-runtime/persona-colors'

export { PERSONA_COLOR_OPTIONS, personaColorChoices, safeHex } from '@manor/client-runtime/persona-colors'

const FIRST_COLOR = '#8B7EC8'
const PALETTE = PERSONA_COLOR_OPTIONS.map(({ value }) => value)

/** The first colour nobody in the house is wearing, or the next one round the ring. */
export function nextColor(agents: AgentConfig[]): string {
  const taken = new Set(agents.map((agent) => agent.color.toLowerCase()))
  const free = PALETTE.find((color) => !taken.has(color.toLowerCase()))
  return free ?? PALETTE[agents.length % PALETTE.length] ?? FIRST_COLOR
}

/**
 * A persona that does not exist yet. No id: that is what makes the save a create,
 * and the server mints the real one.
 */
export const emptyDraft = (agents: AgentConfig[]): AgentDraft => ({
  name: '',
  color: nextColor(agents),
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
export const draftOf = (agent: AgentConfig): AgentDraft => ({
  id: agent.id,
  name: agent.name,
  color: agent.color,
  character: agent.character,
  driver: agent.driver,
  model: agent.model,
  effort: agent.effort,
  ...(agent.speed === 'fast' ? { speed: 'fast' as const } : {}),
  mcpServers: agent.mcpServers,
  skillIds: agent.skillIds ?? [],
  mentionAllowlist: [...(agent.mentionAllowlist ?? [])],
  memoryScope: agent.memoryScope,
  description: agent.description,
  role: agent.role,
  isCos: agent.isCos,
  ...(agent.placement === undefined ? {} : { placement: agent.placement }),
  pinned: agent.pinned ?? false,
  railPinned: agent.railPinned ?? false,
  avatar: agent.avatar,
  avatarShape: agent.avatarShape,
  avatarTone: agent.avatarTone,
  avatarFinish: agent.avatarFinish,
})

/**
 * What actually goes on the wire: trimmed, and absent rather than empty. A model
 * of '' is not "no model", it is a model named nothing, and the driver would pass
 * it straight to the CLI.
 */
export function cleanDraft(draft: AgentDraft): AgentDraft {
  const clean: AgentDraft = {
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

/**
 * The Fast default a runtime can keep. A model without Fast drops it for good, so
 * switching back never revives a checkbox nobody saw ticked.
 */
export const fastFor = (driver: AgentConfig['driver'], model: string | undefined, speed: AgentDraft['speed']) =>
  speed === 'fast' && supportsFastMode(driver, model) ? ('fast' as const) : undefined

/** Who holds the chief-of-staff flag, or nobody. At most one agent ever does. */
export const cosOf = (agents: AgentConfig[]): AgentConfig | null =>
  agents.find((agent) => agent.isCos) ?? null


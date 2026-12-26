import { supportsFastMode, type BotConfig, type BotDraft } from '@manor/contracts'

const BOT_COLOR = /^#[0-9a-fA-F]{6}$/
const AVATAR_PREFIXES = ['data:image/png;base64,', 'data:image/jpeg;base64,', 'data:image/webp;base64,']
const AVATAR_MAX_CHARS = 96_000

type BotDraftCheck = { ok: true; draft: BotDraft } | { ok: false; message: string }

/** Validates and normalises every persona rule before persistence. */
export function checkBotDraft(draft: BotDraft, roster: readonly BotConfig[]): BotDraftCheck {
  const name = draft.name.trim()
  const character = draft.character.trim()
  const role = draft.role.trim()
  const avatar = draft.avatar === undefined || draft.avatar.length === 0 ? undefined : draft.avatar

  if (name.length === 0) return { ok: false, message: 'A bot needs a name.' }
  const taken = roster.some((bot) => bot.id !== draft.id && bot.name.toLowerCase() === name.toLowerCase())
  if (taken) {
    return { ok: false, message: `There is already a bot called ${name}, and @mentions resolve by name.` }
  }
  if (character.length === 0) {
    return { ok: false, message: `${name} needs a character; without one there is only the bare harness wearing a name.` }
  }
  if (!BOT_COLOR.test(draft.color)) {
    return { ok: false, message: `${draft.color} is not a colour Manor can use: give it as six hex digits, like #8B7EC8.` }
  }
  if (avatar !== undefined) {
    if (!AVATAR_PREFIXES.some((prefix) => avatar.startsWith(prefix))) {
      return { ok: false, message: 'A bot picture has to be a PNG, JPEG or WebP data URI.' }
    }
    if (avatar.length > AVATAR_MAX_CHARS) {
      return {
        ok: false,
        message: `That picture is ${avatar.length} characters and Manor accepts at most ${AVATAR_MAX_CHARS}. The roster goes to every client on every change, so a full-size photo would put megabytes on the wire; shrink it first.`,
      }
    }
  }
  if (draft.id !== undefined && !roster.some((bot) => bot.id === draft.id)) {
    return { ok: false, message: `There is no bot to update: ${draft.id} is not on the roster.` }
  }
  const placement = draft.placement ?? roster.find((bot) => bot.id === draft.id)?.placement ?? 'chat'
  if (placement === 'session' && draft.isCos) {
    return { ok: false, message: 'A Session bot cannot be the default bot.' }
  }
  if (draft.speed === 'fast' && !supportsFastMode(draft.driver)) {
    return { ok: false, message: 'Fast mode is not available for this provider and model.' }
  }
  return { ok: true, draft: { ...draft, placement, name, character, role, avatar } }
}

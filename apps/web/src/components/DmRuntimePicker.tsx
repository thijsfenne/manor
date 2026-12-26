import { useRef, useState } from 'react'
import type { BotConfig, BotDraft, ChatOverride } from '@manor/contracts'
import { cleanDraft, draftOf } from '../persona'
import { effectiveDriver, runtimeParts } from '../runtimeChoices'
import { CATALOG_DRIVERS, defaultModel } from '../runtimes'
import { withRuntimePick } from './bots/NewBotFields'
import { ProviderMark } from './ProviderMark'
import { RuntimeSections, SPLIT_PICKER_SHELL, SPLIT_PICKER_WIDTH } from './RuntimeMenu'
import { Popover } from './ui/Popover'
import { useDismiss } from './ui/useDismiss'

const NO_PIN: ChatOverride = {}

/**
 * Whether a DM's top bar names a model: a mock persona reaches none, and a Session
 * persona's old DM is view-only, so neither has a next turn to name.
 */
export const namesDmRuntime = (bot: BotConfig | undefined): bot is BotConfig =>
  bot !== undefined && bot.driver !== 'mock' && bot.placement !== 'session'

/**
 * The model a one-bot DM runs on, at the far end of the desktop top bar, opening the
 * composer's own picker. A DM has no chat pin of its own: a pick saves the bot's
 * setting, so this and Bot settings always show the same value. The label reads the
 * stored bot only, never the pick on its way, so a refused save cannot leave it
 * naming a model nothing runs. A pin left over from before is what the DM runs until a
 * pick replaces it; it goes with the save that pick sends. Auto never runs in a DM,
 * so the label is always a concrete model.
 *
 * Not positioned itself: the card hangs off the top bar's unclipped wrapper, which lets
 * the label's own clip hide it whole in a narrow pane without clipping the card.
 */
export function DmRuntimePicker({ bot, pin = NO_PIN, disabled, onSaveBot, onClearPin }: {
  bot: BotConfig
  pin?: ChatOverride
  disabled: boolean
  onSaveBot: (draft: BotDraft, requestId: string) => boolean
  onClearPin?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [picking, setPicking] = useState(false)
  // A dropped connection closes the card: a pick then could not be sent.
  const open = picking && !disabled
  useDismiss(open, () => setPicking(false), { within: [rootRef], escape: true })
  // A bot saved before models were required runs on its driver's default; say which.
  const voice: BotConfig = { ...bot, model: bot.model ?? defaultModel(bot.driver) }
  const parts = runtimeParts(voice, pin, false)
  // The last pick sent, until the stored bot changes. The menu reads it and the next
  // pick builds on it, so picks made before the first one reads back compose instead of
  // undoing each other; the label above stays on what is stored. A pin it replaced is
  // already on its way out, so the menu no longer reads it either.
  const [sent, setSent] = useState<{ base: BotConfig; draft: BotDraft } | null>(null)
  const pending = sent?.base === bot ? sent.draft : undefined
  // A bot's own runtime has no room for it, so where each provider was lasts as long as the picker.
  const [lastOn, setLastOn] = useState<ChatOverride['lastOn']>()
  const { speed: _speed, ...unsped } = voice
  // Speed from the pick alone: a pick that turned Fast off carries no speed at all.
  const menuVoice: BotConfig = pending === undefined ? voice : { ...unsped, ...pending, id: bot.id }
  const menuPin = pending === undefined ? pin : NO_PIN

  const pick = (next: ChatOverride) => {
    const draft = cleanDraft(withRuntimePick(pending ?? draftOf(voice), next))
    if (!onSaveBot(draft, crypto.randomUUID())) return
    setSent({ base: bot, draft })
    setLastOn(next.lastOn)
    if (Object.keys(pin).length > 0) onClearPin?.()
  }

  return (
    <div ref={rootRef} className="flex">
      <button
        type="button"
        className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-button border-0 px-2 text-meta disabled:cursor-default disabled:opacity-45 ${
          open ? 'bg-icon-fill text-text' : 'bg-transparent text-muted hover:bg-icon-fill hover:text-text'
        }`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Change ${bot.name}'s model, ${parts.model} ${parts.effort}`}
        title={`${bot.name}'s provider, model and reasoning`}
        onClick={() => setPicking((current) => !current)}
      >
        <ProviderMark driver={effectiveDriver(voice, pin)} size={12} />
        <span>{parts.model}</span>
        {parts.effort === '' ? null : <span className="text-dim @max-[520px]/top-bar:hidden">{parts.effort}</span>}
      </button>
      <Popover
        open={open}
        origin="top-right"
        className={`no-drag absolute top-[calc(100%+6px)] right-0 z-20 ${SPLIT_PICKER_SHELL} ${SPLIT_PICKER_WIDTH}`}
        role="menu"
        aria-label={`${bot.name}'s model`}
      >
        <RuntimeSections
          bot={menuVoice}
          override={{ ...menuPin, lastOn: lastOn ?? menuPin.lastOn }}
          allowedDrivers={CATALOG_DRIVERS}
          layout="split"
          allowAuto={false}
          marksDefault={false}
          onChange={pick}
        />
      </Popover>
    </div>
  )
}

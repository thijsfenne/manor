import { useState } from 'react'
import {
  SIDE_CHAT_DEFAULTS,
  SINGLE_CHAT_VOICE,
  driverForModel,
  isAttendedOnly,
  type AgentConfig,
  type ChatOverride,
  type DriverName,
  type Effort,
} from '@manor/contracts'
import { activeEffort, activeModel, effectiveDriver } from '../runtimeChoices'
import { CATALOG_DRIVERS, defaultModel } from '../runtimes'
import { RuntimeMenu } from './RuntimeMenu'

/** A tool-less model on its own is nothing an attended-only provider does. */
const SIDE_DRIVERS = CATALOG_DRIVERS.filter((driver) => !isAttendedOnly(driver))

interface RuntimeDefaults {
  model: string
  effort: Effort
}

/** The provider a model belongs to, falling back the way the server's own resolve does. */
const driverOf = (model: string, defaults: RuntimeDefaults): AgentConfig['driver'] =>
  driverForModel(model) ?? driverForModel(defaults.model) ?? 'claude'

/** A persona-less voice on the defaults, which is what the shared picker marks as Default. */
const voiceOn = (defaults: RuntimeDefaults): AgentConfig => ({
  ...SINGLE_CHAT_VOICE,
  color: '',
  character: '',
  driver: driverOf(defaults.model, defaults),
  model: defaults.model,
  effort: defaults.effort,
  allowedTools: [],
  mcpServers: [],
  memoryScope: false,
  description: '',
  role: '',
  isCos: false,
})

interface SideRuntimeMenuProps {
  model: string
  effort: Effort
  /** True while the panel has no thread yet: there is nothing to write the pick to. */
  disabled: boolean
  /** What the menu marks as Default. The side chat's own unless another tool-less job says otherwise. */
  defaults?: RuntimeDefaults
  /** The providers it offers. A tool-less job keeps the default, without the attended-only ones. */
  allowedDrivers?: readonly DriverName[]
  /** Which way the menu opens; up unless its row sits high on a page. */
  drop?: 'up' | 'down'
  title?: string
  onChange: (model: string, effort: Effort) => void
}

/**
 * What the side chat runs on, in its composer's bottom row, and what the note AI, mail
 * reply drafts, automatic titles and code reviewers run on, in Settings: each is a model with an effort and nothing else.
 *
 * Provider is represented in the shared picker, but remains derived from the chosen
 * model when the side chat stores the result. Speed stays absent because the side-chat
 * runtime has no speed field.
 */
export function SideRuntimeMenu({ model, effort, disabled, defaults = SIDE_CHAT_DEFAULTS, allowedDrivers = SIDE_DRIVERS, drop = 'up', title = 'Provider, model and reasoning for this side chat', onChange }: SideRuntimeMenuProps) {
  const voice = voiceOn(defaults)
  const driver = driverOf(model, defaults)
  // The stored runtime has no room for it, so where each provider was lasts as long as the menu.
  const [lastOn, setLastOn] = useState<ChatOverride['lastOn']>()
  const override: ChatOverride = {
    // Side chats are outside Auto, and absent means on, so the label is told.
    auto: false,
    ...(driver === voice.driver ? {} : { driver }),
    ...(model === defaults.model ? {} : { model }),
    ...(effort === defaults.effort ? {} : { effort }),
    ...(lastOn === undefined ? {} : { lastOn }),
  }

  const select = (next: ChatOverride) => {
    const nextDriver = effectiveDriver(voice, next)
    const nextModel = activeModel(voice, next) ?? defaultModel(nextDriver)
    if (nextModel === undefined) return
    const nextEffort = activeEffort(voice, next)
    setLastOn(next.lastOn)
    if (nextModel !== model || nextEffort !== effort) onChange(nextModel, nextEffort)
  }

  return (
    <RuntimeMenu
      agent={voice}
      override={override}
      disabled={disabled}
      layout="split"
      compact
      allowedDrivers={allowedDrivers}
      allowSpeed={false}
      allowAuto={false}
      drop={drop}
      title={title}
      onChange={select}
    />
  )
}

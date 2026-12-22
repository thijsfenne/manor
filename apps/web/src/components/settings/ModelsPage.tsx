import { useEffect, useRef, useState } from 'react'
import { CHAT_TITLE_DEFAULTS, PROVIDER_NAME, type Effort, type HouseSettings, type ProviderConnection } from '@manor/contracts'
import { CATALOG_DRIVERS, MODELS, everyModelOff } from '../../runtimes'
import type { Notice } from '../../state'
import { useOffModels } from '../../useOffModels'
import { ProviderMark } from '../ProviderMark'
import { SideRuntimeMenu } from '../SideRuntimeMenu'
import { RequestNotice } from '../ui/RequestNotice'
import { Switch } from '../ui/Switch'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout'

/** Why a provider's models cannot answer right now, or nothing when they can. */
function unavailableReason(connection: ProviderConnection | undefined): string | undefined {
  if (connection === undefined) return undefined
  switch (connection.state) {
    case 'ready':
      return undefined
    case 'signing_in':
      return 'Signing in…'
    case 'install':
    case 'installing':
      return 'Not installed'
    case 'sign_in':
      return 'Not signed in'
    case 'limit':
      return 'Limit reached'
    case 'restricted':
      return connection.planEnded ? 'No active subscription' : 'Account restricted'
    case 'attention':
      return connection.message ?? 'Needs attention'
  }
}

/** The settings this page writes. */
type ModelSettings = Pick<HouseSettings, 'disabledModels' | 'chatTitleModel' | 'chatTitleEffort'>

const draftOf = ({ disabledModels, chatTitleModel, chatTitleEffort }: ModelSettings): ModelSettings => ({ disabledModels, chatTitleModel, chatTitleEffort })
const keyOf = (settings: ModelSettings) => JSON.stringify(draftOf(settings))

/**
 * Which models Manor may run, and which one names new chats. An off model leaves every
 * picker, Auto skips it and subagents may not use it; a chat already on one keeps it.
 * Each change applies at once. A provider that cannot answer keeps its rows, muted,
 * with the reason.
 */
export function ModelsPage({ settings, connections, notice, onCheck, onSave, onDismissNotice }: {
  /** Null until the server has sent them; nothing is saved over settings not yet read. */
  settings: HouseSettings | null
  connections: readonly ProviderConnection[]
  notice: Notice | null
  onCheck: () => void
  /** False when the socket was down and nothing left. */
  onSave: (settings: HouseSettings) => boolean
  onDismissNotice: () => void
}) {
  const [draft, setDraft] = useState(settings === null ? null : draftOf(settings))
  const [offline, setOffline] = useState(false)
  // Redraws the page when the Google account's models arrive.
  useOffModels()
  // Saves still on their way back. Their echoes are this page's own changes arriving
  // in order and must not undo a later one; anything else is another window.
  const inFlight = useRef<string[]>([])

  // A login can change outside Manor, so opening the page asks the CLIs again.
  useEffect(() => { onCheck() }, [onCheck])

  useEffect(() => {
    if (settings === null) return
    const key = keyOf(settings)
    const at = inFlight.current.indexOf(key)
    if (at !== -1) {
      inFlight.current = inFlight.current.slice(at + 1)
      return
    }
    setDraft(draftOf(settings))
  }, [settings])

  if (settings === null || draft === null) {
    return (
      <SettingsPage title="Models">
        <p className="late-note m-0 text-label text-dim">Reading the settings…</p>
      </SettingsPage>
    )
  }

  const save = (change: Partial<ModelSettings>) => {
    const next = { ...draft, ...change }
    onDismissNotice()
    inFlight.current = [...inFlight.current, keyOf(next)]
    const sent = onSave({ ...settings, ...next })
    setOffline(!sent)
    // Nothing left, so the control stays where the server has it.
    if (sent) setDraft(next)
    else inFlight.current = inFlight.current.slice(0, -1)
  }

  const off = draft.disabledModels
  const toggle = (model: string, on: boolean) => {
    const next = on ? off.filter((value) => value !== model) : [...off, model]
    if (!everyModelOff(next)) save({ disabledModels: next })
  }

  const titleModel = draft.chatTitleModel ?? CHAT_TITLE_DEFAULTS.model
  const pickTitle = (model: string, effort: Effort) => {
    const following = model === CHAT_TITLE_DEFAULTS.model && effort === CHAT_TITLE_DEFAULTS.effort
    save({ chatTitleModel: following ? null : model, chatTitleEffort: following ? null : effort })
  }

  return (
    <SettingsPage
      title="Models"
      description="An off model leaves every model picker, Auto skips it and subagents may not use it. A chat already on it keeps running."
    >
      <SettingsGroup title="Automatic titles">
        <SettingsRow
          label="Session titles"
          description={off.includes(titleModel)
            ? 'This model is off, so another one names new chats and Sessions.'
            : 'Names new chats and Sessions. Runs without tools.'}
        >
          <SideRuntimeMenu
            model={titleModel}
            effort={draft.chatTitleEffort ?? CHAT_TITLE_DEFAULTS.effort}
            disabled={false}
            defaults={CHAT_TITLE_DEFAULTS}
            drop="down"
            title="Provider, model and reasoning for automatic titles"
            onChange={pickTitle}
          />
        </SettingsRow>
      </SettingsGroup>
      {/* Antigravity has no models to switch until an account lists them. */}
      {CATALOG_DRIVERS.filter((driver) => MODELS[driver].length > 0).map((driver) => {
        const reason = unavailableReason(connections.find((entry) => entry.provider === driver))
        return (
          <SettingsGroup key={driver} title={PROVIDER_NAME[driver]} {...(reason === undefined ? {} : { note: reason })}>
            {MODELS[driver].map((option) => {
              const on = !off.includes(option.value)
              const last = on && everyModelOff([...off, option.value])
              return (
                <SettingsRow
                  key={option.value}
                  label={
                    <span className={`flex items-center gap-2 ${reason === undefined ? '' : 'text-dim'}`}>
                      <ProviderMark driver={driver} size={14} />
                      {option.label}
                    </span>
                  }
                  {...(last ? { description: 'The last model on stays on.' } : {})}
                >
                  <Switch label={option.label} checked={on} disabled={last} onChange={(next) => toggle(option.value, next)} />
                </SettingsRow>
              )
            })}
          </SettingsGroup>
        )
      })}
      {notice !== null ? (
        <RequestNotice notice={notice} onDismiss={onDismissNotice} />
      ) : offline ? (
        <p className="m-0 text-label text-danger" role="status">Nothing was sent, the connection is down. Try again once it is back.</p>
      ) : null}
    </SettingsPage>
  )
}

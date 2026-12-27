import { useRef, useState, type ReactNode } from 'react'
import { MailWatchSettingsSchema, SIDE_CHAT_DEFAULTS, isAttendedOnly, type BotConfig, type HouseSettings, type MailWatchSettings } from '@manor/contracts'
import { cosOf } from '../../persona'
import { activeModel } from '../../runtimeChoices'
import type { Notice } from '../../state'
import { useRequest, type RequestEvents } from '../../useRequest'
import { SideRuntimeMenu } from '../SideRuntimeMenu'
import { formInputClass } from '../ui/FormField'
import { RequestNotice } from '../ui/RequestNotice'
import { Select } from '../ui/Select'
import { Switch } from '../ui/Switch'
import { SaveBar, SettingsGroup, SettingsPage, SettingsRow, useUnsavedGuard } from './SettingsLayout'

/** The mail watch as the form edits it: the sender lists as one address or domain per line. */
interface WatchDraft {
  on: boolean
  description: string
  reportBotId: string
  days: number[]
  from: string
  until: string
  timezone: string
  important: string
  blocked: string
}

const NOBODY = 'none'
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']] as const

const draftOf = (watch: MailWatchSettings): WatchDraft => ({
  on: watch.on,
  description: watch.description,
  reportBotId: watch.reportBotId ?? NOBODY,
  days: [...watch.days].sort(),
  from: watch.from,
  until: watch.until,
  timezone: watch.timezone,
  important: watch.important.join('\n'),
  blocked: watch.blocked.join('\n'),
})

const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter((line) => line !== '')

/** The draft checked with the schema the server saves with, so a refusal reads the same here. */
const watchOf = (draft: WatchDraft) => MailWatchSettingsSchema.safeParse({
  ...draft,
  reportBotId: draft.reportBotId === NOBODY ? null : draft.reportBotId,
  important: lines(draft.important),
  blocked: lines(draft.blocked),
})

const sameDraft = (left: WatchDraft, right: WatchDraft) => JSON.stringify(left) === JSON.stringify(right)

/** A setting whose control needs the full width: the row's label and description above it. */
function WideSetting({ label, description, optional = false, children }: { label: string; description: string; optional?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-baseline gap-2 text-[14px] font-medium text-text">
          {label}
          {optional ? <span className="text-meta font-normal text-dim">optional</span> : null}
        </span>
        <span className="text-label text-muted">{description}</span>
      </div>
      {children}
    </div>
  )
}

/**
 * Settings → Mail. The mail watch on top: "What is important" is the filter itself, the
 * sender lists are its exceptions, and one Save keeps the group. Below it, what writes
 * reply drafts: null keeps following the default bot's own model and effort, so a pick
 * equal to them is saved as null and a later change to the bot carries over.
 */
export function MailPage({ settings, bots, notice, requestEvents, onSave, onDismissNotice, onDirtyChange }: {
  /** Null until the server has sent them. */
  settings: HouseSettings | null
  bots: BotConfig[]
  notice: Notice | null
  requestEvents: RequestEvents
  onSave: (settings: HouseSettings, requestId?: string) => boolean
  onDismissNotice: () => void
  onDirtyChange: (dirty: boolean) => void
}) {
  const request = useRequest(requestEvents)
  // Only the fields changed here, so a filter a bot rewrites meanwhile is shown and never saved over.
  const [edit, setEdit] = useState<Partial<WatchDraft>>({})
  const latestEdit = useRef(edit)
  latestEdit.current = edit
  const [offline, setOffline] = useState(false)
  const saved = settings === null ? null : draftOf(settings.mailWatch)
  const draft = saved === null ? null : { ...saved, ...edit }
  const dirty = draft !== null && saved !== null && !sameDraft(draft, saved)
  useUnsavedGuard(dirty, onDirtyChange)
  const checked = draft === null ? null : watchOf(draft)
  const problem = checked !== null && !checked.success ? checked.error.issues[0]?.message : undefined

  const change = (patch: Partial<WatchDraft>) => {
    if (draft !== null) setEdit((current) => ({ ...current, ...patch }))
  }
  const save = () => {
    if (settings === null || checked === null || !checked.success || !dirty) return
    setOffline(false)
    onDismissNotice()
    const next = { ...settings, mailWatch: checked.data }
    const sent = edit
    // Typing goes on while the save is out, so only what it carried is done.
    const onAck = () => setEdit(Object.fromEntries(Object.entries(latestEdit.current)
      .filter(([field, value]) => value !== sent[field as keyof WatchDraft])))
    if (!request.start((requestId) => onSave(next, requestId), { onAck })) setOffline(true)
  }

  const cos = cosOf(bots)
  const cosModel = cos === null ? undefined : activeModel(cos, {})
  const own = cos === null || cosModel === undefined ? null : { model: cosModel, effort: cos.effort }
  const shown = own ?? SIDE_CHAT_DEFAULTS
  const botOptions = [{ value: NOBODY, label: 'Nobody' }, ...bots.filter((bot) => !isAttendedOnly(bot.driver) || bot.id === draft?.reportBotId).map((bot) => ({ value: bot.id, label: bot.name }))]
  const timeClass = `${formInputClass.replace('w-full', 'w-[64px]')} text-center tabular-nums`

  return (
    <SettingsPage title="Mail" onSaveShortcut={save}>
      <SettingsGroup title="Mail watch">
        <SettingsRow label="Watch new mail" description="Checks the Inbox every minute while Manor runs. New mail is sorted into the tabs, gets a reply draft when it needs one, and a bot tells you about it.">
          <Switch label="Watch new mail" checked={draft?.on ?? false} disabled={draft === null} onChange={(on) => change({ on })} />
        </SettingsRow>
        <WideSetting label="What is important" description="In your own words. Triage labels new mail by this, and the bot below can change it when you tell it something is missing or too noisy.">
          <textarea
            aria-label="What is important"
            className={`${formInputClass} min-h-[92px] resize-y leading-relaxed`}
            value={draft?.description ?? ''}
            disabled={draft === null}
            onChange={(event) => change({ description: event.target.value })}
          />
        </WideSetting>
        <SettingsRow label="Reported by" description="Tells you in its DM about mail that lands in Needs attention, Waiting or FYI.">
          <Select label="Reported by" value={draft?.reportBotId ?? NOBODY} options={botOptions} disabled={draft === null} onChange={(reportBotId) => change({ reportBotId })} />
        </SettingsRow>
        <WideSetting label="Work window" description="Mail that arrives outside it waits, and is reported together when the window opens. Until is the first minute outside it.">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex gap-0.5" role="group" aria-label="Days">
              {DAYS.map(([day, name]) => {
                const pressed = draft?.days.includes(day) ?? false
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={pressed}
                    disabled={draft === null}
                    onClick={() => change({ days: pressed ? (draft?.days ?? []).filter((entry) => entry !== day) : [...draft?.days ?? [], day].sort() })}
                    className={`h-8 w-10 cursor-pointer rounded-lg border-0 text-label [font-family:inherit] ${pressed ? 'bg-surface-2 text-text' : 'bg-transparent text-dim hover:text-muted'}`}
                  >
                    {name}
                  </button>
                )
              })}
            </div>
            <div className="flex items-center gap-2">
              <input aria-label="From" className={timeClass} value={draft?.from ?? ''} disabled={draft === null} onChange={(event) => change({ from: event.target.value.trim() })} />
              <span className="text-label text-dim">until</span>
              <input aria-label="Until" className={timeClass} value={draft?.until ?? ''} disabled={draft === null} onChange={(event) => change({ until: event.target.value.trim() })} />
            </div>
            <input aria-label="Time zone" title="The window follows this zone, not the Mac's clock." className={`${formInputClass.replace('w-full', 'w-[168px]')}`} value={draft?.timezone ?? ''} disabled={draft === null} onChange={(event) => change({ timezone: event.target.value })} />
          </div>
        </WideSetting>
        <WideSetting label="Always important senders" optional description="An exception: mail from these always passes. One address or domain per line.">
          <textarea
            aria-label="Always important senders"
            className={`${formInputClass} min-h-[64px] resize-y leading-relaxed`}
            value={draft?.important ?? ''}
            placeholder="school.example"
            disabled={draft === null}
            onChange={(event) => change({ important: event.target.value })}
          />
        </WideSetting>
        <WideSetting label="Blocked senders" optional description="An exception: mail from these is noise before any model reads it. One address or domain per line.">
          <textarea
            aria-label="Blocked senders"
            className={`${formInputClass} min-h-[64px] resize-y leading-relaxed`}
            value={draft?.blocked ?? ''}
            placeholder="deals@shop.example"
            disabled={draft === null}
            onChange={(event) => change({ blocked: event.target.value })}
          />
        </WideSetting>
        {problem !== undefined && dirty ? <p className="m-0 text-label text-danger" role="status">{problem}</p> : null}
        {notice !== null ? (
          <RequestNotice notice={notice} onDismiss={onDismissNotice} />
        ) : offline ? (
          <p className="m-0 text-label text-danger" role="status">Nothing was sent, the connection is down. Try again once it is back.</p>
        ) : null}
      </SettingsGroup>
      <SettingsGroup title="Replies">
        <SettingsRow label="Reply draft model" description="Writes reply drafts in Mail, in your default bot's voice. Runs without tools.">
          <SideRuntimeMenu
            model={settings?.mailDraftModel ?? shown.model}
            effort={settings?.mailDraftEffort ?? shown.effort}
            disabled={settings === null || own === null}
            defaults={shown}
            drop="down"
            title="Provider, model and reasoning for mail reply drafts"
            onChange={(model, effort) => {
              if (settings === null || own === null) return
              const following = model === own.model && effort === own.effort
              onSave({ ...settings, mailDraftModel: following ? null : model, mailDraftEffort: following ? null : effort })
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      <SaveBar dirty={dirty} pending={request.pending} canSave={problem === undefined} onSave={save} onDiscard={() => setEdit({})} />
    </SettingsPage>
  )
}

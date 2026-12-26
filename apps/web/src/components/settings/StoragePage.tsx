import { useState } from 'react'
import { DEFAULT_HOUSE_SETTINGS, daysToMs, type HouseSettings } from '@manor/contracts'
import type { Notice } from '../../state'
import { useRequest, type RequestEvents } from '../../useRequest'
import { ConfirmModal } from '../Confirm'
import { RequestNotice } from '../ui/RequestNotice'
import { Select } from '../ui/Select'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout'

const OFFLINE = 'Nothing was sent, the connection is down. Try again once it is back.'
const NEVER = 'never'

/** The day counts each row offers. A value saved outside these still shows as itself. */
const CHOICES = {
  autoSettleDays: [1, 2, 3, 7, 14],
  archiveRetentionDays: [3, 7, 10, 14, 30, 60, 90],
  attachmentRetentionDays: [3, 7, 14, 30, 90],
  backupRetentionDays: [7, 14, 30, 90],
} satisfies Partial<Record<keyof HouseSettings, readonly number[]>>

/** The settings this page edits, each counted in days. */
type DaysKey = keyof typeof CHOICES

const dayLabel = (days: number) => (days === 1 ? '1 day' : days % 7 === 0 && days <= 14 ? `${days / 7} ${days === 7 ? 'week' : 'weeks'}` : `${days} days`)

function options(key: DaysKey, current: number | null, never: string | undefined) {
  const days = CHOICES[key].includes(current ?? -1) || current === null ? CHOICES[key] : [...CHOICES[key], current].sort((a, b) => a - b)
  return [
    ...days.map((value) => ({ value: String(value), label: dayLabel(value) })),
    ...(never === undefined ? [] : [{ value: NEVER, label: never }]),
  ]
}

/** How long Manor keeps things before it tidies up. The hourly sweep reads all but the backup window. */
export function StoragePage({ settings, archivedAt, notice, requestEvents, onSave, onDismissNotice }: {
  /** Null until the server's connect message lands; nothing is saved over unread settings. */
  settings: HouseSettings | null
  /** When each archived chat was archived, to say what a shorter window deletes. */
  archivedAt: readonly number[]
  notice: Notice | null
  requestEvents: RequestEvents
  onSave: (settings: HouseSettings, requestId: string) => boolean
  onDismissNotice: () => void
}) {
  const request = useRequest(requestEvents)
  const [problem, setProblem] = useState<string | null>(null)
  // Settings whose shorter archive window would delete chats wait here for a second click.
  const [pending, setPending] = useState<{ next: HouseSettings; count: number } | null>(null)

  if (settings === null) {
    return (
      <SettingsPage title="Storage">
        <p className="late-note m-0 text-label text-dim">Reading the settings…</p>
      </SettingsPage>
    )
  }

  const save = (next: HouseSettings) => {
    setProblem(null)
    onDismissNotice()
    if (!request.start((requestId) => onSave(next, requestId))) setProblem(OFFLINE)
  }

  // Every change goes through here, a picked value and Restore defaults alike, so no
  // path shortens the archive window past existing chats without asking.
  const propose = (next: HouseSettings) => {
    const now = Date.now()
    const count = next.archiveRetentionDays >= settings.archiveRetentionDays
      ? 0
      : archivedAt.filter((at) => now - at >= daysToMs(next.archiveRetentionDays)).length
    if (count > 0) {
      setPending({ next, count })
      return
    }
    setPending(null)
    save(next)
  }

  const restore = (keys: readonly DaysKey[]) => ({
    onRestore: () => propose({ ...settings, ...Object.fromEntries(keys.map((key) => [key, DEFAULT_HOUSE_SETTINGS[key]])) }),
    restoreDisabled: request.pending || keys.every((key) => settings[key] === DEFAULT_HOUSE_SETTINGS[key]),
  })

  const control = (key: DaysKey, label: string, never?: string) => (
    <div className="w-[160px]">
      <Select
        label={label}
        value={settings[key] === null ? NEVER : String(settings[key])}
        disabled={request.pending}
        options={options(key, settings[key], never)}
        onChange={(value) => propose({ ...settings, [key]: value === NEVER ? null : Number(value) })}
      />
    </div>
  )

  return (
    <SettingsPage title="Storage">
      <SettingsGroup title="Chats" {...restore(['autoSettleDays', 'archiveRetentionDays'])}>
        <SettingsRow label="Settle quiet Sessions" description="A Session with no new messages for this long moves to Settled.">
          {control('autoSettleDays', 'Settle quiet Sessions', 'Never')}
        </SettingsRow>
        <SettingsRow label="Delete archived chats" description="An archived chat can be restored until then. After that it is deleted with its worktrees.">
          {control('archiveRetentionDays', 'Delete archived chats')}
        </SettingsRow>
        {pending === null ? null : (
          <ConfirmModal
            title="Shorten how long archived chats stay?"
            confirmLabel="Shorten"
            onConfirm={() => {
              setPending(null)
              save(pending.next)
            }}
            onCancel={() => setPending(null)}
          >
            {`${pending.count === 1 ? '1 archived chat is' : `${pending.count} archived chats are`} older than ${dayLabel(pending.next.archiveRetentionDays)} and will be deleted within the hour.`}
          </ConfirmModal>
        )}
      </SettingsGroup>
      <SettingsGroup title="Files" {...restore(['attachmentRetentionDays', 'backupRetentionDays'])}>
        <SettingsRow label="Keep work files" description="Picture copies agents read, and what a settled Session left in its work folder. Files a message names stay, and so does everything in the chat itself.">
          {control('attachmentRetentionDays', 'Keep work files', 'Keep all')}
        </SettingsRow>
        <SettingsRow label="Keep backups" description="Nightly copies of Manor's database in ~/.manor/backups. The newest full copy, made once a week, always stays.">
          {control('backupRetentionDays', 'Keep backups', 'Keep all')}
        </SettingsRow>
      </SettingsGroup>
      {notice !== null ? <RequestNotice notice={notice} onDismiss={onDismissNotice} /> : null}
      {notice === null && problem !== null ? <p className="m-0 text-label text-danger" role="status">{problem}</p> : null}
    </SettingsPage>
  )
}

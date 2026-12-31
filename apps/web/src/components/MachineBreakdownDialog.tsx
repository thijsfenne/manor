import { AppleIcon, ComputerTerminal01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { useEffect, useState, type ReactNode } from 'react'
import { DriverSchema, type MachineBreakdown, type MachineUser } from '@manor/contracts'
import { machineLoad } from '../machineLoad'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { ProviderMark } from './ProviderMark'
import { IconButton } from './ui/IconButton'

export type BreakdownSort = 'memory' | 'cpu'

/** So many apps by name; the long tail of small ones is one line. */
const APPS_SHOWN = 8

const memoryText = (bytes: number) =>
  bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : `${String(Math.round(bytes / 2 ** 20))} MB`
const cpuText = (percent: number) => (percent > 0 && percent < 1 ? '<1%' : `${String(Math.round(percent))}%`)

/** `others` marks the line that adds the small ones up. */
type RankedUser = MachineUser & { others?: true }

/** The biggest first, and what falls outside `limit` added up as one last line. */
export function ranked(users: readonly MachineUser[], sort: BreakdownSort, limit = Infinity): RankedUser[] {
  const sorted = [...users].sort((a, b) => b[sort] - a[sort] || b.memory - a.memory)
  // A line that stands for one app would only hide its name.
  if (sorted.length <= limit + 1) return sorted
  const rest = sorted.slice(limit)
  return [
    ...sorted.slice(0, limit),
    {
      chatId: null,
      others: true,
      name: `${String(rest.length)} others`,
      memory: rest.reduce((sum, user) => sum + user.memory, 0),
      cpu: rest.reduce((sum, user) => sum + user.cpu, 0),
    },
  ]
}

/** What uses the memory and CPU of the computer the server runs on, per Session or chat and per app. */
export function MachineBreakdownDialog({ sort, onSort, onClose, onOpenChat, chatMark }: {
  sort: BreakdownSort
  onSort: (sort: BreakdownSort) => void
  onClose: () => void
  onOpenChat: (chatId: string) => void
  /** What stands before a chat's name, in a 20px square. */
  chatMark: (chatId: string) => ReactNode
}) {
  const [breakdown, setBreakdown] = useState<MachineBreakdown | null>(null)
  // The first reading is on its way when the dialog opens.
  const [measuring, setMeasuring] = useState(true)
  useEffect(() => machineLoad.watchBreakdown((next) => {
    setBreakdown(next)
    setMeasuring(false)
  }), [])
  const users = breakdown?.users

  return (
    <Modal
      title="Memory and CPU"
      onClose={onClose}
      action={(
        <IconButton
          icon={RefreshIcon}
          label="Refresh"
          // Not `disabled`: that would drop the focus, and Escape with it.
          aria-disabled={measuring}
          className={measuring ? 'opacity-40' : ''}
          onClick={() => { if (!measuring) setMeasuring(machineLoad.askBreakdown()) }}
        />
      )}
    >
      {users === undefined ? (
        <p className="m-0 text-[14px] text-dim">Measuring…</p>
      ) : users === null ? (
        <p className="m-0 text-[14px] text-dim">Manor could not read what is running. It can do this only on a Mac.</p>
      ) : (
        <>
          <UserTable title="Sessions and chats" empty="Nothing running" users={ranked(users.filter((user) => user.chatId !== null), sort)} sort={sort} onSort={onSort} onOpenChat={onOpenChat} chatMark={chatMark} />
          <UserTable title="Apps" empty="Nothing running" users={ranked(users.filter((user) => user.chatId === null), sort, APPS_SHOWN)} sort={sort} onSort={onSort} onOpenChat={onOpenChat} chatMark={chatMark} />
        </>
      )}
    </Modal>
  )
}

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_72px_48px] items-center gap-2 px-2 text-[14px]'

/** An app's own icon, or a glyph for macOS and for a bare program. The line that adds up the rest stands for no one app. */
function AppMark({ user: { name, iconSrc, others } }: { user: RankedUser }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (others === true) return null
  if (iconSrc !== undefined && failed !== iconSrc) {
    return <img src={iconSrc} alt="" width={20} height={20} draggable={false} onError={() => setFailed(iconSrc)} />
  }
  // A provider's command line tool, started outside Manor.
  const driver = DriverSchema.exclude(['mock']).safeParse(name)
  if (driver.success) return <ProviderMark driver={driver.data} size={15} />
  return <Icon icon={name === 'macOS' ? AppleIcon : ComputerTerminal01Icon} size={16} className="text-muted" />
}

function UserTable({ title, empty, users, sort, onSort, onOpenChat, chatMark }: {
  title: string
  empty: string
  users: readonly RankedUser[]
  sort: BreakdownSort
  onSort: (sort: BreakdownSort) => void
  onOpenChat: (chatId: string) => void
  chatMark: (chatId: string) => ReactNode
}) {
  const column = (key: BreakdownSort, label: string, hint: string) => (
    <button
      type="button"
      aria-pressed={sort === key}
      title={hint}
      className={`cursor-pointer border-0 bg-transparent p-0 text-right text-label outline-none hover:text-text focus-visible:text-text ${sort === key ? 'text-text' : 'text-dim'}`}
      onClick={() => onSort(key)}
    >
      {label}
    </button>
  )
  return (
    <section aria-label={title} className="rounded-xl bg-surface-2 px-2 py-3">
      <header className={`${COLUMNS} pb-1.5`}>
        <h3 className="m-0 text-[14px] font-medium text-text">{title}</h3>
        {column('memory', 'Memory', 'Sort by memory. It includes what macOS compressed or moved to disk, so the rows add up to more than the memory in use.')}
        {column('cpu', 'CPU', 'Sort by CPU')}
      </header>
      {users.length === 0 ? <p className="m-0 px-2 py-1 text-[14px] text-dim">{empty}</p> : null}
      {users.map((user) => {
        const { chatId, name, memory, cpu } = user
        const cells = (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden className="grid h-5 w-5 flex-none place-items-center">{chatId === null ? <AppMark user={user} /> : chatMark(chatId)}</span>
              <span className="truncate text-left text-muted">{name}</span>
            </span>
            <span className="text-right whitespace-nowrap text-muted tabular-nums">{memoryText(memory)}</span>
            <span className="text-right text-muted tabular-nums">{cpuText(cpu)}</span>
          </>
        )
        return chatId === null ? (
          <div key={name} className={`${COLUMNS} py-1`}>{cells}</div>
        ) : (
          <button
            key={chatId}
            type="button"
            title={`Open ${name}`}
            className={`${COLUMNS} w-full cursor-pointer rounded-lg border-0 bg-transparent py-1 outline-none hover:bg-line focus-visible:bg-line`}
            onClick={() => onOpenChat(chatId)}
          >
            {cells}
          </button>
        )
      })}
    </section>
  )
}

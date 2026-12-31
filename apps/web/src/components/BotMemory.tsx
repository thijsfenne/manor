import { Brain03Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import type { ServerMessage } from '@manor/contracts'
import { useEffect, useState } from 'react'
import type { RequestEvents } from '../useRequest'
import type { ConnectionStatus } from '../useWorkspace'
import { Markdown } from './Markdown'
import { Button } from './ui/Button'
import { EmptyState } from './ui/EmptyState'
import { IconButton } from './ui/IconButton'
import { SegmentedControl, type SegmentOption } from './ui/SegmentedControl'

type Response = Extract<ServerMessage, { type: 'chat_summary' }>
type Summary = NonNullable<Response['summary']>
export type ChatSummaryLoad =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; summary: Response['summary'] }

export type BotMemoryTab = 'summary' | 'notes'

type Notes = Extract<ServerMessage, { type: 'bot_notes' }>['notes']
export type BotNotesLoad = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; notes: Notes }

const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const when = (value: number): string => DATE_TIME.format(new Date(value))

/** A missing source timestamp stays visible as missing instead of becoming a guessed range. */
export function botMemoryCoverage(summary: Summary): string {
  if (summary.fromAt === null || summary.throughAt === null) return 'Source range unavailable'
  if (summary.fromAt === summary.throughAt) return when(summary.throughAt)
  return `${when(summary.fromAt)} to ${when(summary.throughAt)}`
}

/**
 * The rolling summary Manor seeds a fresh session from, as the server holds it now.
 * DMs and project threads answer; `revision` asks again. `noun` names what failed.
 */
export function useChatSummary(
  chatId: string | undefined,
  status: ConnectionStatus,
  requestEvents: RequestEvents,
  onLoad: ((chatId: string, requestId: string) => boolean) | undefined,
  revision: number,
  noun: string,
): ChatSummaryLoad {
  const [state, setState] = useState<ChatSummaryLoad>({ kind: 'loading' })
  useEffect(() => {
    if (chatId === undefined || onLoad === undefined) return
    if (status !== 'live') {
      setState({ kind: 'error', message: `Connect to Manor to load ${noun}.` })
      return
    }
    setState({ kind: 'loading' })
    const requestId = crypto.randomUUID()
    const timer = window.setTimeout(() => setState({ kind: 'error', message: `Loading ${noun} took too long. Try again.` }), 15_000)
    const unsubscribe = requestEvents.subscribe((response) => {
      if (response.requestId !== requestId) return
      if (response.type === 'chat_summary' && response.chatId === chatId) {
        window.clearTimeout(timer)
        setState({ kind: 'ready', summary: response.summary })
      } else if (response.type === 'notice') {
        window.clearTimeout(timer)
        setState({ kind: 'error', message: response.text })
      }
    })
    if (!onLoad(chatId, requestId)) {
      window.clearTimeout(timer)
      setState({ kind: 'error', message: `Could not load ${noun}. Try again.` })
    }
    return () => { window.clearTimeout(timer); unsubscribe() }
  }, [chatId, status, requestEvents, onLoad, revision, noun])
  return state
}

/** What the summary covers, when it last moved, and the text itself. Read-only by design. */
export function ChatSummaryView({ summary }: { summary: Summary }) {
  return (
    <>
      <dl className="m-0 grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-b border-line px-5 py-4 text-label">
        <dt className="text-dim">Covers</dt>
        <dd
          className="m-0 text-muted tabular-nums"
          title={summary.fromEventId === null
            ? `Through ${summary.throughEventId}`
            : `${summary.fromEventId} through ${summary.throughEventId}`}
        >
          {botMemoryCoverage(summary)}
        </dd>
        <dt className="text-dim">Updated</dt>
        <dd className="m-0 text-muted tabular-nums">
          <time dateTime={new Date(summary.updatedAt).toISOString()}>{when(summary.updatedAt)}</time>
        </dd>
      </dl>
      <article className="px-5 py-5 text-label leading-[1.6] text-text">
        <Markdown text={summary.text} variant="panel" />
      </article>
    </>
  )
}

interface Props {
  /** The bot's DM, whose compacted conversation is the Summary. A bot without one has only Notes. */
  chatId: string | undefined
  name: string
  /** The bot's memory switch. Off means it keeps no notes, and the Notes tab says so. */
  memory: boolean
  notes: BotNotesLoad
  tab: BotMemoryTab
  status: ConnectionStatus
  requestEvents: RequestEvents
  onLoadSummary: ((chatId: string, requestId: string) => boolean) | undefined
  onTab: (tab: BotMemoryTab) => void
  /** Reads the notes file again; the summary asks again by itself. */
  onRefreshNotes: () => void
  /** The page that holds the memory switch. */
  onOpenAccess: () => void
}

/**
 * What a bot carries between turns, read-only by design: the compacted conversation
 * of its DM and its standing notes. The Memory page of Bot settings, in both hosts.
 */
export function BotMemoryView({ chatId, name, memory, notes, tab, status, requestEvents, onLoadSummary, onTab, onRefreshNotes, onOpenAccess }: Props) {
  const [revision, setRevision] = useState(0)
  const state = useChatSummary(chatId, status, requestEvents, onLoadSummary, revision, 'bot memory')
  const hasSummary = chatId !== undefined && onLoadSummary !== undefined
  const view: BotMemoryTab = hasSummary ? tab : 'notes'
  const tabs: readonly SegmentOption<BotMemoryTab>[] = [
    { value: 'summary', label: 'Summary', tabId: 'bot-memory-tab-summary', panelId: 'bot-memory-summary' },
    { value: 'notes', label: 'Notes', tabId: 'bot-memory-tab-notes', panelId: 'bot-memory-notes' },
  ]
  const refresh = () => {
    setRevision((value) => value + 1)
    onRefreshNotes()
  }

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line pr-2 pl-5">
        {hasSummary
          ? <SegmentedControl label="Bot memory view" options={tabs} value={view} onChange={onTab} />
          : <span id="bot-memory-tab-notes" className="text-label font-medium text-muted">Notes</span>}
        <span className="flex-1" />
        <IconButton icon={RefreshIcon} label="Refresh bot memory" onClick={refresh} />
      </div>
      <div
        id={`bot-memory-${view}`}
        role="tabpanel"
        aria-labelledby={`bot-memory-tab-${view}`}
        className="min-h-0 flex-1 overflow-y-auto text-label text-text"
      >
        {view === 'notes' ? <StandingNotes name={name} memory={memory} notes={notes} onOpenAccess={onOpenAccess} /> : (
          <>
            {state.kind === 'loading' ? <p role="status" className="late-note m-0 px-5 py-4 text-dim">Loading bot memory…</p> : null}
            {state.kind === 'error' ? (
              <div role="alert" className="px-5 py-4">
                <p>{state.message}</p>
                <Button variant="secondary" size="compact" onClick={refresh}>Retry</Button>
              </div>
            ) : null}
            {state.kind !== 'ready' ? null : state.summary === null
              ? <EmptyState icon={Brain03Icon} title="No bot memory yet" description="Manor writes a summary here when this conversation gets long." />
              : <ChatSummaryView summary={state.summary} />}
          </>
        )}
      </div>
    </>
  )
}

/** The notes file as the bot's next turn gets it, or the honest reason there is none. */
function StandingNotes({ name, memory, notes, onOpenAccess }: { name: string; memory: boolean; notes: BotNotesLoad; onOpenAccess: () => void }) {
  if (!memory) {
    return <EmptyState icon={Brain03Icon} title="Memory is off" description={`${name} keeps no notes. Turn memory on under Access, or put lasting rules in the instructions.`} action={{ label: 'Open Access', onClick: onOpenAccess }} />
  }
  if (notes.kind === 'loading') return <p role="status" className="late-note m-0 px-5 py-4 text-dim">Loading notes…</p>
  if (notes.kind === 'error') return <p role="alert" className="m-0 px-5 py-4 text-danger">{notes.message}</p>
  if (notes.notes === undefined || notes.notes.content.trim() === '') {
    return <EmptyState icon={Brain03Icon} title="No notes yet" description={`When you tell ${name} how you want it to work, it writes that here.`} />
  }
  return (
    <section aria-label="Standing notes">
      <dl className="m-0 grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-b border-line px-5 py-4 text-label">
        <dt className="text-dim">Notes</dt>
        <dd className="m-0 truncate text-muted" title={notes.notes.path}>{notes.notes.path}</dd>
      </dl>
      <article className="px-5 py-5 text-label leading-[1.6] text-text">
        <Markdown text={notes.notes.content} variant="panel" />
      </article>
    </section>
  )
}

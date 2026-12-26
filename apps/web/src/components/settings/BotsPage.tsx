import { ArrowUpRight01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import type { BotConfig, BotDraft, Chat } from '@manor/contracts'
import { useLayoutEffect, useRef, useState } from 'react'
import { cleanDraft, cosOf, draftOf } from '../../persona'
import { useRequest, type RequestEvents } from '../../useRequest'
import { BotSettings, type BotSettingsProps } from '../bots/BotSettings'
import { Avatar } from '../Avatar'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { Select } from '../ui/Select'
import { SelectionMarker } from '../ui/SelectionMarker'
import { SettingsRow } from './SettingsLayout'

const OFFLINE = 'Nothing was sent, the connection is down. Try again once it is back.'
const ROW_MARKER = 'settings-bot-row'
/** The list's sticky top (top-6) plus the page's bottom padding (pb-10), the room it needs besides itself. */
const LIST_ROOM = 24 + 40

/** One list, placement as its subheaders: Session bots first, chat bots below. */
const listOrder = (bots: readonly BotConfig[]) => [
  ...bots.filter((bot) => bot.placement === 'session'),
  ...bots.filter((bot) => bot.placement !== 'session'),
]

/** The DM a bot's settings dock in. A Session bot has none, nor does a bot never talked to. */
export const dmOf = (chats: readonly Chat[], bot: BotConfig) => bot.placement === 'session'
  ? undefined
  : chats.find((chat) => chat.kind === 'dm' && chat.memberIds[0] === bot.id)

/** The bot that takes unaddressed messages, the same flag as the Default bot switch in the bot's settings. */
function DefaultBotRow({ bots, requestEvents, onSaveBot }: {
  bots: BotConfig[]
  requestEvents: RequestEvents
  onSaveBot: (draft: BotDraft, requestId: string) => boolean
}) {
  const request = useRequest(requestEvents)
  const [problem, setProblem] = useState<string | null>(null)
  const holder = cosOf(bots)
  // The server seats only these as chief: Session bots never are.
  const eligible = bots.filter((bot) => bot.placement !== 'session')

  const pick = (botId: string) => {
    setProblem(null)
    // Choosing nobody takes the flag off whoever holds it; choosing someone gives it
    // to her, and the server takes it from the previous holder in the same write.
    const target = botId === '' ? holder : bots.find((bot) => bot.id === botId)
    if (target === null || target === undefined) return
    const draft = cleanDraft({ ...draftOf(target), isCos: botId !== '' })
    const sent = request.start((requestId) => onSaveBot(draft, requestId), {
      noticeInPlace: true,
      onNotice: (notice) => setProblem(notice.text),
    })
    if (!sent) setProblem(OFFLINE)
  }

  return (
    <SettingsRow
      label="Default bot"
      description={problem === null ? 'Answers messages in a shared room that mention nobody, and delegates from there.' : <span className="text-danger" role="status">{problem}</span>}
    >
      <div className="w-[200px]">
        <Select
          label="Default bot"
          value={holder?.id ?? ''}
          disabled={request.pending}
          options={[
            { value: '', label: 'Nobody' },
            ...eligible.map((bot) => ({ value: bot.id, label: bot.name })),
          ]}
          onChange={pick}
        />
      </div>
    </SettingsRow>
  )
}

interface BotsPageProps extends Omit<BotSettingsProps, 'bot' | 'onClose'> {
  /** From the Settings location: an id, or nothing for the first bot edited here. */
  botId: string | undefined
  chats: readonly Chat[]
  onSelect: (botId: string) => void
  /** Leaves Settings for the bot's DM, its settings open there. */
  onOpenDm: (botId: string) => void
  /** Opens the short New bot form over the workspace. */
  onNewBot: () => void
}

/**
 * Every bot in one list. A bot with a DM opens its settings there; the others,
 * Session bots first among them, open the same Bot settings beside the list.
 */
export function BotsPage({ botId, chats, onSelect, onOpenDm, onNewBot, ...settings }: BotsPageProps) {
  const ordered = listOrder(settings.bots)
  const editedHere = ordered.filter((bot) => dmOf(chats, bot) === undefined)
  const selected = editedHere.find((bot) => bot.id === botId) ?? editedHere[0]
  // The list stays in view while the editor scrolls, but only while it fits the window:
  // a taller list scrolls with the page, or its foot could never be reached.
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLElement>(null)
  const [listFits, setListFits] = useState(true)
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const list = listRef.current
    if (scroller === null || list === null) return
    const observer = new ResizeObserver(() => setListFits(list.offsetHeight + LIST_ROOM <= scroller.clientHeight))
    observer.observe(scroller)
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  const row = (bot: BotConfig) => {
    const inDm = dmOf(chats, bot) !== undefined
    const current = selected?.id === bot.id
    return (
      <button
        key={bot.id}
        type="button"
        aria-current={current ? 'true' : undefined}
        title={inDm ? `Opens ${bot.name}'s settings in the DM` : undefined}
        className={`relative flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary ${
          current ? 'text-text' : 'text-muted hover:bg-surface-2 hover:text-text'
        }`}
        onClick={() => (inDm ? onOpenDm(bot.id) : onSelect(bot.id))}
      >
        {current ? <SelectionMarker layoutId={ROW_MARKER} className="rounded-lg" /> : null}
        <span className="relative flex flex-none">
          <Avatar name={bot.name} color={bot.color} src={bot.avatar} shape={bot.avatarShape} tone={bot.avatarTone} finish={bot.avatarFinish} size={24} />
        </span>
        <span className="relative min-w-0 flex-1 truncate text-[14px]">{bot.name}</span>
        {bot.isCos ? <span className="relative flex-none text-meta text-dim">Default bot</span> : null}
        {inDm ? <Icon icon={ArrowUpRight01Icon} size={14} className="relative flex-none text-dim" /> : null}
      </button>
    )
  }

  const group = (title: string, members: BotConfig[]) =>
    members.length === 0 ? null : (
      <div role="group" aria-label={title} className="pt-3 first:pt-0">
        <h3 className="m-0 px-2.5 pb-1 text-meta font-medium text-dim">{title}</h3>
        {members.map(row)}
      </div>
    )

  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-page">
        <header className="flex items-end justify-between gap-6 px-8 pt-10 pb-6 @max-[560px]:px-5 @max-[560px]:pt-7">
          <h1 className="m-0 min-w-0 font-display text-[24px] leading-tight font-semibold tracking-[-0.02em]">Bots</h1>
          <Button variant="primary" className="inline-flex flex-none items-center gap-2" onClick={onNewBot}>
            <Icon icon={PlusSignIcon} size={14} />
            New bot
          </Button>
        </header>

        <div className="mx-8 mb-6 border-b border-line @max-[560px]:mx-5">
          <DefaultBotRow bots={settings.bots} requestEvents={settings.requestEvents} onSaveBot={settings.onSaveBot} />
        </div>

        <div className="grid grid-cols-[minmax(0,264px)_minmax(0,1fr)] gap-6 px-6 pb-10 @max-[720px]:grid-cols-1">
          <nav ref={listRef} aria-label="Bots list" className={`self-start ${listFits ? '@min-[720px]:sticky @min-[720px]:top-6' : ''}`}>
            {group('Session bots', ordered.filter((bot) => bot.placement === 'session'))}
            {group('Chat bots', ordered.filter((bot) => bot.placement !== 'session'))}
          </nav>

          {selected === undefined ? (
            <p className="m-0 px-2 text-[14px] text-muted">Every bot here has a DM. Pick one to open its settings there.</p>
          ) : (
            <section
              aria-label="Bot settings"
              // No card: the editor is the page's own content here, as wide as the page has room.
              // No height either, so the editor grows and the page is the one scroll.
              className="flex min-h-[480px] w-full flex-col"
            >
              {/* Keyed on the bot so another bot never shows this one's draft or page. */}
              <BotSettings key={selected.id} bot={selected} {...settings} />
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

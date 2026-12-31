import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AlertCircleIcon, ArrowUp02Icon, ArrowUpRight01Icon, Camera01Icon, Cancel01Icon, LoaderCircleIcon } from '@hugeicons/core-free-icons'
import type { AvatarFinish, DesktopQuickAskBridge, DictationLanguage, DictationModelId, QuickAskBot, QuickAskLast, QuickAskOpening, QuickAskPicture } from '@manor/contracts'
import { Avatar } from '../components/Avatar'
import { ComposerDictation } from '../components/ComposerDictation'
import { Icon } from '../components/Icon'
import { Button } from '../components/ui/Button'
import { IconButton } from '../components/ui/IconButton'
import { IconSwap } from '../components/ui/IconSwap'
import { Menu, MenuItem, useMenu } from '../components/ui/Menu'
import { desktopDictation, desktopQuickAsk } from '../desktopBrowser'
import { insertDictation } from '../dictation/insert'
import { useStableCallback } from '../useStableCallback'
import { AnswerText } from './AnswerText'
import { QuickAskConnection } from './connection'
import { applyStoredLook } from './look'
import { AreaSelection, PicturePreview, WindowOutline } from './overlays'
import { NoticeRow, PictureRow, Thumbnail } from './PictureRow'
import { usePanelPlace, useReach } from './usePanelPlace'
import { useQuickAsk, type Turn } from './useQuickAsk'
import { agoInWords, failureLine, placeholder, TOO_LONG } from './words'

const ROUND = 'h-8 w-8 flex-none rounded-full'
/** A reader this close to the end is following the answer; one further up is reading back. */
const FOLLOWING = 40

const connection = new QuickAskConnection()

/** The page of the quick ask window. It stays loaded, and shows nothing until the shortcut opens it. */
export function QuickAskPage() {
  const [bridge] = useState(desktopQuickAsk)
  const [opened, setOpened] = useState<{ number: number; opening: QuickAskOpening } | null>(null)
  const count = useRef(0)
  useEffect(() => bridge?.onOpen((opening) => {
    applyStoredLook()
    connection.hello()
    count.current += 1
    setOpened({ number: count.current, opening })
  }), [bridge])
  if (bridge === undefined || opened === null) return null
  return <Panel key={opened.number} bridge={bridge} opening={opened.opening} onDone={() => setOpened(null)} />
}

function Panel({ bridge, opening, onDone }: { bridge: DesktopQuickAskBridge; opening: QuickAskOpening; onDone: () => void }) {
  const ask = useQuickAsk({ opening, bridge, connection, onDone })
  const { bot, turns, busy, failed, attached, notice } = ask
  const name = bot?.name ?? 'Manor'
  const [preview, setPreview] = useState<QuickAskPicture | null>(null)
  const [selecting, setSelecting] = useState<'dragging' | 'taking' | null>(null)
  const [dictating, setDictating] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const { bottom, moved, handle } = usePanelPlace(panel)
  useReach(bridge, preview !== null || selecting !== null)
  const started = turns.length > 0
  const toField = () => field.current?.focus()

  // The first of these claims Escape before an open menu or a dictation can; the second
  // closes the window only when nothing else wanted the press.
  const stepBack = useStableCallback((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || (preview === null && selecting === null)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    setPreview(null)
    if (selecting === 'dragging') setSelecting(null)
  })
  const leave = useStableCallback((event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) ask.close()
  })
  useEffect(() => {
    window.addEventListener('keydown', stepBack, true)
    window.addEventListener('keydown', leave)
    window.addEventListener('focus', toField)
    return () => {
      window.removeEventListener('keydown', stepBack, true)
      window.removeEventListener('keydown', leave)
      window.removeEventListener('focus', toField)
    }
  }, [stepBack, leave])
  const left = useStableCallback((reason: 'shortcut' | 'elsewhere') => {
    if (reason === 'shortcut' || (ask.empty && !dictating && preview === null && selecting === null)) ask.close()
  })
  useEffect(() => bridge.onLeave(left), [bridge, left])
  // Ready to type at the start, after an answer, and once the area is chosen.
  useEffect(() => { if (!busy && selecting === null) toField() }, [busy, failed, selecting])

  const [dictation] = useState(desktopDictation)
  const heard = ask.dictation
  const insert = (text: string) => {
    const next = insertDictation(ask.draft, field.current?.selectionStart ?? null, text)
    ask.setDraft(next.text)
    requestAnimationFrame(() => {
      toField()
      field.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  return (
    <>
      {attached?.bounds !== undefined && selecting === null && !ask.leaving ? <WindowOutline bounds={attached.bounds} /> : null}
      <div
        ref={panel}
        data-reach
        role="region"
        aria-label="Quick ask"
        className="fixed left-1/2 w-[min(540px,calc(100%-32px))] text-[15px] leading-normal tracking-[-0.011em] text-text"
        style={{ bottom, transform: `translate(calc(-50% + ${moved.x}px), ${moved.y}px)`, ...(preview === null && selecting === null ? {} : { opacity: 0 }) }}
      >
        <div className="quick-ask-panel rounded-composer border border-composer-line bg-composer shadow-composer" {...(ask.leaving ? { 'data-leaving': '' } : {})}>
          {started ? (
            <>
              <header className="flex cursor-grab touch-none items-center gap-2 pt-3 pr-3 pl-4 text-card font-medium select-none active:cursor-grabbing" {...handle}>
                {bot === undefined ? null : <BotFace bot={bot} size={24} working={busy} />}
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {busy || failed !== null ? null : (
                  <Button size="compact" variant="ghost" className="flex items-center gap-1.5" disabled={ask.saving} title={`Adds this conversation and its picture to ${name}'s DM`} onClick={ask.continueInManor}>
                    Continue in Manor
                    <Icon icon={ArrowUpRight01Icon} size={14} />
                  </Button>
                )}
                <IconButton icon={Cancel01Icon} size={28} label="Close" title="Close (Esc)" className="rounded-full" onClick={ask.close} />
              </header>
              <Talk turns={turns} busy={busy} onPreview={setPreview} />
            </>
          ) : ask.last === null ? null : (
            <LastRow last={ask.last} bot={ask.bots.find(({ id }) => id === ask.last?.botId)} onShow={ask.reopen} />
          )}
          {ask.saveError === null && !ask.tooLong ? null : (
            <p className="mx-4 mt-2 mb-0 text-label text-danger" role="alert">{ask.tooLong ? TOO_LONG : ask.saveError}</p>
          )}
          {failed !== null ? (
            <div className="flex items-center gap-2.5 p-3 pl-4" role="alert">
              <Icon icon={AlertCircleIcon} size={18} className="flex-none text-danger" />
              <div className="min-w-0 flex-1">
                <span className="block text-card font-medium">{name} didn't get your question</span>
                <span className="block text-meta text-muted">{failureLine(failed.error ?? '', failed.attached !== undefined)}</span>
              </div>
              <Button size="compact" autoFocus onClick={ask.retry}>Try again</Button>
            </div>
          ) : (
            <>
              {attached !== null ? (
                <PictureRow
                  picture={attached.picture}
                  bot={name}
                  onPreview={() => setPreview(attached.picture)}
                  onKind={(kind) => {
                    if (kind === 'area') setSelecting('dragging')
                    else void ask.takePicture(kind).then(toField)
                  }}
                  onRemove={() => {
                    ask.removePicture()
                    toField()
                  }}
                />
              ) : notice !== null ? <NoticeRow notice={notice} asked={ask.askedPermission} onOpenSettings={ask.openPermission} /> : null}
              <div className="flex items-end gap-2 p-3">
                {started || bot === undefined ? null : (
                  <BotButton bot={bot} bots={ask.bots} onPick={(id) => {
                    ask.pickBot(id)
                    toField()
                  }} />
                )}
                {attached !== null || busy || notice?.kind === 'no-permission' || notice?.kind === 'protected' ? null : (
                  <IconButton icon={Camera01Icon} iconSize={18} label="Add a new picture of the window" title="Add a picture of this window" className="rounded-full" onClick={() => void ask.addPicture().then(toField)} />
                )}
                <textarea
                  ref={field}
                  rows={1}
                  autoFocus
                  value={ask.draft}
                  aria-label={`Ask ${name}`}
                  placeholder={placeholder({ bot: name, over: attached?.picture.over ?? null, followUp: started, listening: dictating })}
                  className="max-h-[120px] min-h-8 min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-[5px] text-[15px] leading-[22px] text-text outline-none [field-sizing:content] placeholder:text-dim"
                  onChange={(event) => ask.setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    if (!dictating) ask.submit()
                  }}
                />
                {dictation === undefined || heard === null || busy ? null : (
                  <ComposerDictation
                    bridge={dictation}
                    settings={{ dictationModel: heard.model as DictationModelId, dictationLanguage: heard.language as DictationLanguage, dictationMicrophone: heard.microphone }}
                    controlSize={ROUND}
                    dense={false}
                    onInsert={insert}
                    onActive={setDictating}
                    settingsLink={false}
                  />
                )}
                <button
                  type="button"
                  className={`grid cursor-pointer place-items-center border-0 bg-text text-bg disabled:cursor-default disabled:opacity-[0.3] ${ROUND}`}
                  title={busy ? 'Stop' : 'Send (Enter)'}
                  aria-label={busy ? 'Stop' : 'Send'}
                  disabled={!busy && (ask.draft.trim() === '' || ask.tooLong || dictating || bot === undefined)}
                  onClick={busy ? ask.stop : ask.submit}
                >
                  <IconSwap swapKey={busy ? 'stop' : 'send'}>
                    {busy ? <span aria-hidden="true" className="h-[11px] w-[11px] rounded-xs bg-bg" /> : <Icon icon={ArrowUp02Icon} size={18} strokeWidth={2} />}
                  </IconSwap>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {preview === null ? null : <PicturePreview picture={preview} onClose={() => setPreview(null)} />}
      {selecting === 'dragging' ? (
        <AreaSelection onArea={(area) => {
          setSelecting('taking')
          void ask.takePicture('area', area).then(() => setSelecting(null))
        }} />
      ) : null}
    </>
  )
}

function BotFace({ bot, size, working = false }: { bot: QuickAskBot; size: number; working?: boolean }) {
  return (
    <Avatar
      name={bot.name} color={bot.color} size={size} working={working}
      {...(bot.avatar === undefined ? {} : { src: bot.avatar })}
      {...(bot.avatarShape === undefined ? {} : { shape: bot.avatarShape })}
      {...(bot.avatarTone === undefined ? {} : { tone: bot.avatarTone })}
      {...(bot.avatarFinish === undefined ? {} : { finish: bot.avatarFinish as AvatarFinish })}
    />
  )
}

function BotButton({ bot, bots, onPick }: { bot: QuickAskBot; bots: readonly QuickAskBot[]; onPick: (botId: string) => void }) {
  const [menu, trigger] = useMenu({ maxHeight: 360, minHeight: 160, minWidth: 230, align: 'start' })
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`grid cursor-pointer place-items-center border-0 bg-transparent p-0 hover:bg-user-bg ${ROUND}`}
        title={`${bot.name} answers`}
        aria-label={`Answered by ${bot.name}. Change bot`}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
      >
        <BotFace bot={bot} size={24} />
      </button>
      <Menu menu={menu} label="Who answers" origin="bottom-left">
        {bots.map((one) => (
          <MenuItem key={one.id} role="menuitemradio" checked={one.id === bot.id} onClick={() => {
            menu.close(false)
            onPick(one.id)
          }}>
            <span className="flex items-center gap-2">
              <BotFace bot={one} size={20} />
              <span className="flex-none">{one.name}</span>
              <span className="min-w-0 truncate text-muted">{one.role}</span>
            </span>
          </MenuItem>
        ))}
      </Menu>
    </>
  )
}

/** The conversation the server still holds, until its ten minutes are over. */
function LastRow({ last, bot, onShow }: { last: QuickAskLast; bot: QuickAskBot | undefined; onShow: () => void }) {
  return (
    <div className="mx-3 mt-3 flex items-center gap-2.5 border-b border-line pb-3">
      {bot === undefined ? null : <BotFace bot={bot} size={24} />}
      <div className="min-w-0 flex-1">
        <span className="block truncate text-card font-medium">{last.question}</span>
        <span className="block text-meta text-muted">{agoInWords(last.closedAt, Date.now())}</span>
      </div>
      <Button size="compact" onClick={onShow}>Show answer</Button>
    </div>
  )
}

function Talk({ turns, busy, onPreview }: { turns: readonly Turn[]; busy: boolean; onPreview: (picture: QuickAskPicture) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const asked = turns.at(-1)?.askId
  useLayoutEffect(() => { following.current = true }, [asked])
  useLayoutEffect(() => {
    if (following.current && box.current !== null) box.current.scrollTop = box.current.scrollHeight
  }, [turns])
  return (
    <div
      ref={box}
      className="flex max-h-[min(380px,48vh)] flex-col gap-3.5 overflow-y-auto px-4 pt-3.5 pb-1"
      aria-live="polite"
      aria-busy={busy}
      onScroll={({ currentTarget: at }) => { following.current = at.scrollHeight - at.scrollTop - at.clientHeight < FOLLOWING }}
    >
      {turns.map((turn) => {
        const { attached } = turn
        return (
          <div key={turn.askId} className="contents">
            <div className="flex max-w-[85%] items-center gap-2 self-end rounded-2xl bg-user-bg px-3 py-2">
              {attached === undefined ? null : (
                <Thumbnail picture={attached.picture} label="Show the picture that was sent" className="h-[30px] w-11 rounded-sm" onClick={() => onPreview(attached.picture)} />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{turn.text}</span>
            </div>
            {turn.answer !== '' && turn.status !== 'failed' ? <AnswerText text={turn.answer} /> : turn.status === 'writing' ? (
              <div className="flex items-center gap-2 text-card text-muted">
                <span className="motion-safe:animate-spin-calm"><Icon icon={LoaderCircleIcon} size={16} className="block" /></span>
                {attached === undefined ? 'Thinking…' : 'Looking at the picture…'}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

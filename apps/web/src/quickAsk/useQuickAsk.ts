import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { QUICK_ASK_TEXT_MAX, type DesktopQuickAskBridge, type QuickAskBot, type QuickAskOpening, type QuickAskOver, type QuickAskPicture, type QuickAskRect, type QuickAskShot } from '@manor/contracts'
import { prefersReducedMotion } from '../motion'
import { useStableCallback } from '../useStableCallback'
import type { QuickAskConnection } from './connection'
import { OFFLINE } from './words'

/** The panel's way out in quickAsk.css. */
const LEAVE_MS = 160
/** How often a missing permission is looked at again once System Settings was opened for it. */
const PERMISSION_MS = 1_500

export interface Attached { picture: QuickAskPicture; bounds?: QuickAskRect }

export interface Turn {
  askId: string
  text: string
  attached?: Attached
  answer: string
  status: 'writing' | 'done' | 'failed'
  error?: string
  /** The server no longer holds the conversation, so asking again starts a new one. */
  gone?: boolean
}

/** Why there is no picture, where the user did not take it away. */
export type Notice = { kind: 'protected'; app: string } | { kind: 'no-permission' } | { kind: 'failed' }

const attachedOf = (shot: QuickAskShot): Attached | null =>
  shot.state === 'picture' ? { picture: shot.picture, ...(shot.bounds === undefined ? {} : { bounds: shot.bounds }) } : null

const noticeOf = (shot: QuickAskShot): Notice | null =>
  shot.state === 'protected' ? { kind: 'protected', app: shot.app }
    : shot.state === 'no-permission' || shot.state === 'failed' ? { kind: shot.state }
      : null

const answered = (turns: readonly Turn[]) => turns.filter((turn) => turn.status === 'done')

/**
 * One opening of the quick ask window, from the shortcut to its close. The component that
 * uses it is keyed by the opening, so nothing of a question outlives the window it was
 * asked in; what "Show answer" brings back comes from the server.
 */
export function useQuickAsk({ opening, bridge, connection, onDone }: {
  opening: QuickAskOpening
  bridge: DesktopQuickAskBridge
  connection: QuickAskConnection
  /** The window is gone, so this opening's state can go too. */
  onDone: () => void
}) {
  const { online, house, last } = useSyncExternalStore(connection.subscribe, connection.getState)
  const [conversationId, setConversationId] = useState(() => crypto.randomUUID() as string)
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [attached, setAttached] = useState(() => attachedOf(opening.shot))
  const [notice, setNotice] = useState(() => noticeOf(opening.shot))
  const [askedPermission, setAskedPermission] = useState(false)
  const [picked, setPicked] = useState(opening.botId)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  // Read inside listeners, where a state value of the render they were made in is stale.
  const live = useRef(turns)
  const show = (next: Turn[]) => {
    live.current = next
    setTurns(next)
  }

  const bots = house?.bots ?? []
  const bot: QuickAskBot | undefined = bots.find(({ id }) => id === picked) ?? bots.find(({ isDefault }) => isDefault) ?? bots[0]
  const current = turns.at(-1)
  const busy = current?.status === 'writing'
  const failed = current?.status === 'failed' ? current : null
  const tooLong = draft.trim().length > QUICK_ASK_TEXT_MAX

  const patch = (askId: string, change: Partial<Turn>) =>
    show(live.current.map((turn) => (turn.askId === askId ? { ...turn, ...change } : turn)))

  const ask = (text: string, picture: Attached | null, before: Turn[], conversation: string) => {
    const askId = crypto.randomUUID()
    const sent = bot !== undefined && connection.send({
      type: 'ask', conversationId: conversation, askId, botId: bot.id, text, followUp: before.length > 0,
      ...(picture === null ? {} : { picture: picture.picture }),
    })
    show([...before, {
      askId, text, answer: '', status: sent ? 'writing' : 'failed',
      ...(sent ? {} : { error: OFFLINE }), ...(picture === null ? {} : { attached: picture }),
    }])
  }

  const submit = () => {
    const text = draft.trim()
    if (text === '' || tooLong || busy || failed !== null) return
    ask(text, attached, answered(turns), conversationId)
    setDraft('')
    setAttached(null)
    setNotice(null)
  }

  const retry = () => {
    if (failed === null) return
    const fresh = failed.gone === true
    const conversation = fresh ? crypto.randomUUID() : conversationId
    if (fresh) setConversationId(conversation)
    ask(failed.text, failed.attached ?? null, fresh ? [] : answered(turns), conversation)
  }

  const stop = () => {
    if (current === undefined || !busy) return
    connection.send({ type: 'stop', askId: current.askId })
    show(turns.slice(0, -1))
    setDraft(current.text)
    setAttached(current.attached ?? null)
  }

  const takeShot = (shot: QuickAskShot) => {
    setNotice(noticeOf(shot))
    setAttached(attachedOf(shot))
  }
  const refused: QuickAskShot = { state: 'failed', message: '' }
  const takePicture = async (kind: QuickAskOver['kind'], area?: QuickAskRect) => {
    takeShot(await bridge.takePicture(kind, area).catch(() => refused))
  }
  /** The camera button: the window in front, or the screen where no window is open. */
  const addPicture = async () => {
    const shot = await bridge.takePicture('window').catch(() => refused)
    takeShot(shot.state === 'none' ? await bridge.takePicture('screen').catch(() => refused) : shot)
  }

  const openPermission = () => {
    setAskedPermission(true)
    void bridge.openScreenPermission().catch(() => undefined)
  }
  const waiting = askedPermission && notice?.kind === 'no-permission'
  const lookAgain = useStableCallback(async () => {
    const shot = await bridge.takePicture('window').catch(() => refused)
    if (shot.state !== 'no-permission' && live.current.length === 0) takeShot(shot)
  })
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => void lookAgain(), PERMISSION_MS)
    return () => clearInterval(timer)
  }, [waiting, lookAgain])

  const pickBot = (botId: string) => {
    setPicked(botId)
    bridge.setBot(botId)
  }

  const reopen = () => { if (last !== null) connection.send({ type: 'reopen', conversationId: last.conversationId }) }

  const continueInManor = () => {
    setSaveError(null)
    setSaving(connection.send({ type: 'continue', conversationId }))
  }

  const close = useStableCallback(() => {
    if (leaving) return
    setLeaving(true)
    connection.send({ type: 'close' })
    setTimeout(() => {
      bridge.closed()
      onDone()
    }, prefersReducedMotion() ? 0 : LEAVE_MS)
  })

  const heard = useStableCallback((message: Parameters<Parameters<QuickAskConnection['onMessage']>[0]>[0]) => {
    switch (message.type) {
      case 'answer':
        patch(message.askId, message.status === 'failed'
          ? { status: 'failed', error: message.text, ...(message.gone === true ? { gone: true } : {}) }
          : { status: message.status, answer: message.text })
        return
      case 'conversation': {
        const held = message.turns.map(({ askId, text, answer, picture }): Turn => ({
          askId, text, answer, status: 'done', ...(picture === undefined ? {} : { attached: { picture } }),
        }))
        // Back after a lost connection: the server holds answered turns only, so an unanswered
        // question and a picture not sent yet stay as they are here.
        if (message.conversationId === conversationId) {
          show([...held, ...live.current.filter((turn) => turn.status !== 'done' && !held.some(({ askId }) => askId === turn.askId))])
          return
        }
        setConversationId(message.conversationId)
        setPicked(message.botId)
        setAttached(null)
        setNotice(null)
        show(held)
        return
      }
      case 'saved':
        void bridge.showChat(message.chatId).catch(() => undefined)
        onDone()
        return
      case 'save_failed':
        setSaving(false)
        setSaveError(message.message)
    }
  })
  useEffect(() => connection.onMessage(heard), [connection, heard])

  // A lost connection ends the turn on the server too, which keeps the answered part a while.
  const connectionChanged = useStableCallback(() => {
    if (!online) {
      setSaving(false)
      if (busy && current !== undefined) patch(current.askId, { status: 'failed', error: OFFLINE })
    } else if (answered(live.current).length > 0) connection.send({ type: 'reopen', conversationId })
  })
  const wasOnline = useRef(online)
  useEffect(() => {
    if (wasOnline.current === online) return
    wasOnline.current = online
    connectionChanged()
  }, [online, connectionChanged])

  return {
    bot, bots, last, turns, busy, failed, draft, tooLong, attached, notice, askedPermission, saving, saveError, leaving, dictation: house?.dictation ?? null,
    /** Nothing here would be missed, so a click elsewhere may close it. */
    empty: turns.length === 0 && draft.trim() === '' && !askedPermission,
    setDraft, submit, retry, stop, takePicture, addPicture, removePicture: () => setAttached(null), openPermission, pickBot, reopen, continueInManor, close,
  }
}

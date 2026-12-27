import { useEffect, useRef, useState } from 'react'
import type { BotConfig, BotDraft } from '@manor/contracts'
import { PROVIDERS } from '../../runtimes'
import { useRequest, type RequestEvents } from '../../useRequest'
import { useAskToDiscard } from '../DiscardModal'
import { Modal } from '../Modal'
import { Button } from '../ui/Button'
import { draftToCreate, newBotDraft } from './newBot'
import { NewBotFields } from './NewBotFields'

const PROVIDER_ORDER = PROVIDERS.map((option) => option.value).filter((driver) => driver !== 'mock')

/**
 * The New bot door: the short form over the workspace. Create saves the bot and
 * hands its id on once the roster carries it, so the caller can open its DM.
 */
export function NewBotDialog({ bots, session = false, requestEvents, onSaveBot, onCreated, onClose }: {
  bots: BotConfig[]
  /** A Session bot: no DM, so no interview; its instructions are written in Bot settings. */
  session?: boolean
  requestEvents: RequestEvents
  onSaveBot: (draft: BotDraft, requestId: string, interview?: boolean) => boolean
  onCreated: (botId: string) => void
  onClose: () => void
}) {
  const { start, pending } = useRequest(requestEvents)
  const [draft, setDraft] = useState(() => session
    ? { ...newBotDraft(bots), placement: 'session' as const, isCos: false, pinned: false, railPinned: false }
    : newBotDraft(bots))
  const [opened] = useState(draft)
  const [error, setError] = useState<string | null>(null)
  // The roster and the ack race; the bot opens once both have landed.
  const before = useRef<ReadonlySet<string> | null>(null)
  const [acked, setAcked] = useState(false)
  useEffect(() => {
    if (!acked || before.current === null) return
    const known = before.current
    const created = bots.find((bot) => !known.has(bot.id))
    if (created === undefined) return
    before.current = null
    onCreated(created.id)
  }, [acked, bots, onCreated])

  const create = () => {
    if (draft.name.trim() === '' || pending || before.current !== null) return
    setError(null)
    const ids = new Set(bots.map((bot) => bot.id))
    const sent = start((requestId) => onSaveBot(draftToCreate(draft), requestId, !session), {
      onAck: () => {
        before.current = ids
        setAcked(true)
      },
      onNotice: (notice) => setError(notice.text),
    })
    if (!sent) setError('Nothing was sent, the connection is down. Try again once it is back.')
  }

  const busy = pending || acked
  const changed = !busy && JSON.stringify(draft) !== JSON.stringify(opened)
  const { leave, question } = useAskToDiscard(changed, 'This bot is not created yet. Leaving drops what you filled in.', onClose)
  return (
    <>
    {question}
    <Modal title={session ? 'New Session bot' : 'New bot'} onClose={leave}>
      <form className="contents" onSubmit={(event) => { event.preventDefault(); create() }}>
        <NewBotFields draft={draft} providers={PROVIDER_ORDER} disabled={busy} onChange={(next) => { setError(null); setDraft(next) }} />
        {error === null ? null : <p className="m-0 text-label text-danger" role="alert">{error}</p>}
        <div className="flex items-center gap-3">
          <p className="m-0 min-w-0 flex-1 text-label text-dim">
            {session ? 'Next you write its instructions in Bot settings.' : 'Next it asks you a few questions and writes its own instructions.'}
          </p>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={draft.name.trim() === '' || busy}>{busy ? 'Creating…' : 'Create bot'}</Button>
        </div>
      </form>
    </Modal>
    </>
  )
}

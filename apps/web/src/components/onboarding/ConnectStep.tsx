import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { PlusSignIcon } from '@hugeicons/core-free-icons'
import type { AppConnection, ConnectAppId } from '@manor/contracts'
import { useRequest, type RequestEvents } from '../../useRequest'
import { AppMark, AppNotes, AppTile, appTileClass, isAppleApp, type AppActions } from '../connectors/AppTiles'
import { ComposioKeySetup } from '../connectors/ComposioKey'
import { Icon } from '../Icon'
import { Modal } from '../Modal'
import { Button } from '../ui/Button'
import { Caption, EASE, Foot, Head, Safe, focusClass, inputClass } from './parts'

/** What a first question to each app could be. */
const ASKS: Record<ConnectAppId, string> = {
  'apple-calendar': 'Where do I have two free hours this week?',
  'apple-reminders': 'What is still on my list for today?',
  gmail: 'Which mails still need an answer from me?',
  'google-calendar': 'What does my week look like?',
  'google-drive': 'Find the notes from the last workshop.',
  github: 'Which pull requests are waiting for me?',
  slack: 'What did I miss since yesterday?',
  notion: 'What changed on the project page this week?',
  granola: 'What did we agree on in my last meeting?',
  figma: 'Which text in this design is still a placeholder?',
  miro: 'What did we put on the workshop board?',
  linear: 'Which issues are waiting for me?',
  todoist: 'What can I still finish today?',
  canva: 'Find the slides I made for the workshop.',
  dropbox: 'Where is the signed contract?',
  airtable: 'Which rows are missing a date?',
}

/** People who already have a Composio key: whether it is set, and what this bot has of it. */
export interface ComposioDoor {
  live: boolean
  hasKey: boolean
  attached: boolean
  onSaveKey: (key: string, requestId: string) => boolean
}

export function ConnectStep({ apps, suggested, actions, composio, requestEvents, onConnect, onBack, onNext }: {
  /** Null until the server listed them. */
  apps: readonly AppConnection[] | null
  suggested: readonly string[]
  actions: AppActions
  composio: ComposioDoor
  requestEvents: RequestEvents
  /** Connects one app and hears back whether that could start, for an address that was typed. */
  onConnect: (app: string, requestId: string) => boolean
  onBack: () => void
  onNext: () => void
}) {
  const rows = apps ?? []
  const own = rows.filter(({ id }) => !isAppleApp(id))
  const listed = [...own].sort((one, other) => Number(suggested.includes(other.id)) - Number(suggested.includes(one.id)))
  const some = composio.attached || rows.some(({ state }) => state === 'connected')
  return (
    <div>
      <Head title="Connect your apps" text="Your bots get useful when they can reach your work. Pick a few now, or add them later." />
      {apps === null ? <p className="m-0 text-label text-dim" role="status">Looking for your apps…</p> : (
        <div className="flex flex-col gap-2.5">
          {rows.length === own.length ? null : (
            <div className="grid grid-cols-2 gap-2">
              {rows.filter(({ id }) => isAppleApp(id)).map((app) => <AppTile key={app.id} app={app} actions={actions} />)}
            </div>
          )}
          <AddressForm requestEvents={requestEvents} onConnect={onConnect}>
            {listed.map((app) => <AppTile key={app.id} app={app} actions={actions} />)}
          </AddressForm>
          {/* A line kept free, so the tiles stay under the pointer when a note comes or goes. */}
          <div className="min-h-5"><AppNotes apps={rows} actions={actions} /></div>
        </div>
      )}
      <ComposioLine composio={composio} requestEvents={requestEvents} onConnect={onConnect} />
      <Foot onBack={onBack}><Button variant={some ? 'primary' : 'secondary'} onClick={onNext}>{some ? 'Continue' : 'Skip for now'}</Button></Foot>
    </div>
  )
}

/** The app tiles with "Another app" as the last one, and the field it opens under them. */
function AddressForm({ requestEvents, onConnect, children }: { requestEvents: RequestEvents; onConnect: (app: string, requestId: string) => boolean; children: ReactNode }) {
  const { start, pending } = useRequest(requestEvents)
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const typed = address.trim()
    if (typed === '' || pending) return
    setError(null)
    const sent = start((requestId) => onConnect(typed, requestId), {
      onAck: () => {
        setOpen(false)
        setAddress('')
      },
      onNotice: (notice) => setError(notice.text),
      noticeInPlace: true,
    })
    if (!sent) setError('Manor is not connected. Try again in a moment.')
  }
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        {children}
        <button type="button" aria-expanded={open} onClick={() => setOpen((shown) => !shown)} className={appTileClass(false)}>
          <span className="grid size-7 flex-none place-items-center rounded-lg bg-user-bg text-muted"><Icon icon={PlusSignIcon} size={14} /></span>
          <span className="min-w-0 flex-1 truncate font-medium">Another app</span>
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.form key="address" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: EASE }} className="overflow-hidden" onSubmit={submit}>
            <p className="m-0 pt-3 pb-2 text-label text-muted">Many apps have an MCP address on their help pages. Paste it here and sign in.</p>
            <div className="flex gap-2 p-0.5">
              <input autoFocus aria-label="MCP address" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://mcp.example.com" className={`${inputClass} min-w-0 flex-1`} />
              <Button type="submit" size="small" disabled={address.trim() === '' || pending}>Connect</Button>
            </div>
            {error === null ? null : <p className="m-0 pt-2 text-label text-danger" role="alert">{error}</p>}
          </motion.form>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

/** One quiet line for somebody who already uses Composio; the form behind it is the Connectors page's own. */
function ComposioLine({ composio, requestEvents, onConnect }: { composio: ComposioDoor; requestEvents: RequestEvents; onConnect: (app: string, requestId: string) => boolean }) {
  const { start, pending, cancel } = useRequest(requestEvents)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (composio.attached) return <p className="m-0 mt-1.5 text-label text-dim">Your bot can use the apps you connected in Composio.</p>
  const run = (send: (requestId: string) => boolean, onAck: () => void) => {
    setError(null)
    const sent = start(send, { onAck, onNotice: (notice) => setError(notice.text), noticeInPlace: true })
    if (!sent) setError('Manor is not connected. Try again in a moment.')
  }
  const attach = () => run((requestId) => onConnect('composio', requestId), () => setOpen(false))
  return (
    <>
      <p className="m-0 mt-1.5 text-label text-dim">
        Already use Composio?{' '}
        <button type="button" disabled={pending} className={`cursor-pointer rounded-sm border-0 bg-transparent p-0 text-label text-muted underline-offset-2 hover:text-text hover:underline ${focusClass}`} onClick={composio.hasKey ? attach : () => setOpen(true)}>
          {composio.hasKey ? 'Use your Composio apps' : 'Add your key'}
        </button>
      </p>
      {error === null || open ? null : <p className="m-0 mt-1 text-label text-danger" role="alert">{error}</p>}
      {open ? (
        <Modal title="Composio" width="wide" onClose={() => {
          cancel()
          setError(null)
          setOpen(false)
        }}>
          <div className="-mt-7">
            <ComposioKeySetup live={composio.live} pending={pending} error={error} onSave={(key) => run((requestId) => composio.onSaveKey(key, requestId), attach)} />
          </div>
        </Modal>
      ) : null}
    </>
  )
}

const RADIUS = 172
const TILE = 48
const SIZE = RADIUS * 2 + 56

/** Every app on a ring around the bot; the connected ones light up and are tied to it. */
export function ConnectStage({ apps, name, face }: { apps: readonly AppConnection[]; name: string; face: ReactNode }) {
  const on = apps.filter(({ state }) => state === 'connected')
  // The question is about the app that came last, which only this screen saw happen.
  const order = useRef<string[]>([])
  const ids = on.map(({ id }) => id)
  order.current = [...order.current.filter((id) => ids.includes(id)), ...ids.filter((id) => !order.current.includes(id))]
  const last = order.current.at(-1)
  const ask = last === undefined ? undefined : Object.hasOwn(ASKS, last) ? ASKS[last as ConnectAppId] : `What can you do for me in ${on.find(({ id }) => id === last)?.name ?? 'this app'}?`
  const [bump, setBump] = useState(0)
  useEffect(() => { if (last !== undefined) setBump((count) => count + 1) }, [last])
  const centre = SIZE / 2
  const place = (index: number) => {
    const angle = (index / Math.max(apps.length, 1)) * Math.PI * 2 - Math.PI / 2
    return (distance: number) => ({ x: centre + Math.cos(angle) * distance, y: centre + Math.sin(angle) * distance })
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 px-10 pb-6">
      <div className="relative" style={{ width: SIZE, height: SIZE }} aria-hidden="true">
        <svg className="absolute inset-0" width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
          {apps.map(({ id, state }, index) => {
            const at = place(index)
            const [from, to] = [at(84), at(RADIUS - 32)]
            const linked = state === 'connected'
            return <motion.line key={id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="var(--color-dim)" strokeWidth="1.5" strokeLinecap="round" initial={false} animate={{ pathLength: linked ? 1 : 0, opacity: linked ? 1 : 0 }} transition={{ duration: 0.4, ease: EASE }} />
          })}
        </svg>
        {apps.map(({ id, state }, index) => {
          const { x, y } = place(index)(RADIUS)
          const linked = state === 'connected'
          return (
            <motion.span key={id} className="absolute" style={{ left: x - TILE / 2, top: y - TILE / 2 }} initial={false} animate={{ opacity: linked ? 1 : 0.22, scale: linked ? [1, 1.16, 1] : 0.82, filter: linked ? 'grayscale(0)' : 'grayscale(1)' }} transition={{ duration: 0.4, ease: EASE }}>
              <AppMark id={id} size={TILE} />
            </motion.span>
          )
        })}
        <motion.span key={bump} className="absolute inset-0 grid place-items-center" initial={bump > 0 ? { scale: 0.95 } : false} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 420, damping: 18 }}>{face}</motion.span>
      </div>
      <Caption title={on.length === 0 ? `${name} has no apps yet` : `${name} can use ${on.length} app${on.length === 1 ? '' : 's'}`}>
        {ask === undefined ? 'Connect one and see what you can ask.' : <>Try asking “{ask}”</>}
      </Caption>
      <Safe>You sign in on the app’s own page. {name} asks you before it sends, pays or deletes.</Safe>
    </div>
  )
}

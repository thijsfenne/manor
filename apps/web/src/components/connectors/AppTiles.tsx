import { useEffect, useState } from 'react'
import { CheckmarkCircle02Icon, Loading03Icon, PlugSocketIcon } from '@hugeicons/core-free-icons'
import { CONNECT_APPS, type AppConnection, type ConnectApp, type ConnectAppId, type DesktopPrivacyPane, type OwnClientProvider } from '@manor/contracts'
import airtable from '../../assets/apps/airtable.svg'
import appleCalendar from '../../assets/apps/apple-calendar.png'
import appleReminders from '../../assets/apps/apple-reminders.png'
import canva from '../../assets/apps/canva.svg'
import dropbox from '../../assets/apps/dropbox.svg'
import figma from '../../assets/apps/figma.svg'
import github from '../../assets/apps/github.svg'
import gmail from '../../assets/apps/gmail.svg'
import googleCalendar from '../../assets/apps/google-calendar.svg'
import googleDrive from '../../assets/apps/google-drive.svg'
import granola from '../../assets/apps/granola.svg'
import linear from '../../assets/apps/linear.svg'
import miro from '../../assets/apps/miro.svg'
import notion from '../../assets/apps/notion.svg'
import slack from '../../assets/apps/slack.svg'
import todoist from '../../assets/apps/todoist.svg'
import { desktopPermissions } from '../../desktopBrowser'
import type { RequestEvents } from '../../useRequest'
import type { Manor } from '../../useWorkspace'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { AppCodeDialog, AppSetupDialog } from './AppSetup'

/** How a mark sits on its white tile: `full` brings its own background, `bare` is a whole icon already. */
const MARKS: Record<ConnectAppId, { src: string; fit: 'mark' | 'full' | 'bare' }> = {
  'apple-calendar': { src: appleCalendar, fit: 'bare' },
  'apple-reminders': { src: appleReminders, fit: 'bare' },
  gmail: { src: gmail, fit: 'mark' },
  'google-calendar': { src: googleCalendar, fit: 'mark' },
  'google-drive': { src: googleDrive, fit: 'mark' },
  github: { src: github, fit: 'mark' },
  slack: { src: slack, fit: 'mark' },
  notion: { src: notion, fit: 'mark' },
  granola: { src: granola, fit: 'full' },
  figma: { src: figma, fit: 'full' },
  miro: { src: miro, fit: 'full' },
  linear: { src: linear, fit: 'mark' },
  todoist: { src: todoist, fit: 'full' },
  canva: { src: canva, fit: 'full' },
  dropbox: { src: dropbox, fit: 'full' },
  airtable: { src: airtable, fit: 'mark' },
}

/** The System Settings pane of an app that is a macOS permission. */
const PANES: Partial<Record<string, DesktopPrivacyPane>> = { 'apple-calendar': 'calendars', 'apple-reminders': 'reminders' }
export const isAppleApp = (id: string): boolean => PANES[id] !== undefined

const ownClientOf = (id: string): OwnClientProvider | undefined => CONNECT_APPS.find((app): app is typeof app & ConnectApp => app.id === id)?.ownClient

/** An app's own mark, or a plug for one added by its address. */
export function AppMark({ id, size }: { id: string; size: number }) {
  const mark = Object.hasOwn(MARKS, id) ? MARKS[id as ConnectAppId] : undefined
  const square = { width: size, height: size }
  if (mark === undefined) {
    return <span className="grid flex-none place-items-center bg-user-bg text-muted" style={{ ...square, borderRadius: size * 0.28 }}><Icon icon={PlugSocketIcon} size={size / 2} /></span>
  }
  // Apple's icons carry their own margin.
  if (mark.fit === 'bare') {
    return <span className="grid flex-none place-items-center" style={square}><img src={mark.src} alt="" draggable={false} className="max-w-none" style={{ width: size * 1.2, height: size * 1.2 }} /></span>
  }
  const side = mark.fit === 'full' ? '100%' : '64%'
  return (
    <span className="grid flex-none place-items-center overflow-hidden bg-white ring-1 ring-black/8 ring-inset" style={{ ...square, borderRadius: size * 0.28 }}>
      <img src={mark.src} alt="" draggable={false} className="object-contain" style={{ width: side, height: side }} />
    </span>
  )
}

export const appTileClass = (on: boolean): string =>
  `group flex h-12 min-w-0 items-center gap-2.5 rounded-xl border border-line bg-stage px-2.5 text-left text-[13px] text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${on ? '' : 'cursor-pointer hover:border-dim'}`

export interface AppActions {
  onConnect: (app: string) => void
  onCancel: (app: string) => void
  /** Hands over the user's own registration at the app's provider and signs in with it. */
  onSetUp: (app: string, client: string, requestId: string) => boolean
  requestEvents: RequestEvents
  /** Reads the macOS permissions again. */
  onRefresh: () => void
}

/** The list and its clicks, as both places the Connectors page opens hand them over. */
export interface AppsBinding {
  /** Null until the server listed them. */
  list: readonly AppConnection[] | null
  actions: AppActions
}

export const appsBinding = (manor: Manor): AppsBinding => ({
  list: manor.workspace.appConnections,
  actions: {
    onConnect: (app) => { manor.connectApp(app) },
    onSetUp: (app, client, requestId) => manor.connectApp(app, undefined, requestId, client),
    onCancel: manor.cancelApp,
    onRefresh: manor.listAppConnections,
    requestEvents: manor.requestEvents,
  },
})

/** One app as one button: it connects, waits, or says it is connected. What a sign-in needs first opens over it. */
export function AppTile({ app, actions }: { app: AppConnection; actions: AppActions }) {
  const { id, name, state, setup, code } = app
  const [dialog, setDialog] = useState<'setup' | 'code' | null>(null)
  const provider = ownClientOf(id)
  const act = state === 'blocked' ? 'Open settings' : state === 'failed' ? 'Try again' : isAppleApp(id) ? 'Allow' : 'Connect'
  const waiting = code === undefined ? 'Cancel' : 'Show code'
  const connect = () => {
    setDialog('code')
    actions.onConnect(id)
  }
  const press = () => {
    if (state === 'waiting') return code === undefined ? actions.onCancel(id) : setDialog('code')
    const pane = PANES[id]
    const permissions = desktopPermissions()
    if (state === 'blocked' && pane !== undefined && permissions !== undefined) return void permissions.open(pane).catch(() => undefined)
    if (setup !== undefined) return setDialog('setup')
    connect()
  }
  return (
    <>
      <button
        type="button"
        data-app={id}
        data-state={state}
        disabled={state === 'connected'}
        aria-label={state === 'connected' ? `${name}, connected` : state === 'waiting' ? `${waiting} ${name}` : `${act}, ${name}`}
        title={state === 'waiting' ? waiting : undefined}
        onClick={press}
        className={appTileClass(state === 'connected')}
      >
        <AppMark id={id} size={28} />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        {state === 'connected' ? <Icon icon={CheckmarkCircle02Icon} size={16} className="mr-1 flex-none text-ok" />
          : state === 'waiting' ? <Icon icon={Loading03Icon} size={15} className="mr-1 flex-none text-muted motion-safe:animate-spin" />
          : <span className="mr-1 flex-none text-label text-muted group-hover:text-text">{state === 'blocked' ? 'Settings' : act}</span>}
      </button>
      {dialog !== 'setup' || provider === undefined ? null : (
        <AppSetupDialog
          provider={provider} saved={setup === 'saved'} requestEvents={actions.requestEvents}
          onSetUp={(client, requestId) => actions.onSetUp(id, client, requestId)} onSignIn={connect} onClose={() => setDialog(null)}
        />
      )}
      {dialog !== 'code' || code === undefined ? null : (
        <AppCodeDialog app={{ ...app, code }} onClose={() => setDialog(null)} onCancel={() => {
          setDialog(null)
          actions.onCancel(id)
        }} />
      )}
    </>
  )
}

/** Often enough that a switch in System Settings shows while that window is still in front. */
const RECHECK_MS = 2_000

/** What went wrong, per app, and where the user is needed. Follows a macOS permission until it is on. */
export function AppNotes({ apps, actions }: { apps: readonly AppConnection[]; actions: AppActions }) {
  const blocked = apps.some(({ state }) => state === 'blocked')
  const { onRefresh } = actions
  useEffect(() => {
    if (!blocked) return
    const timer = setInterval(onRefresh, RECHECK_MS)
    return () => clearInterval(timer)
  }, [blocked, onRefresh])
  const signingIn = apps.filter(({ id, state }) => state === 'waiting' && !isAppleApp(id))
  const asking = apps.some(({ id, state }) => state === 'waiting' && isAppleApp(id))
  return (
    <div className="flex flex-col gap-1 empty:hidden" aria-live="polite">
      {!asking && signingIn.length === 0 ? null : (
        <p className="m-0 text-label text-muted">
          {asking ? 'Answer the question macOS shows you. ' : null}
          {signingIn.length === 0 ? null : `Finish signing in to ${signingIn.map(({ name }) => name).join(' and ')} in your browser.`}
        </p>
      )}
      {apps.map(({ id, name, state, reason }) => reason === undefined || (state !== 'failed' && state !== 'blocked') ? null : (
        <p key={id} className="m-0 flex items-start justify-between gap-3 text-label text-danger">
          <span>{reason}</span>
          {state !== 'failed' ? null : <Button size="compact" variant="ghost" className="-my-0.5 flex-none" aria-label={`Dismiss ${name}`} onClick={() => actions.onCancel(id)}>Dismiss</Button>}
        </p>
      ))}
    </div>
  )
}

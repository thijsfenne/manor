import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { FileUploadIcon, LinkSquare02Icon } from '@hugeicons/core-free-icons'
import { GITHUB_DEVICE_URL, SLACK_REDIRECT, SLACK_SCOPES, type AppConnection, type OwnClientProvider } from '@manor/contracts'
import { useCopied } from '../../useCopied'
import { useRequest, type RequestEvents } from '../../useRequest'
import { Icon } from '../Icon'
import { Modal, ModalFooter } from '../Modal'
import { formInputClass } from '../ui/FormField'
import { Button, buttonClass } from '../ui/Button'
import { StepTitle } from './ComposioKey'

/** Google's own page for a client that works for one person and needs no review, set to a desktop app. */
const GOOGLE_SETUP_URL = 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true'

/** Slack's page for a new app, filled in with what Manor needs. */
export const SLACK_SETUP_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify({
  display_information: { name: 'Manor', description: 'Lets your own Manor search, read and write in Slack as you' },
  oauth_config: {
    redirect_urls: [`http://${SLACK_REDIRECT.host}:${SLACK_REDIRECT.port}/callback`],
    scopes: { user: SLACK_SCOPES },
    pkce_enabled: true,
  },
  settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: true, is_mcp_enabled: true },
}))}`

/** Google's file is a few hundred characters; anything far beyond that is another file. */
const MAX_FILE_BYTES = 20_000

const COPY: Record<OwnClientProvider, { title: string; subtitle: string; saved: string; note: string }> = {
  google: {
    title: 'Set up Google',
    subtitle: 'Once, for Gmail, Google Calendar and Google Drive together.',
    saved: 'Manor still has the file you gave it. Sign in with that, or start over below.',
    note: 'The file stays in Manor’s data folder on this Mac and only works for your own Google account.',
  },
  slack: {
    title: 'Set up Slack',
    subtitle: 'Once, for one workspace. Some workspaces ask an admin to approve it.',
    saved: 'Manor still has the client ID you gave it. Sign in with that, or start over below.',
    note: 'The app belongs to you and only works in your own workspace.',
  },
}

/**
 * The one-time setup of a provider that takes no registration from Manor: the user makes
 * one there and hands it over. The sign-in follows by itself once Manor has it.
 */
export function AppSetupDialog({ provider, saved, requestEvents, onSetUp, onSignIn, onClose }: {
  provider: OwnClientProvider
  /** Manor holds a registration already, which may still be the right one. */
  saved: boolean
  requestEvents: RequestEvents
  onSetUp: (client: string, requestId: string) => boolean
  onSignIn: () => void
  onClose: () => void
}) {
  const { start, pending } = useRequest(requestEvents)
  const [error, setError] = useState<string | null>(null)
  const copy = COPY[provider]
  const give = (client: string) => {
    if (pending) return
    setError(null)
    const sent = start((requestId) => onSetUp(client, requestId), {
      onAck: onClose, onNotice: (notice) => setError(notice.text), noticeInPlace: true,
    })
    if (!sent) setError('Manor is not connected. Try again in a moment.')
  }
  return (
    <Modal title={copy.title} subtitle={copy.subtitle} onClose={onClose}>
      {!saved ? null : (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-line px-3 py-2.5">
          <span className="text-label text-muted">{copy.saved}</span>
          <Button size="small" className="flex-none" onClick={onSignIn}>Sign in</Button>
        </div>
      )}
      {provider === 'google' ? (
        <>
          <Step step={1} title="Get your file from Google">
            <SetupLink href={GOOGLE_SETUP_URL}>Open Google</SetupLink>
            <span className="text-label text-dim">Use the Google account you want to connect. Everything is filled in. Agree to the policy, press Continue and download the JSON file.</span>
          </Step>
          <Step step={2} title="Add it here">
            <FileDrop pending={pending} onText={give} onError={setError} />
          </Step>
        </>
      ) : (
        <>
          <Step step={1} title="Create your Slack app">
            <SetupLink href={SLACK_SETUP_URL}>Open Slack</SetupLink>
            <span className="text-label text-dim">Pick your workspace and create the app. Everything is filled in.</span>
          </Step>
          <Step step={2} title="Paste its client ID">
            <ClientIdForm pending={pending} onSave={give} />
          </Step>
        </>
      )}
      {error === null ? null : <p className="m-0 text-label text-danger" role="alert">{error}</p>}
      <p className="m-0 text-label text-dim">{copy.note}</p>
    </Modal>
  )
}

function Step({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <StepTitle step={step}>{title}</StepTitle>
      <div className="flex flex-col items-start gap-2 pl-8">{children}</div>
    </div>
  )
}

/**
 * Opens in the Mac's default browser, never in Manor's own: the sign-in that follows opens
 * there too, and Google only lets in the account that made the client.
 */
function SetupLink({ href, onClick, primary = false, children }: { href: string; onClick?: () => void; primary?: boolean; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" onClick={onClick} className={`inline-flex items-center gap-2 no-underline ${buttonClass(primary ? 'primary' : 'secondary')}`}>
      {children}
      <Icon icon={LinkSquare02Icon} size={14} />
    </a>
  )
}

function FileDrop({ pending, onText, onError }: { pending: boolean; onText: (text: string) => void; onError: (text: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = async (file: File | undefined) => {
    if (file === undefined) return
    const text = file.size > MAX_FILE_BYTES ? '' : await file.text().catch(() => '')
    if (text.trim() === '') onError('That is not the file from Google. Choose the JSON file you downloaded there.')
    else onText(text)
  }
  return (
    <>
      {/* Before the button: the dialog keeps Tab inside by its last control, which must be a visible one. */}
      <input
        ref={input} type="file" className="hidden" accept=".json,application/json" aria-label="Google’s JSON file" tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0]
          // The same file again must count as a new choice.
          event.target.value = ''
          void take(file)
        }}
      />
      <button
        type="button"
        disabled={pending}
        onClick={() => input.current?.click()}
        onDragOver={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOver(false)
          void take(event.dataTransfer.files[0])
        }}
        className={`flex h-20 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed bg-stage text-[13px] text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${over ? 'border-primary' : 'border-control'}`}
      >
        <Icon icon={FileUploadIcon} size={16} />
        {pending ? 'Checking…' : 'Drop the JSON file, or choose it'}
      </button>
    </>
  )
}

function ClientIdForm({ pending, onSave }: { pending: boolean; onSave: (id: string) => void }) {
  const [value, setValue] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (value.trim() !== '') onSave(value.trim())
  }
  return (
    <form className="flex w-full flex-col gap-2" autoComplete="off" onSubmit={submit}>
      <div className="flex items-center gap-2">
        <input aria-label="Slack client ID" value={value} onChange={(event) => setValue(event.target.value)} placeholder="1234567890.1234567890" spellCheck={false} className={`${formInputClass} min-w-0 flex-1`} />
        <Button type="submit" variant="primary" className="flex-none" disabled={pending || value.trim() === ''}>{pending ? 'Checking…' : 'Sign in'}</Button>
      </div>
      <span className="text-label text-dim">Slack shows it under Basic Information.</span>
    </form>
  )
}

/** The code that ties this sign-in to the user, for a provider that asks for one instead of answering Manor. */
export function AppCodeDialog({ app, onCancel, onClose }: { app: AppConnection & { code: string }; onCancel: () => void; onClose: () => void }) {
  const [copied, copy] = useCopied(app.code)
  return (
    <Modal title={`Sign in to ${app.name}`} subtitle={`Enter this code at ${app.name}. This closes by itself once you are in.`} onClose={onClose}>
      <p className="m-0 rounded-lg border border-line py-5 text-center font-mono text-[28px] font-medium tracking-[0.08em] text-text select-all" aria-label={`Code ${app.code}`}>{app.code}</p>
      <p className="m-0 text-label text-dim">Repositories of an organization may need its approval first.</p>
      <ModalFooter>
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>Cancel</Button>
          <SetupLink primary href={GITHUB_DEVICE_URL} onClick={() => void copy()}>{copied ? 'Code copied' : `Copy code and open ${app.name}`}</SetupLink>
        </div>
      </ModalFooter>
    </Modal>
  )
}

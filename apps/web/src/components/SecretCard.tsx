import { Key01Icon } from '@hugeicons/core-free-icons'
import { useRef, useState, type FormEvent } from 'react'
import { secretCardNote, SECRET_USERNAME_MAX, type SecretLoginAnswer, type UserInputQuestion } from '@manor/contracts'
import { accentStyle } from '../accent'
import { Favicon } from './Favicon'
import { Button } from './ui/Button'
import { Checkbox } from './ui/Checkbox'
import { SIDE_SURFACE } from './ui/dockPanel'

const fieldClass = 'w-full rounded-lg border border-line bg-stage px-2.5 py-[7px] text-card text-text outline-none placeholder:text-dim focus:border-field-focus disabled:opacity-50'

/**
 * The private card behind `request_secret`. The value lives in this field's state and
 * nowhere else: no draft, no storage, and it is emptied the moment it is sent. Errors are
 * this card's own words, so a typed value can never come back as text. A sign-in card
 * adds a plain username field, which the agent hears back, and Save in Manor; it is
 * headed by the site itself, and its one promise sits beside the buttons.
 */
export function SecretCard({
  question,
  who,
  accent,
  connected,
  onAnswer,
}: {
  question: UserInputQuestion
  /** The persona, or the Session a project thread shows this for. */
  who: string
  accent: string
  connected: boolean
  /** No value declines; a sign-in card sends its username and Save in Manor beside it. False when the socket did not take it. */
  onAnswer: (value?: string, login?: SecretLoginAnswer) => boolean
}) {
  const destination = question.secret
  const signIn = destination?.target === 'browser' ? destination.login : undefined
  const [username, setUsername] = useState(signIn?.username ?? '')
  const [save, setSave] = useState(false)
  const [value, setValue] = useState('')
  const [sent, setSent] = useState<'value' | 'decline' | null>(null)
  const [failed, setFailed] = useState(false)
  // State catches up a render late; a double Enter must not send twice.
  const answered = useRef(false)
  if (destination === undefined) return null

  const ready = value !== '' && (signIn === undefined || username.trim() !== '')
  const answer = (given?: string) => {
    if (answered.current) return
    answered.current = true
    setFailed(false)
    const taken = given === undefined || signIn === undefined ? onAnswer(given) : onAnswer(given, { username: username.trim(), save })
    setValue('')
    if (taken) setSent(given === undefined ? 'decline' : 'value')
    else {
      answered.current = false
      setFailed(true)
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (connected && ready) answer(value)
  }

  return (
    <div className={`flex w-full min-w-0 flex-col gap-3 rounded-2xl px-3.5 py-3 ${SIDE_SURFACE}`} style={accentStyle(accent)} role="group"
      aria-label={signIn === undefined || destination.target !== 'browser' ? question.header ?? 'Secret request' : `${who}: sign in to ${destination.site}`}>
      {signIn === undefined || destination.target !== 'browser' ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-meta text-dim">{who} asks for a secret</span>
          <span className="text-card font-medium text-text [overflow-wrap:anywhere]">{question.header}</span>
          <span className="text-card text-muted [overflow-wrap:anywhere]">{question.question}</span>
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-user-bg text-text">
            <Favicon href={`https://${destination.site}/`} fallback={Key01Icon} className="size-4 text-[16px]" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-card font-medium text-text [overflow-wrap:anywhere]">Sign in to {destination.site}</span>
            <span className="text-label text-muted [overflow-wrap:anywhere]">{question.question}</span>
          </div>
        </div>
      )}
      {destination.target === 'command' ? (
        <pre className="m-0 max-h-32 overflow-auto rounded-lg border border-line bg-stage px-2.5 py-2 font-mono text-[12.5px] leading-[18px] whitespace-pre-wrap text-text [overflow-wrap:anywhere]">{destination.command}</pre>
      ) : null}
      {signIn === undefined ? <p className="m-0 text-label text-muted [overflow-wrap:anywhere]">{secretCardNote(destination)}</p> : null}
      {/* No form name, no id and no saved-field hint: nothing here may feed a password
          manager. The form is for Enter alone. */}
      <form className="flex min-w-0 flex-col gap-2.5" autoComplete="off" onSubmit={submit}>
        {signIn === undefined ? null : (
          <input
            type="text"
            aria-label="Email or username"
            autoFocus={username === ''}
            value={username}
            disabled={sent !== null}
            placeholder="Email or username"
            maxLength={SECRET_USERNAME_MAX}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            onChange={(event) => setUsername(event.target.value)}
            className={fieldClass}
          />
        )}
        <input
          type="password"
          aria-label={signIn === undefined ? question.header ?? 'Secret value' : 'Password'}
          autoFocus={signIn === undefined || username !== ''}
          value={value}
          disabled={sent !== null}
          placeholder={signIn === undefined ? 'Enter the value' : 'Password'}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          data-bwignore
          onChange={(event) => setValue(event.target.value)}
          className={fieldClass}
        />
        {signIn === undefined ? null : (
          <label className="flex min-w-0 cursor-pointer items-center gap-2 text-label text-muted">
            <Checkbox checked={save} disabled={sent !== null} onChange={setSave} />
            Save in Manor
          </label>
        )}
        <div className="flex min-w-0 items-center justify-end gap-2">
          <span className="min-w-0 flex-1 text-label">
            {!connected ? <span className="text-dim">Reconnecting</span> : null}
            {connected && failed ? <span className="text-warn">Could not send. Try again.</span> : null}
            {sent === 'value' ? <span className="text-dim">{signIn === undefined ? 'Using it once' : 'Signing in'}</span> : null}
            {connected && !failed && sent === null && signIn !== undefined ? <span className="text-dim">{secretCardNote(destination)}</span> : null}
          </span>
          <Button type="button" variant="ghost" size="compact" disabled={!connected || sent !== null} onClick={() => answer()}>Decline</Button>
          <Button type="submit" variant="primary" size="compact" disabled={!connected || sent !== null || !ready}>{signIn === undefined ? 'Use once' : 'Sign in'}</Button>
        </div>
      </form>
    </div>
  )
}

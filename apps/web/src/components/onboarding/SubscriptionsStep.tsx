import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Alert02Icon, SquareArrowUpRightIcon } from '@hugeicons/core-free-icons'
import type { ProviderConnection } from '@manor/contracts'
import { CAST } from '../../persona'
import { ExternalLink } from '../ExternalLink'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { Button, buttonClass } from '../ui/Button'
import type { Provider } from './firstBot'
import { Caption, Done, EASE, Foot, Head, Safe, Spinner, cardClass } from './parts'
import { WakingBot } from './WakingBot'

/** Each provider as the subscription the user pays for, and the app Manor runs it through. */
const PLANS: Record<Provider, { name: string; uses: string; app: string; short: string; site?: string }> = {
  claude: { name: 'Claude', uses: 'Your Claude subscription, through Claude Code', app: 'Claude Code', short: 'your Claude plan' },
  codex: { name: 'ChatGPT', uses: 'Your ChatGPT subscription, through Codex', app: 'Codex', short: 'your ChatGPT plan' },
  antigravity: { name: 'Google', uses: 'Free or paid Google account, through Antigravity', app: 'Antigravity', short: 'your Google account' },
  grok: { name: 'Grok', uses: 'Your Grok subscription, through Grok Build', app: 'Grok Build', short: 'your Grok plan', site: 'https://docs.grok.com/build/overview' },
}
const ORDER: readonly Provider[] = ['claude', 'codex', 'antigravity', 'grok']

function rowText(row: ProviderConnection): string {
  const { uses, app } = PLANS[row.provider]
  switch (row.state) {
    case 'ready': {
      const plan = row.plan === undefined ? undefined : `${row.plan.charAt(0).toUpperCase()}${row.plan.slice(1)}${/\bplan$/i.test(row.plan) ? '' : ' plan'}`
      return [plan, row.account].filter((part) => part !== undefined).join(', ') || 'Signed in'
    }
    case 'installing': return `Installing ${app}, about a minute`
    case 'signing_in': return 'Finish signing in in your browser'
    case 'limit': return 'Signed in, but its limit is reached for now'
    case 'restricted': return row.planEnded === true ? 'Signed in, but this plan has ended' : row.message ?? 'Signed in, but this account is restricted'
    default: return row.message ?? uses
  }
}

export interface SubscriptionActions {
  onCheck: () => void
  onSignIn: (provider: Provider) => void
  onCancelSignIn: (provider: Provider) => void
  onInstall: (provider: Provider) => void
}

export function SubscriptionsStep({ connections, ready, actions, onBack, onNext }: {
  connections: readonly ProviderConnection[]
  ready: readonly Provider[]
  actions: SubscriptionActions
  onBack: () => void
  onNext: () => void
}) {
  const rows = ORDER.flatMap((provider) => connections.find((row) => row.provider === provider) ?? [])
  return (
    <div>
      <Head title="Connect a subscription" text="Your bots run on a plan you already pay for. One is enough to start." />
      {rows.length === 0 ? <p className="m-0 text-label text-dim" role="status">Asking this Mac…</p> : (
        <div className={`divide-y divide-line ${cardClass}`}>
          {rows.map((row) => <SubscriptionRow key={row.provider} row={row} first={ready.length === 0} actions={actions} />)}
        </div>
      )}
      <p className="m-0 mt-3 text-label text-dim">
        {ready.length === 0 ? 'No subscription? Google also works with a free account.' : 'You can add or remove subscriptions later in Settings.'}
      </p>
      <Foot onBack={onBack}><Button variant="primary" disabled={ready.length === 0} onClick={onNext}>Continue</Button></Foot>
    </div>
  )
}

function SubscriptionRow({ row, first, actions }: { row: ProviderConnection; first: boolean; actions: SubscriptionActions }) {
  const [guide, setGuide] = useState(false)
  const { provider, state } = row
  const { name, app, site } = PLANS[provider]
  const manual = state === 'install' && !row.canInstall
  const busy = state === 'installing' || state === 'signing_in'
  return (
    <div className="px-4 py-3.5" data-provider={provider}>
      <div className="flex min-h-10 items-center gap-3.5">
        <ProviderMark driver={provider} size={20} />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[14px] font-medium">{name}</p>
          <p className="m-0 text-label text-muted [overflow-wrap:anywhere]">{rowText(row)}</p>
        </div>
        <div className="flex flex-none items-center gap-1" aria-live="polite">
          {manual ? <Button size="compact" aria-expanded={guide} onClick={() => setGuide((open) => !open)}>How to install</Button> : null}
          {state === 'install' && !manual ? <Button size="compact" variant={first ? 'primary' : 'secondary'} aria-label={`Install ${app}`} onClick={() => actions.onInstall(provider)}>Install</Button> : null}
          {(state === 'sign_in' || state === 'attention') && row.canSignIn ? (
            <Button size="compact" variant={state === 'sign_in' ? 'primary' : 'secondary'} aria-label={`Sign in to ${name}`} onClick={() => actions.onSignIn(provider)}>Sign in</Button>
          ) : null}
          {busy ? (
            <>
              <Spinner />
              <Button size="compact" variant="ghost" aria-label={`Cancel ${name}`} onClick={() => actions.onCancelSignIn(provider)}>Cancel</Button>
            </>
          ) : null}
          {state === 'ready' ? <Done>Ready</Done> : null}
          {state === 'restricted' && row.canSignIn ? <Button size="compact" onClick={() => actions.onSignIn(provider)}>Use another account</Button> : null}
        </div>
      </div>
      {state === 'restricted' && row.planEnded === true ? (
        <p className="m-0 mt-2.5 flex gap-2 pl-[34px] text-label text-warn">
          <Icon icon={Alert02Icon} size={14} className="mt-0.5 flex-none" />
          <span>Renew it with {name}, or connect a different subscription.</span>
        </p>
      ) : null}
      <AnimatePresence initial={false}>
        {manual && guide ? (
          <motion.div key="guide" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.2, ease: EASE }} className="overflow-hidden">
            <ol className="m-0 mt-3 flex list-decimal flex-col gap-1.5 pl-[50px] text-label text-muted">
              <li>Install {app} from its website.</li>
              <li>Open it once and sign in.</li>
              <li>Come back here. Manor checks again by itself.</li>
            </ol>
            <div className="mt-3 flex gap-2 pb-0.5 pl-[34px]">
              {site === undefined ? null : (
                <ExternalLink href={site} target="_blank" rel="noreferrer noopener" className={`inline-flex items-center gap-1.5 no-underline ${buttonClass('secondary', 'compact')}`}>
                  Open website
                  <Icon icon={SquareArrowUpRightIcon} size={13} />
                </ExternalLink>
              )}
              <Button size="compact" variant="ghost" onClick={actions.onCheck}>Check again</Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

const LINEUP = [5, 0, 1, 2, 3, 4, 6].map((index, place) => ({ bot: CAST[index]!, size: [56, 68, 82, 108, 82, 68, 56][place]! }))
const listed = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' })

/** The bots sleep until one subscription works, then wake one by one, once. */
export function SubscriptionsStage({ connections, ready }: { connections: readonly ProviderConnection[]; ready: readonly Provider[] }) {
  const on = ready.length > 0
  const waiting = connections.some(({ state }) => state === 'signing_in' || state === 'installing')
  // Only the first connection made while they were seen asleep wakes them. Somebody who
  // arrives with a subscription, or comes back to this step, finds them awake.
  const first = useRef<boolean | null>(null)
  if (first.current === null && connections.length > 0) first.current = !on
  useEffect(() => on ? () => { first.current = false } : undefined, [on])
  return (
    <div className="flex h-full flex-col items-center justify-center gap-9 px-10 pb-6">
      <div className="flex items-end gap-3" aria-hidden="true">
        {LINEUP.map(({ bot, size }, index) => <WakingBot key={bot.name} {...bot} size={size} on={on} wakes={first.current === true} turn={index} />)}
      </div>
      <Caption title={on ? 'They are awake' : waiting ? 'Almost there' : 'Your bots are asleep'}>
        {on ? `Running on ${listed.format(ready.map((provider) => PLANS[provider].short))}.` : 'They wake up as soon as one subscription is connected.'}
      </Caption>
      <Safe>You sign in on the provider’s own page. Manor never sees your password.</Safe>
    </div>
  )
}

import type { ProviderUsage, UsageWindow } from '@manor/contracts'
import {
  PACE_LABEL,
  RESET_SINCE_READ,
  byCardOrder,
  paceMarkPercent,
  paceOf,
  readNote,
  remainingPercent,
  resetSinceRead,
  resetsIn,
  type LimitPace,
} from '@manor/client-runtime/usage'
import { ChartDecreaseIcon, ChartIncreaseIcon, DashboardSpeed01Icon, DashboardSpeed02Icon } from '@hugeicons/core-free-icons'
import { openSettingsAt } from '../../settingsIntent'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { EmptyState } from '../ui/EmptyState'
import { PaceMark } from './PaceMark'
import { UsageHint } from './UsageHint'
import { PROVIDER_PRESENTATION } from './usageProviders'

/**
 * How much subscription quota is left, per provider and per window. Every number is the provider's own reading; the bar shows what is left,
 * and the hairline on it is where even spending would have put the fill.
 */

const PACE_ICON: Record<LimitPace, typeof DashboardSpeed01Icon> = {
  ahead: ChartIncreaseIcon,
  on: DashboardSpeed01Icon,
  under: ChartDecreaseIcon,
}

const resetMoment = (at: number) =>
  new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

export function UsageLimits({ providerUsage, now, settled }: { providerUsage: readonly ProviderUsage[]; now: number; settled: boolean }) {
  if (providerUsage.length === 0) {
    // The first reading may still be on its way, so "none" waits until it had its moment.
    if (!settled) return <p className="late-note m-0 text-[14px] text-muted">Reading limits…</p>
    return (
      <EmptyState
        icon={DashboardSpeed02Icon}
        title="No limits yet"
        description="Sign in to a provider with a subscription to see what is left of it."
        action={{ label: 'Open Providers', onClick: () => openSettingsAt('providers') }}
        className="flex-1"
      />
    )
  }
  return (
    <div className="flex flex-col gap-8">
      {[...providerUsage].sort(byCardOrder).map((usage) => (
        <ProviderLimits key={usage.provider} usage={usage} now={now} settled={settled} />
      ))}
    </div>
  )
}

function ProviderLimits({ usage, now, settled }: { usage: ProviderUsage; now: number; settled: boolean }) {
  const read = settled ? readNote(usage, now) : undefined
  return (
    <section className="flex flex-col gap-3" aria-label={PROVIDER_PRESENTATION[usage.provider].label}>
      <h2 className="m-0 flex items-center gap-2 text-[14px] font-medium text-text">
        <ProviderMark driver={usage.provider} size={15} />
        {PROVIDER_PRESENTATION[usage.provider].label}
        {usage.plan === undefined ? null : <span className="font-normal text-dim capitalize">{usage.plan}</span>}
      </h2>
      {usage.status === 'unavailable' ? (
        <p className="m-0 rounded-panel border border-line px-4 py-3.5 text-label text-muted">
          Subscription usage unavailable. Manor asks again on the next refresh.
        </p>
      ) : usage.windows.length === 0 ? (
        <p className="m-0 rounded-panel border border-line px-4 py-3.5 text-label text-muted">No subscription limits reported.</p>
      ) : (
        usage.windows.map((window) => (
          <LimitCard key={window.label} provider={usage.provider} window={window} readAt={usage.fetchedAt} now={now} />
        ))
      )}
      {/* An old reading says how old, so a full bar is never taken for a fresh one. */}
      {read === undefined ? null : <p className="m-0 text-meta text-dim">{read}</p>}
    </section>
  )
}

function LimitCard({ provider, window, readAt, now }: { provider: ProviderUsage['provider']; window: UsageWindow; readAt: number; now: number }) {
  // A number from before the reset is not what is left now, so the card gives none.
  if (resetSinceRead(window, readAt, now)) {
    return (
      <div className="flex flex-col gap-1 rounded-panel border border-line p-4">
        <span className="text-label font-medium text-text">{window.label}</span>
        <span className="text-meta text-dim first-letter:uppercase">{RESET_SINCE_READ}</span>
      </div>
    )
  }
  const remaining = remainingPercent(window)
  const pace = paceOf(window, now)
  const reset = resetsIn(window, now)
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-panel border border-line p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        <span className="text-label font-medium text-text">{window.label}</span>
        <span className="flex items-baseline gap-2">
          <span className="text-[30px] leading-none font-semibold text-text tabular-nums">{remaining}%</span>
          <span className="text-label text-muted">left</span>
          {pace === null ? null : (
            <UsageHint label={PACE_LABEL[pace]} hint={PACE_LABEL[pace]} className="inline-flex self-center rounded-sm text-muted">
              <Icon icon={PACE_ICON[pace]} size={15} />
            </UsageHint>
          )}
        </span>
        <span className="text-meta text-dim tabular-nums">{reset ?? 'Reset not reported'}</span>
      </div>
      <WindowBar color={PROVIDER_PRESENTATION[provider].color} window={window} now={now} />
    </div>
  )
}

/**
 * One window as a bar from the moment it opened to its reset. The fill is quota left,
 * so the even-spending mark is the share of time left: a fill short of the line is
 * spending faster than the clock.
 */
function WindowBar({ color, window, now }: { color: string; window: UsageWindow; now: number }) {
  const remaining = remainingPercent(window)
  const timeLeft = paceMarkPercent(window, now)
  const reset = resetsIn(window, now)
  const summary = `${window.label}: ${String(remaining)}% left${
    timeLeft === null ? '' : `, ${String(timeLeft)}% of the window left`
  }${reset === null ? '' : `, ${reset}`}`
  return (
    <UsageHint
      label={summary}
      className="relative block h-6 rounded-full"
      hint={
        <span className="flex flex-col gap-0.5">
          <span className="text-text">
            {remaining}% left{timeLeft === null ? '' : `, ${String(timeLeft)}% of the window left`}
          </span>
          {timeLeft === null ? null : <span>The line is where even spending would be.</span>}
          {window.resetsAt === undefined ? null : (
            <span>
              Resets {resetMoment(window.resetsAt)}
              {reset === null ? '' : `, ${reset}`}
            </span>
          )}
        </span>
      }
    >
      <span aria-hidden className="absolute inset-x-0 inset-y-1.5 rounded-full bg-user-bg" />
      {remaining > 0 ? (
        <span
          aria-hidden
          className="absolute inset-y-1.5 left-0 rounded-full"
          style={{ width: `${String(remaining)}%`, backgroundColor: color }}
        />
      ) : null}
      <PaceMark at={timeLeft} className="inset-y-0.5 bg-muted" />
    </UsageHint>
  )
}

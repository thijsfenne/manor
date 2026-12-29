import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { CheckmarkCircle02Icon, Loading03Icon, SecurityCheckIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import { ONBOARDING_STEPS, type OnboardingStep } from '@manor/contracts'
import manorIcon from '../../assets/manor-icon.png'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { formInputClass, formLabelClass, formOptionalClass } from '../ui/FormField'

/** The curve everything in the onboarding travels on. */
export const EASE = [0.22, 1, 0.36, 1] as const

/** Fields and cards sit on the frame here, so they take the stage's fill to stand out from it. */
export const inputClass = formInputClass.replace('bg-field', 'bg-stage')
export const cardClass = 'overflow-hidden rounded-2xl border border-line bg-stage'
export const focusClass = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'

export const pillClass = (on: boolean): string =>
  `inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[13px] ${focusClass} ${on ? 'border-transparent bg-primary text-on-primary' : 'border-line bg-stage text-muted hover:border-dim hover:text-text'}`

export const STEP_LABELS: Record<OnboardingStep, string> = {
  you: 'About you',
  subscriptions: 'Subscriptions',
  bot: 'First bot',
  connect: 'Connectors',
  permissions: 'Permissions',
}

export const stepIndex = (step: OnboardingStep): number => ONBOARDING_STEPS.indexOf(step)

/** The numbered steps. A finished one shows a check, and every step already seen can be opened again. */
export function Steps({ step, reached, onGo }: { step: OnboardingStep; reached: number; onGo: (step: OnboardingStep) => void }) {
  return (
    <ol className="m-0 flex list-none justify-between gap-2 p-0" aria-label={`Step ${stepIndex(step) + 1} of ${ONBOARDING_STEPS.length}`}>
      {ONBOARDING_STEPS.map((id, index) => {
        const now = id === step
        const open = index <= reached
        const done = !now && index < reached
        return (
          <li key={id}>
            <button
              type="button"
              disabled={now || !open}
              aria-current={now ? 'step' : undefined}
              aria-label={done ? `${STEP_LABELS[id]}, done` : STEP_LABELS[id]}
              onClick={() => onGo(id)}
              className={`flex items-center gap-1.5 rounded-full border-0 bg-transparent p-0 text-[12px] whitespace-nowrap ${focusClass} ${now ? 'font-medium text-text' : open ? 'cursor-pointer text-muted hover:text-text' : 'text-dim'}`}
            >
              <span className={`grid size-[18px] flex-none place-items-center rounded-full text-label font-medium tabular-nums transition-colors ${now ? 'bg-primary text-on-primary' : done ? 'bg-[color-mix(in_srgb,var(--color-text)_12%,transparent)] text-text' : 'text-dim shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-text)_22%,transparent)]'}`}>
                {done ? (
                  <motion.span initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 500, damping: 22 }}>
                    <Icon icon={Tick02Icon} size={12} strokeWidth={2.2} />
                  </motion.span>
                ) : index + 1}
              </span>
              {STEP_LABELS[id]}
            </button>
          </li>
        )
      })}
    </ol>
  )
}

export const Head = ({ title, text }: { title: string; text: string }) => (
  <div className="mb-7 flex flex-col gap-2">
    <h1 className="m-0 text-[28px] leading-[34px] font-medium tracking-[-0.015em]">{title}</h1>
    <p className="m-0 text-[14px] leading-[21px] text-pretty text-muted">{text}</p>
  </div>
)

export const Foot = ({ onBack, children }: { onBack?: () => void; children: ReactNode }) => (
  <div className="mt-8 flex items-center justify-between gap-3">
    {onBack === undefined ? <span /> : <Button variant="ghost" className="-ml-3.5" onClick={onBack}>Back</Button>}
    {children}
  </div>
)

export const Label = ({ children, optional = false, id }: { children: ReactNode; optional?: boolean; id?: string }) => (
  <span id={id} className={formLabelClass}>
    {children}
    {optional ? <span className={formOptionalClass}>optional</span> : null}
  </span>
)

export const Logo = ({ size }: { size: number }) => <img src={manorIcon} alt="" width={size} height={size} className="block" draggable={false} />

export const Spinner = () => <Icon icon={Loading03Icon} size={15} className="flex-none text-muted motion-safe:animate-spin" />

/** What a row says once it works. */
export const Done = ({ children }: { children: ReactNode }) => (
  <motion.span initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} className="flex flex-none items-center gap-1.5 text-label text-ok">
    <Icon icon={CheckmarkCircle02Icon} size={16} />
    {children}
  </motion.span>
)

export const Problem = ({ children }: { children: ReactNode }) => <p className="m-0 mt-3 text-label text-danger" role="alert">{children}</p>

/** The two lines under what the stage shows. */
export const Caption = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="text-center" aria-live="polite">
    <p className="m-0 text-[18px] font-medium">{title}</p>
    <div className="mt-1.5 min-h-[42px] max-w-[360px] text-[14px] leading-[21px] text-balance text-muted">{children}</div>
  </div>
)

/** The promise at the foot of a stage. */
export const Safe = ({ children }: { children: ReactNode }) => (
  <p className="m-0 flex max-w-[360px] items-start gap-2 text-label text-dim">
    <Icon icon={SecurityCheckIcon} size={15} className="mt-px flex-none" />
    <span>{children}</span>
  </p>
)

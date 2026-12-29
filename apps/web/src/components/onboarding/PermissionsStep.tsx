import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Cursor02Icon, Tick02Icon, ViewIcon } from '@hugeicons/core-free-icons'
import type { DesktopPermissionId, DesktopPermissionStatus } from '@manor/contracts'
import type { MacPermissions } from '../../useMacPermissions'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { shortName } from './BotStep'
import { Caption, Done, EASE, Foot, Head, Logo, Problem, Safe, Spinner, cardClass } from './parts'

const ROWS: readonly { id: DesktopPermissionId; label: string; text: string; icon: typeof ViewIcon }[] = [
  { id: 'screen-recording', label: 'Screen Recording', text: 'Lets your bots see the windows they work in.', icon: ViewIcon },
  { id: 'accessibility', label: 'Accessibility', text: 'Lets your bots click and type in the apps you lend them.', icon: Cursor02Icon },
]

export function PermissionsStep({ permissions, name, pending, error, onBack, onNext }: {
  permissions: MacPermissions
  name: string
  pending: boolean
  error: string | null
  onBack: () => void
  onNext: () => void
}) {
  const { available, status, failed } = permissions
  const some = status !== null && ROWS.some(({ id }) => status[id] === 'granted')
  return (
    <div>
      <Head title="Let your bots use your Mac" text="Optional. With these two permissions a bot can work in apps on your Mac, also when an app has no connector." />
      {available ? (
        <>
          <div className={`divide-y divide-line ${cardClass}`}>
            {ROWS.map(({ id, label, text, icon }) => {
              const state = status?.[id]
              return (
                <div key={id} data-permission={id} data-state={state} className="flex items-center gap-3.5 px-4 py-4">
                  <Icon icon={icon} size={20} className="flex-none text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="m-0 text-[14px] font-medium">{label}</p>
                    <p className="m-0 text-label text-muted" aria-live="polite">{state === 'pending' ? 'Switch on Manor in System Settings. If it is on already, switch it off and on again.' : text}</p>
                  </div>
                  {state === 'granted' ? <Done>Granted</Done> : (
                    <>
                      {state === 'pending' ? <Spinner /> : null}
                      <Button size="compact" variant={state === 'pending' ? 'ghost' : 'primary'} aria-label={`Open settings for ${label}`} onClick={() => permissions.open(id)}>Open settings</Button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <p className="m-0 mt-3 text-label text-dim">macOS may ask to reopen Manor. You come back to this step. You can change both later in Settings.</p>
          {failed ? <Problem>Manor could not read its permissions. It keeps trying.</Problem> : null}
        </>
      ) : <p className="m-0 text-label text-muted">These permissions belong to the Manor app on your Mac. You can set them there later, in Settings.</p>}
      {error === null ? null : <Problem>{error}</Problem>}
      <Foot onBack={onBack}>
        <Button variant={some ? 'primary' : 'secondary'} disabled={pending} onClick={onNext}>{some ? `Start with ${shortName(name)}` : 'Skip for now'}</Button>
      </Foot>
    </div>
  )
}

const EXPENSES = [['Train to Utrecht', '€ 18.40'], ['Lunch with client', '€ 42.00'], ['Software', '€ 24.00']] as const

/** What each permission buys, on a pretend window: seeing sharpens it, clicking brings the pointer. */
export function PermissionsStage({ status, name, color, face }: { status: DesktopPermissionStatus | null; name: string; color: string; face: (size: number, asleep: boolean) => ReactNode }) {
  const calm = useReducedMotion() === true
  const see = status?.['screen-recording'] === 'granted'
  const click = status?.accessibility === 'granted'
  const waiting = ROWS.find(({ id }) => status?.[id] === 'pending')
  const both = see && click
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    setSubmitted(both && calm)
    if (!both || calm) return
    let press: ReturnType<typeof setTimeout>
    const run = () => {
      setSubmitted(false)
      press = setTimeout(() => setSubmitted(true), 1_500)
    }
    run()
    const again = setInterval(run, 4_600)
    return () => {
      clearInterval(again)
      clearTimeout(press)
    }
  }, [both, calm])
  return (
    <div className="flex h-full flex-col items-center justify-center gap-7 px-10 pb-6">
      <div className="relative w-full max-w-[420px]" aria-hidden="true">
        <div className="relative z-0 -mb-3 pl-8">{face(84, !see)}</div>
        <div className="relative z-1 h-[268px] overflow-hidden rounded-2xl border border-line bg-raised">
          <AnimatePresence mode="wait" initial={false}>
            {waiting !== undefined ? (
              <motion.div key="settings" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className="p-5">
                <p className="m-0 text-label text-dim">System Settings, Privacy &amp; Security</p>
                <p className="m-0 mt-1 text-[16px] font-medium">{waiting.label}</p>
                <div className="mt-4 flex items-center gap-3 rounded-xl border border-line bg-stage px-3 py-2.5">
                  <Logo size={30} />
                  <span className="flex-1 text-[14px]">Manor</span>
                  <motion.span className="flex h-[22px] w-[38px] items-center rounded-full p-0.5" initial={{ backgroundColor: 'var(--color-line)' }} animate={{ backgroundColor: 'var(--color-ok)' }} transition={{ delay: 1.3, duration: 0.2 }}>
                    <motion.i className="block size-[18px] rounded-full bg-white" initial={{ x: 0 }} animate={{ x: 16 }} transition={{ delay: 1.3, duration: 0.2 }} />
                  </motion.span>
                </div>
                <p className="m-0 mt-3 text-label text-muted">Switch this on. Manor notices it by itself.</p>
              </motion.div>
            ) : (
              <motion.div key="window" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className="h-full">
                <div className="flex h-9 items-center gap-1.5 border-b border-line px-3.5">
                  {[0, 1, 2].map((light) => <i key={light} className="size-2.5 rounded-full bg-[var(--color-line)]" />)}
                  <span className="ml-2 text-label text-dim">Expenses</span>
                </div>
                <motion.div initial={false} animate={{ filter: see ? 'blur(0px)' : 'blur(9px)', opacity: see ? 1 : 0.55 }} transition={{ duration: 0.45 }} className="flex flex-col gap-2.5 p-5">
                  {EXPENSES.map(([label, amount]) => (
                    <div key={label} className="flex justify-between rounded-lg bg-stage px-3 py-2 text-[13px]"><span>{label}</span><span className="tabular-nums text-muted">{amount}</span></div>
                  ))}
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-label text-muted">December, 3 receipts</span>
                    <motion.span animate={{ scale: submitted ? [1, 0.95, 1] : 1 }} transition={{ duration: 0.2 }} className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-on-primary ${submitted ? 'bg-ok' : 'bg-primary'}`}>
                      {submitted ? <><Icon icon={Tick02Icon} size={14} />Submitted</> : 'Submit'}
                    </motion.span>
                  </div>
                </motion.div>
                <motion.span className="absolute top-0 left-0" initial={false} animate={click ? { x: see ? 356 : 210, y: see ? 222 : 150, opacity: 1 } : { x: 120, y: 236, opacity: 0 }} transition={{ duration: both ? 1.2 : 0.6, ease: EASE }}>
                  <svg width="22" height="24" viewBox="0 0 22 24"><path d="M3 2l15 9-7 1.6L7.6 20z" fill={color} stroke="white" strokeWidth="1.6" strokeLinejoin="round" /></svg>
                </motion.span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      <Caption title={both ? `${name} can work in your Mac apps` : see ? `${name} can see, but not click` : click ? `${name} can click, but not see` : `${name} cannot see your screen`}>
        {both ? 'Handy for apps that have no connector.' : see || click ? 'It needs both to do something for you.' : 'That is fine for chatting, research and connected apps.'}
      </Caption>
      <Safe>{name} asks before it borrows your Mac. Press Escape to stop it at once.</Safe>
    </div>
  )
}

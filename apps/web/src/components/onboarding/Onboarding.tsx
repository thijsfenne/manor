import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, MotionConfig } from 'motion/react'
import {
  DEFAULT_USER_PROFILE,
  type AppConnection,
  type BotConfig,
  type BotDraft,
  type DesktopPermissionsBridge,
  type HouseSettings,
  type OnboardingStep,
  type ProviderConnection,
  type UserProfile,
} from '@manor/contracts'
import { safeHex } from '../../persona'
import { useMacPermissions } from '../../useMacPermissions'
import { useRequest, type RequestEvents } from '../../useRequest'
import { Avatar } from '../Avatar'
import type { AppActions } from '../connectors/AppTiles'
import { NAV_RAIL_WIDTH } from '../NavRail'
import { BotFaceInForm, BotStage, BotStep } from './BotStep'
import { ConnectStage, ConnectStep, type ComposioDoor } from './ConnectStep'
import { FIRST_JOBS, draftOfFirstBot, firstBotDraft, firstBotToCreate, firstModels, usableProviders, withModel } from './firstBot'
import { PermissionsStage, PermissionsStep } from './PermissionsStep'
import { SubscriptionsStage, SubscriptionsStep, type SubscriptionActions } from './SubscriptionsStep'
import { YouStage, YouStep, type Answers, type MemoryOwner } from './YouStep'
import { EASE, Logo, Steps, stepIndex } from './parts'

const OFFLINE = 'Manor is not connected. Try again in a moment.'
/** The new workspace's sidebar and top bar, which the stage makes room for on its way into the chat. */
const SIDEBAR_WIDTH = 288
const TOP_BAR_HEIGHT = 38

export interface OnboardingProps {
  settings: HouseSettings
  profile: UserProfile | null
  aboutYou: { memory: MemoryOwner; files: string[] } | null
  connections: readonly ProviderConnection[]
  bots: readonly BotConfig[]
  apps: readonly AppConnection[] | null
  composio: ComposioDoor
  permissions: DesktopPermissionsBridge | undefined
  requestEvents: RequestEvents
  subscriptions: SubscriptionActions
  appActions: Pick<AppActions, 'onCancel' | 'onRefresh'>
  onConnectApp: (app: string, botId?: string, requestId?: string, client?: string) => boolean
  onAskAboutYou: () => void
  onSaveAboutYou: (answers: Answers, requestId: string) => boolean
  onSaveSettings: (settings: HouseSettings) => boolean
  onSaveBot: (draft: BotDraft, requestId: string) => boolean
  onBegin: (botId: string, requestId: string) => boolean
  /** The first chat is open underneath, and this moves out of its way. */
  leaving: boolean
}

/**
 * The first minutes in an empty workspace: who the user is, a subscription, one bot, its
 * apps and the Mac's permissions, with a live stage beside the form that shows what each
 * answer changes. Where it stands is kept in the house settings, so a restart (macOS asks
 * for one after a permission) comes back to the same step. It ends when the first chat begins.
 */
export function Onboarding(props: OnboardingProps) {
  const { settings, profile, aboutYou, connections, bots, apps, composio, permissions, requestEvents, subscriptions, appActions, onConnectApp, leaving } = props
  const { start, pending } = useRequest(requestEvents)
  const [error, setError] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Answers>(() => ({
    // A name the house already knows is offered back; the placeholder default is not a name.
    name: profile === null || profile.name === DEFAULT_USER_PROFILE.name ? '' : profile.name,
    work: settings.onboarding?.work ?? '',
    language: settings.onboarding?.language ?? '',
  }))
  const [wanted, setWanted] = useState<OnboardingStep>(settings.onboarding?.step ?? 'you')
  // The house was empty when this began, so its bot is the one made here.
  const made = bots[0]
  const step = made === undefined && stepIndex(wanted) > stepIndex('bot') ? 'bot' : wanted
  const [seen, setSeen] = useState(() => made === undefined ? stepIndex(step) : stepIndex('connect'))
  const reached = Math.max(seen, stepIndex(step))
  const [job, setJob] = useState<string | null>(settings.onboarding?.job ?? (made === undefined ? FIRST_JOBS[0]!.id : null))
  const [edited, setEdited] = useState<BotDraft | null>(null)
  const memory = aboutYou?.memory ?? 'new'

  const ready = usableProviders(connections)
  const models = firstModels(ready)
  const base = edited ?? (made !== undefined ? draftOfFirstBot(made) : ready[0] === undefined ? undefined : firstBotDraft(ready[0], FIRST_JOBS.find(({ id }) => id === job)))
  // The bot follows the subscriptions: one that signs out must not stay on the card.
  const draft = base === undefined || models[0] === undefined ? undefined
    : models.some(({ driver, model }) => driver === base.driver && model === base.model) ? base : withModel(base, models[0])
  const bot = made === undefined ? draft : draftOfFirstBot(made)
  const botName = bot?.name.trim() || 'Your bot'

  // A login can change outside Manor, so the rows are asked for again on the way in and
  // whenever the user comes back from the terminal or the browser they signed in with.
  // The same goes for a macOS permission switched on in System Settings.
  const { onCheck } = subscriptions
  const { onRefresh } = appActions
  const { onAskAboutYou } = props
  useEffect(() => {
    onAskAboutYou()
    const check = () => {
      onCheck()
      onRefresh()
    }
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [onAskAboutYou, onCheck, onRefresh])
  const mac = useMacPermissions(permissions, step === 'permissions' && !leaving)

  const move = (next: OnboardingStep) => {
    setError(null)
    setSeen((index) => Math.max(index, stepIndex(next)))
    setWanted(next)
    props.onSaveSettings({ ...settings, onboarding: { step: next, work: answers.work.trim(), language: answers.language, ...(job === null ? {} : { job }) } })
  }
  const ask = (send: (requestId: string) => boolean, onAck?: () => void) => {
    setError(null)
    const sent = start(send, { ...(onAck === undefined ? {} : { onAck }), onNotice: (notice) => setError(notice.text), noticeInPlace: true })
    if (!sent) setError(OFFLINE)
  }
  const saveBot = (next: OnboardingStep) => {
    if (made !== undefined && edited === null) return move(next)
    if (draft === undefined || draft.name.trim() === '') return
    // A second pass changes the same bot, and keeps the apps it got in the meantime.
    const sent = made === undefined ? firstBotToCreate(draft) : { ...firstBotToCreate(draft), id: made.id, mcpServers: made.mcpServers }
    ask((requestId) => props.onSaveBot(sent, requestId), () => {
      setEdited(null)
      move(next)
    })
  }
  /** Every way on saves the step it leaves; going back never does. */
  const go = (next: OnboardingStep) => {
    if (pending) return
    const onward = stepIndex(next) > stepIndex(step)
    if (onward && step === 'you') {
      if (answers.name.trim() !== '') ask((requestId) => props.onSaveAboutYou({ ...answers, name: answers.name.trim(), work: answers.work.trim() }, requestId), () => move(next))
    } else if (onward && step === 'bot') saveBot(next)
    else move(next)
  }

  const page = useRef<HTMLDivElement>(null)
  const first = useRef(true)
  useEffect(() => {
    // Keyboard and screen reader users start at the top of the step that just opened.
    if (!first.current) page.current?.focus({ preventScroll: true })
    first.current = false
  }, [step])

  const face = (size: number, extra: { face?: 'waiting' } = {}) => bot === undefined ? null
    : <Avatar name={bot.name} color={safeHex(bot.color)} shape={bot.avatarShape} tone={bot.avatarTone} finish={bot.avatarFinish} size={size} {...extra} />
  const tiles: AppActions = {
    ...appActions,
    requestEvents,
    onConnect: (app) => { onConnectApp(app, made?.id) },
    onSetUp: (app, client, requestId) => onConnectApp(app, made?.id, requestId, client),
  }

  const form: Record<OnboardingStep, () => ReactNode> = {
    you: () => <YouStep answers={answers} memory={memory} pending={pending} error={error} onChange={setAnswers} onNext={() => go('subscriptions')} />,
    subscriptions: () => <SubscriptionsStep connections={connections} ready={ready} actions={subscriptions} onBack={() => go('you')} onNext={() => go('bot')} />,
    bot: () => (
      <BotStep
        draft={draft} job={job} models={models} made={made !== undefined} pending={pending} error={error}
        face={draft === undefined ? null : <div className="min-[1040px]:hidden"><BotFaceInForm draft={draft} onDraft={setEdited} /></div>}
        onDraft={setEdited} onJob={(next) => setJob(next?.id ?? null)} onBack={() => go('subscriptions')} onNext={() => go('connect')}
      />
    ),
    connect: () => (
      <ConnectStep
        apps={apps} suggested={FIRST_JOBS.find(({ id }) => id === job)?.apps ?? []} actions={tiles} composio={composio} requestEvents={requestEvents}
        onConnect={(app, requestId) => onConnectApp(app, made?.id, requestId)} onBack={() => go('bot')} onNext={() => go('permissions')}
      />
    ),
    permissions: () => (
      <PermissionsStep permissions={mac} name={botName} pending={pending} error={error} onBack={() => go('connect')} onNext={() => {
        if (made !== undefined) ask((requestId) => props.onBegin(made.id, requestId))
      }} />
    ),
  }
  const stage: Record<OnboardingStep, () => ReactNode> = {
    you: () => <YouStage answers={answers} memory={memory} files={aboutYou?.files ?? []} />,
    subscriptions: () => <SubscriptionsStage connections={connections} ready={ready} />,
    bot: () => <BotStage draft={draft} creating={pending} onDraft={setEdited} />,
    connect: () => <ConnectStage apps={apps ?? []} name={botName} face={face(124)} />,
    permissions: () => <PermissionsStage status={mac.status} name={botName} color={safeHex(bot?.color ?? '')} face={(size, asleep) => face(size, asleep ? { face: 'waiting' } : {})} />,
  }

  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        className="flex h-full overflow-hidden bg-frame text-text"
        data-onboarding={leaving ? 'leaving' : step}
        {...(leaving ? { inert: '' } : {})}
        initial={false}
        animate={{ opacity: leaving ? 0 : 1 }}
        transition={{ duration: 0.18, delay: leaving ? 0.5 : 0 }}
      >
        <motion.div
          className="relative w-full flex-none overflow-hidden min-[1040px]:w-[600px]"
          initial={false}
          animate={leaving ? { width: NAV_RAIL_WIDTH } : {}}
          transition={{ duration: 0.5, ease: EASE }}
        >
          <motion.div className="mx-auto flex h-full w-screen max-w-[600px] flex-col" initial={false} animate={{ opacity: leaving ? 0 : 1 }} transition={{ duration: 0.15 }}>
            <div className="drag-region flex h-10 flex-none items-center justify-end pr-5">
              {step === 'you' ? null : <motion.span layoutId="onboarding-logo" transition={{ duration: 0.45, ease: EASE }}><Logo size={26} /></motion.span>}
            </div>
            <div className="px-16 pt-4"><Steps step={step} reached={reached} onGo={go} /></div>
            {/* A fresh scroller per step, so a long one never leaves the next halfway down. */}
            <div key={step} className="min-h-0 flex-1 overflow-y-auto px-16 [scrollbar-width:none]">
              <motion.div
                ref={page}
                tabIndex={-1}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="flex min-h-full flex-col justify-center pt-6 pb-14 outline-none"
              >
                {form[step]()}
              </motion.div>
            </div>
          </motion.div>
        </motion.div>
        <motion.div
          className={`min-w-0 flex-1 flex-col pr-2 pb-2 ${leaving ? 'flex' : 'hidden min-[1040px]:flex'}`}
          initial={false}
          animate={{ paddingTop: leaving ? TOP_BAR_HEIGHT : 8 }}
          transition={{ duration: 0.5, ease: EASE }}
        >
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-frame bg-stage" data-onboarding-stage="">
            <motion.div className="flex-none bg-sidebar" initial={false} animate={{ width: leaving ? SIDEBAR_WIDTH : 0 }} transition={{ duration: 0.5, ease: EASE }} />
            <div className="relative min-w-0 flex-1">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={leaving ? 'chat' : step} className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
                  {leaving ? (
                    <div className="flex h-full flex-col items-center justify-center text-center">
                      {face(112)}
                      <p className="m-0 mt-4 text-[20px] font-medium">{botName}</p>
                    </div>
                  ) : stage[step]()}
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </motion.div>
      </motion.main>
    </MotionConfig>
  )
}

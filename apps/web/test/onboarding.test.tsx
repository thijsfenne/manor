import {
  CONNECT_APPS,
  DEFAULT_HOUSE_SETTINGS,
  type AppConnection,
  type AppConnectionState,
  type BotConfig,
  type BotDraft,
  type DesktopPermissionStatus,
  type HouseSettings,
  type ProviderConnection,
} from '@manor/contracts'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Onboarding, type OnboardingProps } from '../src/components/onboarding/Onboarding'
import { firstBotDraft, firstBotToCreate, firstModels, shuffled, usableProviders, withJob, FIRST_JOBS } from '../src/components/onboarding/firstBot'
import { useFirstRun } from '../src/components/onboarding/useFirstRun'
import type { RequestEvents } from '../src/useRequest'

vi.mock('motion/react', () => {
  const plain = (Tag: string) => ({ initial: _i, animate: _a, exit: _e, transition: _t, layoutId: _l, ...rest }: Record<string, unknown>) => <Tag {...rest} />
  return {
    motion: Object.fromEntries(['main', 'div', 'span', 'line', 'form', 'p', 'svg', 'path'].map((tag) => [tag, plain(tag)])),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    MotionConfig: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useReducedMotion: () => true,
  }
})
// The suite runs without a DOM; this is all the focus listener and the copy button need.
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
vi.mock('../src/components/Avatar', () => ({ Avatar: ({ name }: { name: string }) => <span>{name}</span> }))
vi.mock('../src/components/Modal', () => ({
  Modal: ({ children }: { children: React.ReactNode }) => <div role="dialog">{children}</div>,
  ModalFooter: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

const row = (provider: ProviderConnection['provider'], state: ProviderConnection['state'], over: Partial<ProviderConnection> = {}): ProviderConnection =>
  ({ provider, installed: state !== 'install', version: '1.0.0', signedIn: state === 'ready' ? true : state === 'attention' ? null : false, state, canSignIn: state !== 'install', canInstall: false, ...over })

const app = (id: string, state: AppConnectionState = 'idle', reason?: string): AppConnection =>
  ({ id, name: CONNECT_APPS.find((one) => one.id === id)?.name ?? id, state, ...(reason === undefined ? {} : { reason }) })

const madeBot = (over: Partial<BotConfig> = {}): BotConfig =>
  ({ ...firstBotToCreate(firstBotDraft('claude')), id: 'nora', mcpServers: [{ serverId: 'notion', autoApprove: false }], ...over }) as BotConfig

const at = (step: NonNullable<HouseSettings['onboarding']>['step'], over: Partial<NonNullable<HouseSettings['onboarding']>> = {}): HouseSettings =>
  ({ ...DEFAULT_HOUSE_SETTINGS, onboarding: { step, work: '', language: '', job: 'assistant', ...over } })

let page: ReactTestRenderer | undefined
afterEach(() => {
  act(() => page?.unmount())
  page = undefined
  vi.useRealTimers()
})

/** The page with a server that answers when the test says so. */
async function open(over: Partial<OnboardingProps> = {}) {
  const listeners = new Set<Parameters<RequestEvents['subscribe']>[0]>()
  const answer = (response: Parameters<Parameters<RequestEvents['subscribe']>[0]>[0]) => act(() => { for (const listen of [...listeners]) listen(response) })
  let props: OnboardingProps = {
    settings: DEFAULT_HOUSE_SETTINGS,
    profile: null,
    aboutYou: { memory: 'new', files: [] },
    connections: [row('claude', 'ready')],
    bots: [],
    apps: [app('apple-calendar'), app('notion')],
    composio: { live: true, hasKey: false, attached: false, onSaveKey: vi.fn(() => true) },
    permissions: undefined,
    requestEvents: { subscribe: (listen) => { listeners.add(listen); return () => listeners.delete(listen) } },
    subscriptions: { onCheck: vi.fn(), onSignIn: vi.fn(), onCancelSignIn: vi.fn(), onInstall: vi.fn() },
    appActions: { onCancel: vi.fn(), onRefresh: vi.fn() },
    onConnectApp: vi.fn(() => true),
    onAskAboutYou: vi.fn(),
    onSaveAboutYou: vi.fn(() => true),
    onSaveSettings: vi.fn(() => true),
    onSaveBot: vi.fn(() => true),
    onBegin: vi.fn(() => true),
    leaving: false,
    ...over,
  }
  await act(async () => { page = create(<Onboarding {...props} />) })
  return {
    props,
    update: async (next: Partial<OnboardingProps>) => {
      props = { ...props, ...next }
      await act(async () => { page!.update(<Onboarding {...props} />) })
    },
    ack: (requestId: string) => answer({ type: 'ack', requestId }),
    refuse: (requestId: string, text: string) => answer({ type: 'notice', kind: 'error', text, requestId } as never),
  }
}

const calls = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls
const lastCall = (fn: unknown) => calls(fn).at(-1)!
const words = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(words).join('')
const text = () => words(page!.root)
const step = () => page!.root.findByType('main').props['data-onboarding'] as string
const button = (label: string) => {
  const found = page!.root.findAllByType('button').find((node) => node.props['aria-label'] === label || words(node) === label)
  if (found === undefined) throw new Error(`no button "${label}" in ${page!.root.findAllByType('button').map((node) => node.props['aria-label'] ?? words(node)).join(' | ')}`)
  return found
}
const press = (label: string) => act(() => button(label).props.onClick())
const submit = () => act(() => page!.root.findByType('form').props.onSubmit({ preventDefault: () => undefined }))
const type = (placeholder: string, value: string) => act(() => page!.root.find((node) => (node.type === 'input' || node.type === 'textarea') && node.props.placeholder === placeholder).props.onChange({ target: { value } }))

describe('the first bot', () => {
  it('runs on the first provider that is ready, and one that is silent about its sign-in still counts', () => {
    expect(usableProviders([row('claude', 'sign_in'), row('grok', 'ready'), row('codex', 'ready')])).toEqual(['codex', 'grok'])
    expect(usableProviders([row('claude', 'attention'), row('grok', 'ready'), row('codex', 'install')])).toEqual(['grok', 'claude'])
    expect(usableProviders([row('codex', 'restricted'), row('claude', 'limit')])).toEqual([])
  })

  it('starts as a flat assistant on Opus 5.6 Medium, or on what another provider starts with', () => {
    expect(firstBotDraft('claude')).toMatchObject({ name: 'Nora', avatarFinish: 'flat', driver: 'claude', model: 'claude-opus-5-6', effort: 'medium', isCos: true, memoryScope: true })
    expect(firstBotDraft('codex')).toMatchObject({ driver: 'codex', model: 'gpt-6.1-sol', effort: 'medium' })
    expect(firstModels(['grok'])[0]?.model).toBe(firstBotDraft('grok').model)
  })

  it('routes as the catch-all when the job is left blank', () => {
    const created = firstBotToCreate({ ...firstBotDraft('claude'), name: ' Iris ', description: '' })
    expect(created).toMatchObject({ name: 'Iris', description: 'Takes anything not addressed to someone specific.' })
    expect(created.character).toContain('You are Iris')
    expect(created.character).not.toContain('Takes anything')
  })

  it('changes colour, shape and finish on every shuffle, and keeps words the user typed when a job is picked', () => {
    const draft = firstBotDraft('claude')
    for (let round = 0; round < 20; round += 1) {
      const next = shuffled(draft)
      expect(next.color).not.toBe(draft.color)
      expect(next.avatarFinish).not.toBe(draft.avatarFinish)
      expect(next.avatarShape).not.toBe(draft.avatarShape)
    }
    const research = FIRST_JOBS.find(({ id }) => id === 'research')!
    expect(withJob(draft, research)).toMatchObject({ name: 'Otis', description: research.text })
    expect(withJob({ ...draft, name: 'Iris' }, research)).toMatchObject({ name: 'Iris', description: research.text })
  })
})

describe('onboarding, about you', () => {
  it('needs a name, saves the answers, and moves on once they are saved', async () => {
    const { props, ack } = await open()
    expect(step()).toBe('you')
    expect(button('Continue').props.disabled).toBe(true)
    submit()
    expect(props.onSaveAboutYou).not.toHaveBeenCalled()

    type('Your first name', ' Robin ')
    type('I run a small design studio and teach on Fridays.', 'I teach.')
    press('English')
    submit()
    const [answers, requestId] = lastCall(props.onSaveAboutYou)
    expect(answers).toEqual({ name: 'Robin', work: 'I teach.', language: 'English' })
    expect(step()).toBe('you')
    ack(requestId)
    expect(step()).toBe('subscriptions')
    expect(lastCall(props.onSaveSettings)[0].onboarding).toEqual({ step: 'subscriptions', work: 'I teach.', language: 'English', job: 'assistant' })
  })

  it('stays on the step with the reason when the answers could not be saved', async () => {
    const { props, refuse } = await open({ profile: { name: 'Robin' } })
    submit()
    refuse(lastCall(props.onSaveAboutYou)[1], 'The disk is full.')
    expect(step()).toBe('you')
    expect(text()).toContain('The disk is full.')
  })

  it('asks only for the name when the memory folder is already the user’s own', async () => {
    await open({ aboutYou: { memory: 'yours', files: ['user-core.md'] } })
    expect(text()).toContain('Your memory folder already has notes.')
    expect(page!.root.findAllByType('textarea')).toHaveLength(0)
  })
})

describe('onboarding, subscriptions', () => {
  it('shows all four, waits for one that works, and signs in from the row', async () => {
    const rows = [row('claude', 'sign_in'), row('codex', 'restricted', { planEnded: true }), row('antigravity', 'install', { canInstall: true }), row('grok', 'install')]
    const { props, update } = await open({ settings: at('subscriptions'), connections: rows })
    expect(page!.root.findAll((node) => node.type === 'div' && node.props['data-provider'] !== undefined).map((node) => node.props['data-provider'])).toEqual(['claude', 'codex', 'antigravity', 'grok'])
    expect(text()).toContain('Signed in, but this plan has ended')
    expect(button('Continue').props.disabled).toBe(true)

    press('How to install')
    expect(text()).toContain('Install Grok Build from its website.')
    press('Install Antigravity')
    expect(props.subscriptions.onInstall).toHaveBeenCalledWith('antigravity')
    press('Sign in to Claude')
    expect(props.subscriptions.onSignIn).toHaveBeenCalledWith('claude')

    await update({ connections: [row('claude', 'signing_in'), ...rows.slice(1)] })
    press('Cancel Claude')
    expect(props.subscriptions.onCancelSignIn).toHaveBeenCalledWith('claude')
    await update({ connections: [row('claude', 'ready'), ...rows.slice(1)] })
    expect(button('Continue').props.disabled).toBe(false)
  })

  it('lets the user continue on a provider that did not say whether it is signed in', async () => {
    await open({ settings: at('subscriptions'), connections: [row('grok', 'attention', { canSignIn: false })] })
    expect(button('Continue').props.disabled).toBe(false)
  })

  it('asks for the rows and the apps again when the window comes back to the front', async () => {
    const { props } = await open()
    expect(props.subscriptions.onCheck).toHaveBeenCalledTimes(1)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(props.subscriptions.onCheck).toHaveBeenCalledTimes(2)
    expect(props.appActions.onRefresh).toHaveBeenCalledTimes(2)
    act(() => page!.unmount())
    window.dispatchEvent(new Event('focus'))
    expect(props.subscriptions.onCheck).toHaveBeenCalledTimes(2)
  })
})

describe('onboarding, the first bot', () => {
  it('creates the prefilled assistant and moves on when it is saved', async () => {
    const { props, ack, update } = await open({ settings: at('bot') })
    expect(button('Create Nora').props.type).toBe('submit')
    submit()
    const [draft, requestId] = lastCall(props.onSaveBot) as [BotDraft, string]
    expect(draft).toMatchObject({ name: 'Nora', model: 'claude-opus-5-6', effort: 'medium', avatarFinish: 'flat', isCos: true })
    expect(draft.id).toBeUndefined()
    await update({ bots: [madeBot()] })
    ack(requestId)
    expect(step()).toBe('connect')
  })

  it('changes the same bot on a second pass, and keeps the apps it got', async () => {
    const { props, ack } = await open({ settings: at('connect'), bots: [madeBot()] })
    press('First bot, done')
    // Nothing changed, so nothing is saved.
    submit()
    expect(props.onSaveBot).not.toHaveBeenCalled()
    expect(step()).toBe('connect')

    press('Back')
    act(() => page!.root.find((node) => node.type === 'input' && node.props.value === 'Nora').props.onChange({ target: { value: 'Iris' } }))
    submit()
    const [draft, requestId] = lastCall(props.onSaveBot) as [BotDraft, string]
    expect(draft).toMatchObject({ id: 'nora', name: 'Iris', mcpServers: [{ serverId: 'notion' }] })
    ack(requestId)
    expect(step()).toBe('connect')
  })
})

describe('onboarding, picking up again', () => {
  it('opens on the step it stood on, with its answers', async () => {
    await open({ settings: at('permissions'), bots: [madeBot()], profile: { name: 'Robin' } })
    expect(step()).toBe('permissions')
    press('About you, done')
    expect(page!.root.findByProps({ placeholder: 'Your first name' }).props.value).toBe('Robin')
  })

  it('goes back to the bot when the step it stood on has none', async () => {
    await open({ settings: at('permissions') })
    expect(step()).toBe('bot')
  })
})

describe('onboarding, connectors', () => {
  const here = { settings: at('connect'), bots: [madeBot()] }

  it('connects an app for the new bot, can be cancelled, and shows it on the stage', async () => {
    const { props, update } = await open(here)
    expect(text()).toContain('Nora has no apps yet')
    press('Connect, Notion')
    expect(lastCall(props.onConnectApp).slice(0, 2)).toEqual(['notion', 'nora'])

    await update({ apps: [app('apple-calendar'), app('notion', 'waiting')] })
    expect(text()).toContain('Finish signing in to Notion in your browser.')
    press('Cancel Notion')
    expect(props.appActions.onCancel).toHaveBeenCalledWith('notion')

    await update({ apps: [app('apple-calendar'), app('notion', 'connected')] })
    expect(button('Notion, connected').props.disabled).toBe(true)
    expect(text()).toContain('Nora can use 1 app')
    expect(text()).toContain('What changed on the project page this week?')
    press('Continue')
    expect(step()).toBe('permissions')
  })

  it('says why an app failed and lets the user try again or put it away', async () => {
    const { props } = await open({ ...here, apps: [app('notion', 'failed', 'Notion was not connected. The sign-in was refused.')] })
    expect(text()).toContain('Notion was not connected. The sign-in was refused.')
    press('Try again, Notion')
    expect(lastCall(props.onConnectApp)[0]).toBe('notion')
    press('Dismiss Notion')
    expect(props.appActions.onCancel).toHaveBeenCalledWith('notion')
  })

  it('keeps reading a refused macOS permission until it is on', async () => {
    vi.useFakeTimers()
    const { props, update } = await open({ ...here, apps: [app('apple-calendar', 'blocked', 'macOS did not give Manor access.')] })
    expect(text()).toContain('macOS did not give Manor access.')
    expect(button('Open settings, Apple Calendar')).toBeDefined()
    const before = calls(props.appActions.onRefresh).length
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100) })
    expect(calls(props.appActions.onRefresh).length).toBe(before + 1)
    await update({ apps: [app('apple-calendar', 'connected')] })
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100) })
    expect(calls(props.appActions.onRefresh).length).toBe(before + 1)
  })

  it('takes an address of another app and keeps the field open with the reason when it cannot start', async () => {
    const { props, ack, refuse } = await open(here)
    press('Another app')
    type('https://mcp.example.com', ' http://example.com ')
    submit()
    const [address, botId, requestId] = lastCall(props.onConnectApp)
    expect([address, botId]).toEqual(['http://example.com', 'nora'])
    refuse(requestId, 'Use an https address.')
    expect(text()).toContain('Use an https address.')
    submit()
    ack(lastCall(props.onConnectApp)[2])
    expect(page!.root.findAllByProps({ 'aria-label': 'MCP address' })).toHaveLength(0)
  })

  const googleFile = (content: string) => ({ size: content.length, text: async () => content })
  const choose = (content: string) => act(async () => {
    page!.root.findByProps({ type: 'file' }).props.onChange({ target: { files: [googleFile(content)], value: 'x' } })
  })

  it('sets up Google with the file from Google, and says so when it is another file', async () => {
    const gmail: AppConnection = { ...app('gmail'), setup: 'needed' }
    const { props, ack, refuse } = await open({ ...here, apps: [gmail] })
    press('Connect, Gmail')
    expect(props.onConnectApp).not.toHaveBeenCalled()
    expect(page!.root.findAllByType('a').map((link) => link.props.href)).toEqual([expect.stringContaining('console.cloud.google.com')])

    await choose('')
    expect(text()).toContain('That is not the file from Google.')
    expect(props.onConnectApp).not.toHaveBeenCalled()

    await choose('{"web":{}}')
    const [id, botId, requestId, client] = lastCall(props.onConnectApp)
    expect([id, botId, client]).toEqual(['gmail', 'nora', '{"web":{}}'])
    refuse(requestId, 'That file is for a web app.')
    expect(text()).toContain('That file is for a web app.')

    await choose('{"installed":{}}')
    ack(lastCall(props.onConnectApp)[2])
    expect(page!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it('signs in with the setup Manor kept after a sign-in that failed, and without a dialog once it worked', async () => {
    const drive = app('google-drive', 'failed', 'Google Drive was not connected. The sign-in was cancelled.')
    const { props, update } = await open({ ...here, apps: [{ ...drive, setup: 'saved' }] })
    press('Try again, Google Drive')
    press('Sign in')
    expect(lastCall(props.onConnectApp)).toEqual(['google-drive', 'nora'])
    expect(page!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
    await update({ apps: [app('google-calendar')] })
    press('Connect, Google Calendar')
    expect(lastCall(props.onConnectApp)).toEqual(['google-calendar', 'nora'])
  })

  it('hands over the client ID of the user’s own Slack app', async () => {
    const { props } = await open({ ...here, apps: [{ ...app('slack'), setup: 'needed' }] })
    press('Connect, Slack')
    type('1234567890.1234567890', ' 12.34 ')
    submit()
    const [id, , , client] = lastCall(props.onConnectApp)
    expect([id, client]).toEqual(['slack', '12.34'])
  })

  it('shows GitHub’s code while it waits, again after it was closed, and cancels from there', async () => {
    const { props, update } = await open({ ...here, apps: [app('github')] })
    press('Connect, GitHub')
    await update({ apps: [app('github', 'waiting')] })
    expect(page!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
    await update({ apps: [{ ...app('github', 'waiting'), code: 'WDJB-MJHT' }] })
    expect(text()).toContain('WDJB-MJHT')
    expect(page!.root.findByType('a').props.href).toBe('https://github.com/login/device')
    press('Cancel')
    expect(props.appActions.onCancel).toHaveBeenCalledWith('github')
    expect(text()).not.toContain('WDJB-MJHT')
    press('Show code GitHub')
    expect(text()).toContain('WDJB-MJHT')
    await update({ apps: [app('github', 'connected')] })
    expect(page!.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it('gives the bot the Composio apps, after the key when there is none yet', async () => {
    const { props, update, ack } = await open(here)
    press('Add your key')
    act(() => page!.root.find((node) => node.type === 'input').props.onChange({ target: { value: 'ck_example' } }))
    submit()
    const [key, saving] = lastCall(props.composio.onSaveKey)
    expect(key).toBe('ck_example')
    expect(props.onConnectApp).not.toHaveBeenCalled()
    ack(saving)
    expect(lastCall(props.onConnectApp).slice(0, 2)).toEqual(['composio', 'nora'])
    ack(lastCall(props.onConnectApp)[2])
    await update({ composio: { ...props.composio, hasKey: true, attached: true } })
    expect(text()).toContain('Your bot can use the apps you connected in Composio.')
  })
})

describe('onboarding, permissions', () => {
  const here = { settings: at('permissions'), bots: [madeBot()] }
  const bridge = (status: DesktopPermissionStatus) => ({ status: vi.fn(async () => status), open: vi.fn(async () => undefined) })

  it('starts the first chat without any permission, once', async () => {
    const permissions = bridge({ 'accessibility': 'not-granted', 'screen-recording': 'not-granted' })
    const { props } = await open({ ...here, permissions })
    expect(text()).toContain('Nora cannot see your screen')
    act(() => button('Open settings for Accessibility').props.onClick())
    expect(permissions.open).toHaveBeenCalledWith('accessibility')
    press('Skip for now')
    press('Skip for now')
    expect(calls(props.onBegin)).toHaveLength(1)
    expect(lastCall(props.onBegin)[0]).toBe('nora')
  })

  it('reads what macOS really granted', async () => {
    await open({ ...here, permissions: bridge({ 'accessibility': 'granted', 'screen-recording': 'granted' }) })
    expect(page!.root.findAll((node) => node.type === 'div' && node.props['data-state'] === 'granted')).toHaveLength(2)
    expect(button('Start with Nora')).toBeDefined()
  })
})

describe('useFirstRun', () => {
  let state: { shown: boolean; leaving: boolean }
  const done = vi.fn()
  function Probe({ isOpen }: { isOpen: boolean }) {
    state = useFirstRun(isOpen, done)
    return null
  }

  it('never shows for a house that is not on its first run', () => {
    act(() => { page = create(<Probe isOpen={false} />) })
    expect(state).toEqual({ shown: false, leaving: false })
    expect(done).not.toHaveBeenCalled()
  })

  it('opens the first chat once and then moves out of its way', async () => {
    vi.useFakeTimers()
    act(() => { page = create(<Probe isOpen />) })
    expect(state).toEqual({ shown: true, leaving: false })
    act(() => page!.update(<Probe isOpen={false} />))
    expect(state).toEqual({ shown: true, leaving: true })
    expect(done).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(state).toEqual({ shown: false, leaving: false })
  })
})

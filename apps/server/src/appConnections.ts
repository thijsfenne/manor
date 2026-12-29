import {
  CONNECT_APPS,
  mcpHttpUrl,
  parseHttpMcpUrl,
  type AppConnection,
  type BotConfig,
  type ConnectApp,
  type McpServerConfig,
  type McpServerDraft,
  type OwnClientProvider,
  type ServerMessage,
} from '@manor/contracts'
import { COMPOSIO_MCP_NAME } from './mcp/composioAttachment.js'
import { eventkitHelper } from './mcp/eventkit.js'
import { FIGMA_MCP_NAME, figmaMcpDraft } from './mcp/figmaAttachment.js'
import { isOauthRequired } from './mcp/oauth.js'
import type { McpProbeResult } from './mcp/probeResult.js'

export type AppleAccess = 'granted' | 'denied' | 'restricted' | 'undetermined'
export type AppleApp = 'calendar' | 'reminders'

/** What reaches outside Manor: the browser, macOS and the app's own server. The spike's are in memory. */
export interface AppConnectionPorts {
  /** Opens the sign-in and waits for it. Rejects with a reason a person can read; an abort rejects too. */
  signIn: (url: string, signal: AbortSignal, onCode: (code: string) => void) => Promise<void>
  /** Whether a catalogue app can be connected here at all; one that cannot has no tile. */
  offers: (app: string) => boolean
  /** The user's own registrations. `save` rejects one it cannot use, with a reason a person can read. */
  ownClients: { has: (provider: OwnClientProvider) => boolean; save: (provider: OwnClientProvider, given: string) => Promise<void> }
  /** `request` may show the macOS prompt and then waits for the answer; `status` never shows one. */
  appleAccess: (helper: string, app: AppleApp, ask: 'request' | 'status') => Promise<AppleAccess>
  /** The row an Apple app gets here, undefined on a host that cannot reach it. */
  appleDraft: (app: AppleApp) => McpServerDraft | undefined
  probe: (draft: McpServerDraft) => Promise<McpProbeResult>
}

interface AppConnectionDeps {
  ports: AppConnectionPorts
  servers: () => readonly McpServerConfig[]
  bots: () => readonly BotConfig[]
  /** Saves a probed row and tells every client. */
  register: (draft: McpServerDraft, probed: McpProbeResult) => Promise<McpServerConfig>
  saveBot: (bot: BotConfig) => Promise<void>
  broadcast: (message: ServerMessage) => void
}

/** One click on Connect. A newer one for the same app, a cancel or its own end replaces it. */
interface Attempt {
  name: string
  state: 'waiting' | 'failed' | 'blocked'
  reason?: string
  /** What the user types at the provider to finish. */
  code?: string
  botId?: string
  stop: AbortController
}

const APPLE: Readonly<Record<string, AppleApp>> = { 'apple-calendar': 'calendar', 'apple-reminders': 'reminders' }

const catalogueApp = (id: string): ConnectApp | undefined => CONNECT_APPS.find((app) => app.id === id)
const catalogueUrl = (url: string): ConnectApp | undefined => CONNECT_APPS.find((app: ConnectApp) => app.url === url)

/**
 * The apps a user connects with one click, in the onboarding and on the Connectors page.
 * The registry row is the only record of a connection, so everything connected here is
 * managed there; this holds the attempts still running and how the last one ended.
 */
export class AppConnections {
  private readonly attempts = new Map<string, Attempt>()
  /** What macOS last said about each Apple app that has a row. */
  private readonly access = new Map<string, AppleAccess>()
  /** One row and one bot change at a time: two sign-ins may land together. */
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: AppConnectionDeps) {}

  document(): ServerMessage {
    const shown = new Map<string, AppConnection>()
    const add = (id: string, name: string) => shown.set(id, this.describe(id, name))
    for (const app of CONNECT_APPS) {
      const offered = APPLE[app.id] === undefined ? this.deps.ports.offers(app.id) : this.appleDraft(app.id) !== undefined
      if (offered || this.row(app.id) !== undefined) add(app.id, app.name)
    }
    // Servers added by their address, here or in the connector settings.
    for (const server of this.deps.servers()) {
      const url = mcpHttpUrl(server)
      if (url !== undefined && server.name !== COMPOSIO_MCP_NAME && catalogueUrl(url) === undefined) add(url, new URL(url).host)
    }
    for (const [id, attempt] of this.attempts) if (!shown.has(id)) add(id, attempt.name)
    return { type: 'app_connections', apps: [...shown.values()] }
  }

  /** The names of what one bot can reach, as its introduction may use them. */
  namesFor(bot: BotConfig): string[] {
    const attached = new Set(bot.mcpServers.map(({ serverId }) => serverId))
    return this.deps.servers().filter((server) => attached.has(server.id) && server.unavailable === undefined).flatMap((server) => {
      if (server.name === COMPOSIO_MCP_NAME) return (server.connectedApps ?? []).map(({ toolkit }) => toolkit)
      const url = mcpHttpUrl(server)
      const app = CONNECT_APPS.find((candidate) => candidate.id === server.name)
      return [app?.name ?? (url === undefined ? server.name : new URL(url).host)]
    })
  }

  /** Reads the macOS permissions again. One switched on in System Settings finishes its connection. */
  async refresh(): Promise<void> {
    await Promise.all(Object.entries(APPLE).map(async ([id, app]) => {
      const attempt = this.attempts.get(id)
      const row = this.row(id)
      // A row that reads through a separate CLI has no permission of ours to look at.
      const helper = eventkitHelper((row ?? this.appleDraft(id))?.args ?? [])
      if (helper === undefined || (row === undefined && attempt?.state !== 'blocked')) return
      const access = await this.deps.ports.appleAccess(helper, app, 'status').catch(() => undefined)
      if (access === undefined) return
      this.access.set(id, access)
      if (access === 'granted' && attempt?.state === 'blocked') await this.connect(id, attempt.botId)
    }))
    this.broadcast()
  }

  /**
   * Starts one attempt; its outcome is broadcast. Rejects an address that cannot be one, and
   * a missing or unusable registration (`client`) for an app that needs the user's own.
   */
  async connect(app: string, botId?: string, client?: string): Promise<void> {
    if (app === COMPOSIO_MCP_NAME) {
      const row = this.deps.servers().find((server) => server.name === COMPOSIO_MCP_NAME && server.unavailable === undefined)
      if (row === undefined) throw new Error('Add your Composio key first.')
      return this.attach(row, botId)
    }
    const target = this.target(app)
    const provider = catalogueApp(target.id)?.ownClient
    if (provider !== undefined && client !== undefined) await this.deps.ports.ownClients.save(provider, client)
    else if (provider !== undefined && !this.deps.ports.ownClients.has(provider)) throw new Error(`${target.name} needs a one-time setup first.`)
    this.attempts.get(target.id)?.stop.abort()
    const attempt: Attempt = { name: target.name, state: 'waiting', stop: new AbortController(), ...(botId === undefined ? {} : { botId }) }
    this.attempts.set(target.id, attempt)
    this.broadcast()
    void this.run(target, attempt)
  }

  /** The user gave up on a running attempt, or put a failed one away. */
  cancel(id: string): void {
    const attempt = this.attempts.get(id)
    if (attempt === undefined) return
    attempt.stop.abort()
    this.attempts.delete(id)
    this.broadcast()
  }

  private async run(target: { id: string; name: string; draft: McpServerDraft }, attempt: Attempt): Promise<void> {
    const current = () => this.attempts.get(target.id) === attempt
    try {
      const existing = this.row(target.id)
      const draft = existing === undefined ? target.draft : { ...existing, id: existing.id }
      const refused = await this.unlock(target.id, draft, attempt.stop.signal)
      if (!current()) return
      if (refused !== undefined) {
        Object.assign(attempt, { state: 'blocked', reason: refused })
        return
      }
      const probed = await this.probe(draft, attempt.stop.signal, (code) => {
        attempt.code = code
        if (current()) this.broadcast()
      })
      await this.exclusive(async () => {
        // Cancelled while it waited its turn: nothing is saved for a connection the user dropped.
        if (!current()) return
        const row = await this.deps.register(existing === undefined ? { ...draft, name: this.freeName(draft.name) } : draft, probed)
        await this.attachNow(row, attempt.botId)
        if (current()) this.attempts.delete(target.id)
      })
    } catch (error: unknown) {
      if (!current()) return
      Object.assign(attempt, { state: 'failed', reason: explain(error, target.name, mcpHttpUrl(target.draft)) })
    } finally {
      this.broadcast()
    }
  }

  /** The macOS permission, when this row needs one. Answers why it was refused. */
  private async unlock(id: string, draft: McpServerDraft, signal: AbortSignal): Promise<string | undefined> {
    const helper = eventkitHelper(draft.args)
    const app = APPLE[id]
    if (helper === undefined || app === undefined) return undefined
    const access = await this.deps.ports.appleAccess(helper, app, 'request')
    if (signal.aborted) return undefined
    this.access.set(id, access)
    return refusal(access, app)
  }

  private async probe(draft: McpServerDraft, signal: AbortSignal, onCode: (code: string) => void): Promise<McpProbeResult> {
    try {
      return await this.deps.ports.probe(draft)
    } catch (error: unknown) {
      const url = mcpHttpUrl(draft)
      if (url === undefined || !isOauthRequired(error)) throw error
      signal.throwIfAborted()
      await this.deps.ports.signIn(url, signal, onCode)
      return this.deps.ports.probe(draft)
    }
  }

  private target(app: string): { id: string; name: string; draft: McpServerDraft } {
    const known = catalogueApp(app) ?? (URL.canParse(app) ? catalogueUrl(app) : undefined)
    if (known !== undefined) {
      if (known.url !== undefined && this.row(known.id) === undefined && !this.deps.ports.offers(known.id)) throw new Error(`${known.name} cannot be connected yet.`)
      const draft = this.row(known.id) ?? (known.id === FIGMA_MCP_NAME ? figmaMcpDraft() : known.url === undefined
        ? this.appleDraft(known.id)
        : httpDraft(known.id, known.url, known.description ?? ''))
      if (draft === undefined) throw new Error(`${known.name} can only be connected in the Manor app on a Mac.`)
      return { id: known.id, name: known.name, draft }
    }
    const checked = parseHttpMcpUrl(app)
    if (!checked.ok) throw new Error(checked.message)
    const { url } = checked
    const { host, protocol, hostname } = new URL(url)
    if (protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) throw new Error('Use an address that starts with https.')
    return { id: url, name: host, draft: httpDraft(addressName(hostname), url, `Connected by its address, ${host}.`) }
  }

  private appleDraft(id: string): McpServerDraft | undefined {
    const app = APPLE[id]
    return app === undefined ? undefined : this.deps.ports.appleDraft(app)
  }

  /** The row that is this app: by address, or by name for the Apple apps. */
  private row(id: string): McpServerConfig | undefined {
    const url = catalogueApp(id)?.url ?? (APPLE[id] === undefined ? id : undefined)
    return this.deps.servers().find((server) => url === undefined ? server.name === id : mcpHttpUrl(server) === url)
  }

  private describe(id: string, name: string): AppConnection {
    const attempt = this.attempts.get(id)
    if (attempt !== undefined) {
      const { state, reason, code } = attempt
      return {
        id, name, state,
        ...(reason === undefined ? {} : { reason }),
        ...(code === undefined || state !== 'waiting' ? {} : { code }),
        ...(state === 'failed' ? this.setup(id, true) : {}),
      }
    }
    const row = this.row(id)
    // A row saved before anybody signed in knows no schemas yet.
    if (row === undefined || row.unavailable !== undefined || row.schemaChars === 0) return { id, name, state: 'idle', ...this.setup(id, false) }
    const app = APPLE[id]
    const reason = app === undefined || eventkitHelper(row.args) === undefined ? undefined : refusal(this.access.get(id), app)
    return { id, name, serverId: row.id, state: reason === undefined ? 'connected' : 'blocked', ...(reason === undefined ? {} : { reason }) }
  }

  /** What stands between this app and a sign-in with the user's own registration, if anything. */
  private setup(id: string, failed: boolean): Pick<AppConnection, 'setup'> {
    const provider = catalogueApp(id)?.ownClient
    if (provider === undefined) return {}
    if (!this.deps.ports.ownClients.has(provider)) return { setup: 'needed' }
    // A registration that got one app in is good; before that, the user may have to swap it.
    const proven = CONNECT_APPS.some((app: ConnectApp) => app.ownClient === provider && (this.row(app.id)?.schemaChars ?? 0) > 0)
    return failed || !proven ? { setup: 'saved' } : {}
  }

  /** Free of every other row, so two connectors never share a tool prefix. */
  private freeName(name: string): string {
    const taken = new Set(this.deps.servers().map((server) => server.name))
    if (!taken.has(name)) return name
    let count = 2
    while (taken.has(`${name}-${count}`)) count += 1
    return `${name}-${count}`
  }

  private attach(row: McpServerConfig, botId: string | undefined): Promise<void> {
    return this.exclusive(() => this.attachNow(row, botId))
  }

  private async attachNow(row: McpServerConfig, botId: string | undefined): Promise<void> {
    const bot = botId === undefined ? undefined : this.deps.bots().find((candidate) => candidate.id === botId)
    if (bot === undefined || bot.mcpServers.some(({ serverId }) => serverId === row.id)) return
    await this.deps.saveBot({ ...bot, mcpServers: [...bot.mcpServers, { serverId: row.id, disabledTools: [] }] })
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.saving.then(work)
    this.saving = next.catch(() => undefined)
    return next
  }

  private broadcast(): void {
    this.deps.broadcast(this.document())
  }
}

const httpDraft = (name: string, url: string, description: string): McpServerDraft => ({
  name, url, description, command: '', args: [], envKeys: [], writes: true, effectPolicy: 'confirm_writes',
})

/**
 * The whole host, so a server cannot take a name whose reads or writes Manor trusts:
 * those rules go by connector name, and `mail.example.com` must not become `mail`.
 */
const addressName = (hostname: string): string =>
  `at-${hostname.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

function refusal(access: AppleAccess | undefined, app: AppleApp): string | undefined {
  if (access === 'restricted') return 'This Mac is managed, and its settings do not allow it.'
  if (access !== 'denied') return undefined
  return `macOS did not give Manor access. Switch on Manor under ${app === 'calendar' ? 'Calendars' : 'Reminders'} in System Settings.`
}

/** Why it failed, for the person who clicked: the app by its name, where the error has its address. */
function explain(error: unknown, name: string, url: string | undefined): string {
  const raw = error instanceof Error ? error.message : ''
  const message = url === undefined ? raw : raw.replaceAll(url, name)
  if (isOauthRequired(error)) return `${name} did not accept the sign-in.`
  if (/did not speak MCP|was not JSON|no JSON payload/.test(message)) return `${name} is not an MCP address.`
  if (/could not reach|did not answer within/.test(message)) return `${name} did not answer.`
  if (message === '') return `${name} could not be connected.`
  // Two apps can fail at once, so every reason names its own.
  return (message.includes(name) ? message : `${name} was not connected. ${message}`).slice(0, 300)
}

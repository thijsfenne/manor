import type { AppConnection, BotConfig, McpServerConfig, McpServerDraft, ServerMessage } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { AppConnections, type AppConnectionPorts, type AppleAccess } from '../src/appConnections.js'
import { appleCalendarMcpDraft } from '../src/mcp/calendarRegistration.js'
import { remindersMcpDraft } from '../src/mcp/remindersRegistration.js'
import { cosRoster } from './helpers.js'

const NOTION = 'https://mcp.notion.com/mcp'
const oauthRequired = (url: string) => new Error(`${url} requires OAuth (HTTP 401)`)
const answered = { tools: ['search'], readOnlyTools: [], schemaChars: 900 }

/** The registry and the roster as the service keeps them; everything outside Manor is a port. */
function harness(ports: Partial<AppConnectionPorts> = {}, rows: McpServerConfig[] = []) {
  let bots: BotConfig[] = [...cosRoster]
  const signedIn = new Set<string>()
  const sent: AppConnection[][] = []
  const live: AppConnectionPorts = {
    signIn: vi.fn(async (url: string) => { signedIn.add(url) }),
    appleAccess: vi.fn(async (): Promise<AppleAccess> => 'granted'),
    appleDraft: (app) => app === 'calendar' ? appleCalendarMcpDraft('/helper') : remindersMcpDraft({}, '/helper'),
    probe: vi.fn(async (draft: McpServerDraft) => {
      if (draft.url !== undefined && draft.url !== '' && !signedIn.has(draft.url)) throw oauthRequired(draft.url)
      return answered
    }),
    ...ports,
  }
  const apps = new AppConnections({
    ports: live,
    servers: () => rows,
    bots: () => bots,
    register: async (draft, probed) => {
      const row = { ...draft, ...probed, id: draft.id ?? draft.name } as McpServerConfig
      rows = [...rows.filter((server) => server.id !== row.id), row]
      return row
    },
    saveBot: async (bot) => { bots = bots.map((held) => held.id === bot.id ? bot : held) },
    broadcast: (message: ServerMessage) => { if (message.type === 'app_connections') sent.push(message.apps) },
  })
  const state = (id: string) => {
    const document = apps.document()
    return document.type === 'app_connections' ? document.apps.find((app) => app.id === id) : undefined
  }
  const settled = (id: string) => vi.waitFor(() => {
    const now = state(id)
    if (now === undefined || now.state === 'waiting') throw new Error('still waiting')
    return now
  })
  return { apps, live, state, settled, sent, rows: () => rows, bot: () => bots[0]!, signedIn }
}

describe('connecting an app', () => {
  it('signs in, saves the row and gives it to the bot that asked', async () => {
    const h = harness()
    expect(h.state('notion')).toMatchObject({ name: 'Notion', state: 'idle' })
    await h.apps.connect('notion', h.bot().id)
    expect(h.state('notion')?.state).toBe('waiting')
    expect(await h.settled('notion')).toMatchObject({ state: 'connected', serverId: 'notion' })
    expect(h.live.signIn).toHaveBeenCalledWith(NOTION, expect.anything())
    expect(h.bot().mcpServers).toContainEqual({ serverId: 'notion', disabledTools: [] })
    expect(h.apps.namesFor(h.bot())).toContain('Notion')
  })

  it('keeps every bot and connector when two sign-ins land together', async () => {
    const h = harness()
    await Promise.all([h.apps.connect('notion', h.bot().id), h.apps.connect('linear', h.bot().id)])
    await Promise.all([h.settled('notion'), h.settled('linear')])
    expect(h.bot().mcpServers.map(({ serverId }) => serverId)).toEqual(expect.arrayContaining(['notion', 'linear']))
  })

  it('leaves nothing behind when the user cancels, also when the sign-in lands after that', async () => {
    let land: () => void = () => undefined
    const signIn = vi.fn((_url: string, signal: AbortSignal) => new Promise<void>((resolve) => { land = () => { expect(signal.aborted).toBe(true); resolve() } }))
    const h = harness({ signIn, probe: vi.fn().mockRejectedValueOnce(oauthRequired(NOTION)).mockResolvedValue(answered) })
    await h.apps.connect('notion', h.bot().id)
    await vi.waitFor(() => expect(signIn).toHaveBeenCalled())
    h.apps.cancel('notion')
    expect(h.state('notion')?.state).toBe('idle')
    land()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(h.rows()).toEqual([])
    expect(h.state('notion')?.state).toBe('idle')
  })

  it('says why a sign-in failed, saves nothing and can be tried again', async () => {
    const signIn = vi.fn().mockRejectedValueOnce(new Error('The sign-in was refused.'))
    const h = harness({ signIn, probe: vi.fn().mockRejectedValueOnce(oauthRequired(NOTION)).mockResolvedValue(answered) })
    await h.apps.connect('notion')
    expect(await h.settled('notion')).toEqual({ id: 'notion', name: 'Notion', state: 'failed', reason: 'Notion was not connected. The sign-in was refused.' })
    expect(h.rows()).toEqual([])
    await h.apps.connect('notion')
    expect((await h.settled('notion')).state).toBe('connected')
  })

  it('connects an app again on the row it has', async () => {
    const existing = { id: 'row-1', name: 'my-notion', url: NOTION, command: '', args: [], envKeys: [], tools: [], readOnlyTools: [], description: '', writes: true, effectPolicy: 'confirm_writes', schemaChars: 0 } as McpServerConfig
    const h = harness({}, [existing])
    expect(h.state('notion')?.state).toBe('idle')
    await h.apps.connect('notion')
    expect(await h.settled('notion')).toMatchObject({ state: 'connected', serverId: 'row-1' })
    expect(h.rows()).toHaveLength(1)
    expect(h.rows()[0]?.name).toBe('my-notion')
  })
})

describe('connecting an MCP address', () => {
  it('names the row after the whole host, never after a connector whose rules Manor trusts', async () => {
    const h = harness()
    await h.apps.connect('https://mail.example.com/mcp')
    expect(await h.settled('https://mail.example.com/mcp')).toMatchObject({ name: 'mail.example.com', state: 'connected' })
    expect(h.rows()[0]?.name).toBe('at-mail-example-com')
    // A second address on that host is a connector of its own.
    await h.apps.connect('https://mail.example.com/other')
    await h.settled('https://mail.example.com/other')
    expect(h.rows().map(({ name }) => name)).toEqual(['at-mail-example-com', 'at-mail-example-com-2'])
  })

  it('treats a known app pasted by its address as that app', async () => {
    const h = harness()
    await h.apps.connect(NOTION)
    expect((await h.settled('notion')).state).toBe('connected')
  })

  it.each(['nonsense', 'ftp://example.com/mcp', 'http://example.com/mcp'])('refuses %s before anything is opened', async (address) => {
    const h = harness()
    await expect(h.apps.connect(address)).rejects.toThrow()
    expect(h.live.probe).not.toHaveBeenCalled()
  })

  it('says so when the page there is not an MCP server', async () => {
    const h = harness({ probe: vi.fn().mockRejectedValue(new Error('https://example.com/ did not speak MCP (HTTP 200)')) })
    await h.apps.connect('https://example.com/')
    expect(await h.settled('https://example.com/')).toMatchObject({ state: 'failed', reason: 'example.com is not an MCP address.' })
  })
})

describe('the Apple apps', () => {
  it('asks macOS once and connects when the user allows it', async () => {
    const h = harness()
    await h.apps.connect('apple-calendar', h.bot().id)
    expect((await h.settled('apple-calendar')).state).toBe('connected')
    expect(h.live.appleAccess).toHaveBeenCalledWith('/helper', 'calendar', 'request')
    expect(h.live.signIn).not.toHaveBeenCalled()
  })

  it('explains a refusal and finishes once the switch in System Settings is on', async () => {
    let access: AppleAccess = 'denied'
    const h = harness({ appleAccess: async () => access })
    await h.apps.connect('apple-reminders', h.bot().id)
    const blocked = await h.settled('apple-reminders')
    expect(blocked.state).toBe('blocked')
    expect(blocked.reason).toContain('Reminders in System Settings')
    expect(h.rows()).toEqual([])
    await h.apps.refresh()
    expect(h.state('apple-reminders')?.state).toBe('blocked')
    access = 'granted'
    await h.apps.refresh()
    expect((await h.settled('apple-reminders')).state).toBe('connected')
    expect(h.bot().mcpServers.map(({ serverId }) => serverId)).toContain('apple-reminders')
  })

  it('shows a permission taken back later, without a prompt', async () => {
    let access: AppleAccess = 'granted'
    const appleAccess = vi.fn(async () => access)
    const h = harness({ appleAccess })
    await h.apps.connect('apple-calendar')
    await h.settled('apple-calendar')
    access = 'denied'
    await h.apps.refresh()
    expect(h.state('apple-calendar')?.state).toBe('blocked')
    expect(appleAccess).toHaveBeenLastCalledWith('/helper', 'calendar', 'status')
  })

  it('leaves out an app this host cannot reach', () => {
    const h = harness({ appleDraft: () => undefined })
    expect(h.state('apple-calendar')).toBeUndefined()
    expect(h.state('notion')).toBeDefined()
  })

  it('counts a Reminders connector the user already had and never asks macOS for it', async () => {
    const remctl = { ...remindersMcpDraft({}, undefined), id: 'r', tools: ['list_reminders'], readOnlyTools: [], schemaChars: 700 } as McpServerConfig
    const row = { ...remctl, args: remctl.args.filter((arg) => arg !== '--eventkit' && arg !== '/helper') }
    const h = harness({}, [row])
    await h.apps.refresh()
    expect(h.state('apple-reminders')).toMatchObject({ state: 'connected', serverId: 'r' })
    expect(h.live.appleAccess).not.toHaveBeenCalled()
  })
})

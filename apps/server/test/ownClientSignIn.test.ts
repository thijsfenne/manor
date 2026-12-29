import { mkdtempSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CONNECT_APPS } from '@manor/contracts'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { liveAppConnectionPorts } from '../src/appConnectionPorts.js'
import { accessTokenFor, beginMcpOAuth, oauthDir, readMcpOAuthTokens, type McpOAuthResult } from '../src/mcp/oauth.js'
import { hasOwnClient, readOwnClient, saveOwnClient } from '../src/mcp/ownClients.js'
import { probeMcpServer } from '../src/mcp/probe.js'

const urlOf = (id: string) => CONNECT_APPS.flatMap((app) => app.id === id && 'url' in app ? [app.url] : [])[0]!
const GMAIL = urlOf('gmail')
const GITHUB = urlOf('github')
const SLACK = urlOf('slack')
const GOOGLE_FILE = JSON.stringify({ installed: { client_id: '1-abc.apps.googleusercontent.com', client_secret: 'made-up', redirect_uris: ['http://localhost'] } })

let home: string
beforeEach(() => { home = mkdtempSync(path.join(tmpdir(), 'manor-own-client-')) })

type Answer = Record<string, unknown> | (() => Response)
interface Asked { url: string; fields: Record<string, string> }

/** The providers' addresses answer from here; the callback on this Mac stays real. */
function providers(answers: Record<string, Answer | Answer[]>) {
  const asked: Asked[] = []
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) return real(input, init)
    asked.push({ url, fields: init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : {} })
    const answer = answers[url]
    const next = Array.isArray(answer) ? answer.length > 1 ? answer.shift() : answer[0] : answer
    if (next === undefined) return new Response(null, { status: 404 })
    return typeof next === 'function' ? next() : Response.json(next)
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  return asked
}

const signIn = async (resource: string, options: { signal?: AbortSignal; onCode?: (code: string) => void } = {}) => {
  let end: (result: McpOAuthResult) => void = () => undefined
  const result = new Promise<McpOAuthResult>((resolve) => { end = resolve })
  const opened = vi.fn(async () => undefined)
  const { authorizationUrl } = await beginMcpOAuth(resource, { ...options, home, open: opened, onResult: end })
  const page = new URL(authorizationUrl)
  const answer = (fields: Record<string, string>) =>
    fetch(`${page.searchParams.get('redirect_uri')}?${new URLSearchParams({ state: page.searchParams.get('state') ?? '', ...fields })}`)
  return { page, opened, result, answer }
}

const google = (token: Answer | Answer[]) => providers({
  'https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/mcp/v1self': { resource: GMAIL, authorization_servers: ['https://accounts.google.com/'] },
  'https://accounts.google.com/.well-known/openid-configuration': {
    issuer: 'https://accounts.google.com', authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_endpoint: 'https://oauth2.googleapis.com/token', token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
  },
  'https://oauth2.googleapis.com/token': token,
})

describe('the user’s own registration', () => {
  it('is kept owner-only and read back', async () => {
    const dir = oauthDir(home)
    expect(hasOwnClient(dir, 'google')).toBe(false)
    await saveOwnClient(dir, 'google', GOOGLE_FILE)
    expect(await readOwnClient(dir, 'google')).toEqual({ clientId: '1-abc.apps.googleusercontent.com', clientSecret: 'made-up' })
    expect(readdirSync(dir)).toEqual(['client-google.json'])
    expect(statSync(path.join(dir, 'client-google.json')).mode & 0o777).toBe(0o600)
  })

  it.each([
    ['google', '{"web":{"client_id":"x","client_secret":"y"}}', 'for a web app'],
    ['google', '{"installed":{"client_id":"x"}}', 'not the file from Google'],
    ['google', 'holiday photos', 'not the file from Google'],
    ['slack', 'xoxb-something', 'not a Slack client ID'],
  ] as const)('refuses a wrong one for %s without quoting it: %s', async (provider, given, reason) => {
    const refusal = await saveOwnClient(oauthDir(home), provider, given).then(() => '', (error: Error) => error.message)
    expect(refusal).toContain(reason)
    expect(refusal).not.toContain(given)
    expect(hasOwnClient(oauthDir(home), provider)).toBe(false)
  })
})

describe('signing in to Google', () => {
  it('uses the user’s client, asks for lasting access and renews it', async () => {
    const asked = google([
      { access_token: 'first', refresh_token: 'renew', expires_in: 1 },
      { access_token: 'second', expires_in: 3600 },
    ])
    await saveOwnClient(oauthDir(home), 'google', GOOGLE_FILE)
    const { page, result, answer } = await signIn(GMAIL)
    expect(page.origin + page.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      client_id: '1-abc.apps.googleusercontent.com', access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256',
      scope: expect.stringContaining('https://www.googleapis.com/auth/gmail.readonly'),
    })
    expect(page.searchParams.has('resource')).toBe(false)
    await answer({ code: 'ok', iss: 'https://accounts.google.com' })
    expect(await result).toEqual({ status: 'connected' })
    expect(await accessTokenFor(GMAIL, home)).toBe('second')
    const [exchange, renewal] = asked.filter(({ url }) => url === 'https://oauth2.googleapis.com/token')
    expect(exchange?.fields).toMatchObject({ grant_type: 'authorization_code', client_secret: 'made-up', code: 'ok' })
    expect(renewal?.fields).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'renew' })
    expect(renewal?.fields).not.toHaveProperty('resource')
  })

  it('keeps no login when the user cancels at Google or Google refuses the code', async () => {
    google(() => Response.json({ error: 'invalid_client' }, { status: 401 }))
    await saveOwnClient(oauthDir(home), 'google', GOOGLE_FILE)
    const cancelled = await signIn(GMAIL)
    await cancelled.answer({ error: 'access_denied' })
    expect(await cancelled.result).toEqual({ status: 'failed', reason: 'The sign-in was cancelled.' })
    const refused = await signIn(GMAIL)
    await refused.answer({ code: 'ok' })
    expect(await refused.result).toEqual({ status: 'failed', reason: 'The provider did not accept the sign-in.' })
    expect(await readMcpOAuthTokens(GMAIL, home)).toBeUndefined()
  })

  it('names the setup when there is none', async () => {
    const asked = google({})
    await expect(signIn(GMAIL)).rejects.toThrow('one-time setup')
    expect(asked).toEqual([])
  })

  it('asks for the sign-in before the first call, which Google answers without one too', async () => {
    const asked = providers({})
    vi.stubEnv('MANOR_DATA_DIR', home)
    onTestFinished(() => { vi.unstubAllEnvs() })
    await expect(probeMcpServer({ name: 'gmail', url: GMAIL, command: '', args: [], envKeys: [], writes: true, effectPolicy: 'confirm_writes', description: '' }))
      .rejects.toThrow('requires OAuth (HTTP 401)')
    expect(asked).toEqual([])
  })
})

describe('signing in to Slack', () => {
  const slack = (token: Answer) => providers({
    'https://mcp.slack.com/.well-known/oauth-protected-resource': { resource: 'https://mcp.slack.com', authorization_servers: ['https://mcp.slack.com'] },
    'https://mcp.slack.com/.well-known/oauth-authorization-server': {
      issuer: 'https://slack.com', authorization_endpoint: 'https://slack.com/oauth/v2_user/authorize',
      token_endpoint: 'https://slack.com/api/oauth.v2.user.access', token_endpoint_auth_methods_supported: ['client_secret_post'],
    },
    'https://slack.com/api/oauth.v2.user.access': token,
  })

  it('goes back to the registered address without a secret, also when a retry replaces an open sign-in', async () => {
    const asked = slack({ ok: true, access_token: 'made-up-token' })
    await saveOwnClient(oauthDir(home), 'slack', '12.34')
    const first = await signIn(SLACK)
    const { page, result, answer } = await signIn(SLACK)
    expect(page.searchParams.get('redirect_uri')).toBe('http://localhost:47821/callback')
    expect(page.searchParams.get('client_id')).toBe('12.34')
    await answer({ code: 'ok' })
    expect([await first.result, await result]).toEqual([{ status: 'connected' }, { status: 'connected' }])
    expect(asked.at(-1)?.fields).toMatchObject({ client_id: '12.34', code: 'ok', code_verifier: expect.any(String) })
    expect(asked.at(-1)?.fields).not.toHaveProperty('client_secret')
  })

  it('keeps no login when the user cancels or Slack refuses, which it says with HTTP 200', async () => {
    slack({ ok: false, error: 'bad_client_secret' })
    await saveOwnClient(oauthDir(home), 'slack', '12.34')
    const cancelled = await signIn(SLACK)
    await cancelled.answer({ error: 'access_denied' })
    expect((await cancelled.result).status).toBe('failed')
    const refused = await signIn(SLACK)
    await refused.answer({ code: 'ok' })
    expect((await refused.result).status).toBe('failed')
    expect(await readMcpOAuthTokens(SLACK, home)).toBeUndefined()
  })

  it('has no tile until a real Slack app has proven the sign-in', () => {
    const ports = liveAppConnectionPorts(vi.fn())
    expect([ports.offers('slack'), ports.offers('gmail'), ports.offers('github')]).toEqual([false, true, true])
  })
})

describe('signing in to GitHub', () => {
  const TOKEN = 'https://github.com/login/oauth/access_token'
  const github = (token: Answer | Answer[]) => providers({
    'https://github.com/login/device/code': { device_code: 'made-up-device-code', user_code: 'WDJB-MJHT', interval: 0, expires_in: 900 },
    [TOKEN]: token,
  })

  it('shows the code, waits for the user and keeps the login without a secret', async () => {
    const asked = github([
      { error: 'authorization_pending' },
      { error: 'slow_down', interval: 0 },
      () => new Response('<html>', { status: 502 }),
      () => { throw new TypeError('fetch failed') },
      { access_token: 'made-up-token', refresh_token: 'renew', expires_in: 28_800 },
    ])
    const onCode = vi.fn()
    const { page, opened, result } = await signIn(GITHUB, { onCode })
    expect(onCode).toHaveBeenCalledExactlyOnceWith('WDJB-MJHT')
    expect([page.href, opened.mock.calls.length]).toEqual(['https://github.com/login/device', 1])
    expect(await result).toEqual({ status: 'connected' })
    expect(await readMcpOAuthTokens(GITHUB, home)).toMatchObject({ accessToken: 'made-up-token', refreshToken: 'renew', clientSecret: '' })
    expect(asked.filter(({ url }) => url === TOKEN)).toHaveLength(5)
    expect(asked.some(({ fields }) => 'client_secret' in fields)).toBe(false)
  })

  it.each([
    ['access_denied', 'The sign-in was cancelled.'],
    ['expired_token', 'The sign-in was not finished in time.'],
    ['device_flow_disabled', 'The provider did not accept the sign-in.'],
  ])('ends on %s and keeps no login', async (error, reason) => {
    github({ error })
    const { result } = await signIn(GITHUB, { onCode: () => undefined })
    expect(await result).toEqual({ status: 'failed', reason })
    expect(await readMcpOAuthTokens(GITHUB, home)).toBeUndefined()
  })

  it('says so when GitHub cannot be reached for a code', async () => {
    providers({ 'https://github.com/login/device/code': () => { throw new TypeError('fetch failed') } })
    await expect(beginMcpOAuth(GITHUB, { home, open: async () => undefined, onCode: () => undefined }))
      .rejects.toThrow('Manor could not reach the provider.')
  })

  it('stops asking when the user cancels in Manor', async () => {
    const stop = new AbortController()
    const asked = github([{ error: 'authorization_pending' }, () => {
      stop.abort()
      return Response.json({ access_token: 'too-late' })
    }])
    const { result } = await signIn(GITHUB, { onCode: () => undefined, signal: stop.signal })
    expect(await result).toEqual({ status: 'failed', reason: 'The sign-in was cancelled.' })
    expect(asked.filter(({ url }) => url === TOKEN)).toHaveLength(2)
    expect(await readMcpOAuthTokens(GITHUB, home)).toBeUndefined()
  })

  it('lets a retry replace the attempt before it, which then neither ends nor overwrites anything', async () => {
    let approveFirst: () => void = () => undefined
    const first = new Promise<void>((resolve) => { approveFirst = resolve })
    let asks = 0
    providers({ 'https://github.com/login/device/code': { device_code: 'made-up-device-code', user_code: 'WDJB-MJHT', interval: 0, expires_in: 900 } })
    const fetched = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input !== TOKEN) return fetched(input, init)
      asks += 1
      if (asks > 1) return Response.json({ access_token: 'from-the-retry' })
      await first
      return Response.json({ access_token: 'from-the-first' })
    })
    const one = await signIn(GITHUB, { onCode: () => undefined })
    await vi.waitFor(() => expect(asks).toBe(1))
    const two = await signIn(GITHUB, { onCode: () => undefined })
    expect([await one.result, await two.result]).toEqual([{ status: 'connected' }, { status: 'connected' }])
    approveFirst()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((await readMcpOAuthTokens(GITHUB, home))?.accessToken).toBe('from-the-retry')
  })

  it('points to the Connectors page where nothing can show the code', async () => {
    const asked = github({})
    await expect(signIn(GITHUB)).rejects.toThrow('Press Test on its row')
    expect(asked).toEqual([])
  })
})

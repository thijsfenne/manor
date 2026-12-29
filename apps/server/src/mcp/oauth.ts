import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile } from 'node:fs/promises'
import { GITHUB_DEVICE_URL, SLACK_REDIRECT, SLACK_SCOPES, type OwnClientProvider } from '@manor/contracts'
import { writePrivateFile } from '../privateFile.js'
import path from 'node:path'
import { isRecord } from '../isRecord.js'
import { dataPaths } from '../paths.js'
import { requestDeviceCode, waitForDeviceLogin, type DeviceClient } from './deviceLogin.js'
import { FIGMA_REMOTE_URL } from './figmaAttachment.js'
import { readOwnClient } from './ownClients.js'

/**
 * MCP OAuth for HTTP servers. Tokens live on the machine under
 * ~/.manor/mcp-oauth, or in the data folder a run was given, never in the registry. A 401 starts a browser login; Test
 * again after the callback writes the file.
 */

const execFileAsync = promisify(execFile)

export const mcpBearerEnvKey = (serverName: string): string =>
  `MANOR_MCP_BEARER_${serverName.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}`

/**
 * Figma's DCR allowlist is a string match on `client_name`. "Claude Code" returns
 * 201 and a fresh client_id; "Manor" returns 403. We register our own client, we
 * do not reuse Cursor's. The name is the CLI that will present the token on a
 * Claude turn. Grok is not on that list and must not borrow this login.
 */
export const FIGMA_OAUTH_CLIENT_NAME = 'Claude Code'

type TokenAuth = 'none' | 'client_secret_post' | 'client_secret_basic'

/** What Manor calls itself at a provider's sign-in page. */
const MANOR_CLIENT_NAME = 'Manor'

interface ProviderQuirk {
  clientName?: string
  scope?: string
  tokenAuth?: TokenAuth
  /** Extra parameters on the sign-in address. */
  authorize?: Readonly<Record<string, string>>
  /** Signs in with the user's own registration, since this provider takes none from Manor. */
  ownClient?: OwnClientProvider
  /** Where the provider sends the user back, when it accepts only the registered address. */
  redirect?: { host: string; port: number }
  /** Answers `tools/list` without a login too, so the first call does not ask for one. */
  signInFirst?: true
  /** Leaves out `resource`: this provider's tokens are tied to scopes, not to an address. */
  withoutResource?: true
}

const googleQuirk = (scopes: readonly string[]): ProviderQuirk => ({
  ownClient: 'google',
  scope: scopes.map((scope) => `https://www.googleapis.com/auth/${scope}`).join(' '),
  // Google hands out something to renew with only when asked, and only on a fresh consent.
  authorize: { access_type: 'offline', prompt: 'consent' },
  signInFirst: true,
  withoutResource: true,
})

/** What a provider needs beyond its own metadata. Everything else follows the standard. */
const PROVIDER_QUIRKS: Readonly<Record<string, ProviderQuirk>> = {
  [FIGMA_REMOTE_URL]: { clientName: FIGMA_OAUTH_CLIENT_NAME, scope: 'mcp:connect', tokenAuth: 'client_secret_post' },
  // Without it Dropbox hands out four-hour access and nothing to renew it with.
  'https://mcp.dropbox.com/mcp': { authorize: { token_access_type: 'offline' } },
  'https://gmailmcp.googleapis.com/mcp/v1self': googleQuirk(['gmail.readonly', 'gmail.compose', 'gmail.modify']),
  'https://calendarmcp.googleapis.com/mcp/v1self': googleQuirk([
    'calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events',
  ]),
  'https://drivemcp.googleapis.com/mcp/v1self': googleQuirk(['drive.readonly', 'drive.file']),
  // Its metadata names only a secret, but a Slack app with PKCE signs in without one.
  'https://mcp.slack.com/mcp': { ownClient: 'slack', tokenAuth: 'none', scope: SLACK_SCOPES.join(' '), redirect: SLACK_REDIRECT },
}

/**
 * Sign-ins with a code instead of a callback. The client ID is public: Manor's own OAuth
 * app at GitHub, which has no secret and lets each user sign in to their own account.
 */
const DEVICE_CLIENTS: Readonly<Record<string, DeviceClient>> = {
  'https://api.githubcopilot.com/mcp/': {
    clientId: 'Ov23liNlUSAQrtGNqS1i',
    scope: 'repo read:org read:user',
    codeEndpoint: 'https://github.com/login/device/code',
    tokenEndpoint: 'https://github.com/login/oauth/access_token',
  },
}

/** Whether a call without a login tells nothing about needing one. */
export const signsInFirst = (resource: string): boolean => PROVIDER_QUIRKS[resource]?.signInFirst === true

const resourceField = (resource: string, audience: string): Record<string, string> =>
  PROVIDER_QUIRKS[resource]?.withoutResource === true ? {} : { resource: audience }

export interface McpOAuthTokens {
  /** The connector's address, which the file is named after. */
  resource: string
  /** The resource name the server gave itself, when it differs from its address. */
  audience?: string
  /** How this client proves itself at the token endpoint; absent in files from before it was asked. */
  tokenAuth?: TokenAuth
  clientId: string
  clientSecret: string
  tokenEndpoint: string
  accessToken: string
  refreshToken: string
  expiresAt: number
}

interface PendingLogin {
  resource: string
  audience: string
  tokenAuth: TokenAuth
  /** Who must have answered the callback, when the server names itself in it (RFC 9207). */
  issuer: string | undefined
  verifier: string
  state: string
  redirectUri: string
  clientId: string
  clientSecret: string
  tokenEndpoint: string
  /** Stops listening for the callback, which frees its port at once. */
  release: () => void
  /** Closes this attempt's callback listener and forgets it, reporting how it ended. Idempotent. */
  cleanup: (result?: McpOAuthResult) => void
  /** Aborted when the user cancels, also while the code is being exchanged. */
  signal: AbortSignal | undefined
  /** Who hears the outcome; a replacing attempt takes them over. */
  listeners: ((result: McpOAuthResult) => void)[]
  /** Ends the wait for the browser; stopped once the callback is accepted. */
  expiry: ReturnType<typeof setTimeout>
}

/** How one browser login ended, for a connect card that follows it. */
export type McpOAuthResult = { status: 'connected' } | { status: 'failed'; reason: string }

const pending = new Map<string, PendingLogin>()

/** How long a browser login may stay unfinished before its callback listener closes. */
export const MCP_OAUTH_LOGIN_LIFETIME_MS = 10 * 60_000

/** Deadline for each discovery, registration and token request. */
const OAUTH_FETCH_TIMEOUT_MS = 15_000

/** Logins still waiting for their browser callback. */
export const pendingMcpOAuthLogins = (): number => pending.size

export const oauthDir = (home?: string): string =>
  home === undefined ? dataPaths().mcpOAuth : path.join(home, '.manor', 'mcp-oauth')

const tokenPath = (resource: string, home?: string): string => {
  const hash = createHash('sha256').update(resource).digest('hex').slice(0, 16)
  return path.join(oauthDir(home), `${hash}.json`)
}

export async function readMcpOAuthTokens(resource: string, home?: string): Promise<McpOAuthTokens | undefined> {
  try {
    const raw = JSON.parse(await readFile(tokenPath(resource, home), 'utf8')) as unknown
    if (!isRecord(raw) || typeof raw['accessToken'] !== 'string') return undefined
    return raw as unknown as McpOAuthTokens
  } catch {
    return undefined
  }
}

export async function writeMcpOAuthTokens(tokens: McpOAuthTokens, home?: string): Promise<void> {
  const dir = oauthDir(home)
  await mkdir(dir, { recursive: true })
  await writePrivateFile(tokenPath(tokens.resource, home), JSON.stringify(tokens))
}

/**
 * One lookup per token file at a time. A rotated refresh token works once, so a second
 * caller must not read the old one while the first is still replacing it.
 */
const lookups = new Map<string, Promise<string | undefined>>()

export function accessTokenFor(resource: string, home?: string): Promise<string | undefined> {
  const file = tokenPath(resource, home)
  const running = lookups.get(file)
  if (running !== undefined) return running
  const lookup = lookUpAccessToken(resource, home).finally(() => lookups.delete(file))
  lookups.set(file, lookup)
  return lookup
}

async function lookUpAccessToken(resource: string, home?: string): Promise<string | undefined> {
  const stored = await readMcpOAuthTokens(resource, home)
  if (stored === undefined) return undefined
  if (stored.expiresAt > Date.now() + 30_000) return stored.accessToken
  const refreshed = await refreshMcpOAuth(stored, home)
  return refreshed?.accessToken
}

async function refreshMcpOAuth(stored: McpOAuthTokens, home?: string): Promise<McpOAuthTokens | undefined> {
  if (stored.refreshToken.length === 0) return undefined
  const response = await requestToken(stored, {
    grant_type: 'refresh_token',
    refresh_token: stored.refreshToken,
    ...resourceField(stored.resource, stored.audience ?? stored.resource),
  })
  if (!response.ok) return undefined
  const json = (await response.json()) as Record<string, unknown>
  if (typeof json['access_token'] !== 'string') return undefined
  const next: McpOAuthTokens = { ...stored, ...tokenFields(json, json['access_token'], stored.refreshToken) }
  await writeMcpOAuthTokens(next, home)
  return next
}

/** One call to the token endpoint, with the client's proof in the form the provider asked for. */
function requestToken(
  client: Pick<McpOAuthTokens, 'clientId' | 'clientSecret' | 'tokenEndpoint' | 'tokenAuth'>,
  fields: Record<string, string>,
): Promise<Response> {
  const body = new URLSearchParams(fields)
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
  if (client.tokenAuth === 'client_secret_basic') {
    const pair = [client.clientId, client.clientSecret].map(encodeURIComponent).join(':')
    headers.Authorization = `Basic ${Buffer.from(pair).toString('base64')}`
  } else {
    body.set('client_id', client.clientId)
    if (client.tokenAuth !== 'none' && client.clientSecret.length > 0) body.set('client_secret', client.clientSecret)
  }
  // No redirects, here or at registration: they lead to an address nobody checked.
  return fetch(client.tokenEndpoint, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS) })
}

function tokenFields(json: Record<string, unknown>, accessToken: string, previousRefresh: string) {
  const refreshToken = typeof json['refresh_token'] === 'string' ? json['refresh_token'] : previousRefresh
  const seconds = json['expires_in']
  // A provider that names no end and gives nothing to renew with means the token stays good.
  const lifetime = typeof seconds === 'number' ? seconds * 1000 : refreshToken === '' ? undefined : 3_600_000
  return { accessToken, refreshToken, expiresAt: lifetime === undefined ? Number.MAX_SAFE_INTEGER : Date.now() + lifetime }
}

export function isOauthRequired(error: unknown): boolean {
  return error instanceof Error && error.message.includes('requires OAuth (HTTP 401)')
}

export async function openLoginBrowser(url: string): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('MCP login needs a Mac browser.')
  }
  await execFileAsync('/usr/bin/open', [url])
}

/**
 * Starts a loopback callback and opens the system browser. Returns once the window
 * is open. The token file is written when the login lands, not before.
 */
export async function beginMcpOAuth(
  resource: string,
  options: {
    open?: (url: string) => Promise<void>
    home?: string
    /** Aborting ends the login as cancelled, also before the browser opened. */
    signal?: AbortSignal
    /** Defaults to MCP_OAUTH_LOGIN_LIFETIME_MS. */
    lifetimeMs?: number
    /**
     * Called once when the login lands, is refused, expires or fails to start. A retry
     * (a card's or Settings Test's) takes the listener over instead of ending it.
     */
    onResult?: (result: McpOAuthResult) => void
    /** Shows the user the code a provider without a callback asks for. */
    onCode?: (code: string) => void
  } = {},
): Promise<{ authorizationUrl: string }> {
  const device = DEVICE_CLIENTS[resource]
  if (device !== undefined) return beginDeviceLogin(resource, device, options)
  const quirk = PROVIDER_QUIRKS[resource] ?? {}
  const own = quirk.ownClient === undefined ? undefined : await readOwnClient(oauthDir(options.home), quirk.ownClient)
  if (quirk.ownClient !== undefined && own === undefined) {
    throw new Error('This app needs a one-time setup first. Start it from its tile on the Connectors page.')
  }
  const metadata = await discover(resource, own === undefined)
  options.signal?.throwIfAborted()
  // A retry needs the fixed port its predecessor still holds.
  if (quirk.redirect !== undefined) for (const login of pending.values()) if (login.resource === resource) login.release()
  const redirect = await listenForCallback(options.home, quirk.redirect)
  // From here to `pending.set` nothing awaits, so of two overlapping starts the later one
  // always replaces the earlier and inherits who waits on it.
  const listeners = options.onResult === undefined ? [] : [options.onResult]
  for (const login of [...pending.values()]) {
    if (login.resource !== resource) continue
    listeners.push(...login.listeners)
    login.cleanup()
  }
  const state = base64url(randomBytes(16))
  let cleaned = false
  const cleanup = (result?: McpOAuthResult) => {
    if (cleaned) return
    cleaned = true
    clearTimeout(expiry)
    options.signal?.removeEventListener('abort', cancel)
    pending.delete(state)
    redirect.server.close()
    // Only a replacing start ends an attempt without an outcome.
    if (result !== undefined) for (const listener of listeners) listener(result)
  }
  const cancel = () => cleanup({ status: 'failed', reason: 'The sign-in was cancelled.' })
  const expiry = setTimeout(
    () => cleanup({ status: 'failed', reason: 'The sign-in was not finished in time.' }),
    options.lifetimeMs ?? MCP_OAUTH_LOGIN_LIFETIME_MS,
  )
  expiry.unref()
  options.signal?.addEventListener('abort', cancel, { once: true })
  const verifier = base64url(randomBytes(32))
  // Reserved before registration; the browser learns `state` only after it, so no callback can match early.
  const login: PendingLogin = {
    resource, audience: metadata.audience, tokenAuth: 'none', issuer: metadata.issuer,
    verifier, state, redirectUri: redirect.redirectUri,
    clientId: '', clientSecret: '', tokenEndpoint: metadata.tokenEndpoint, signal: options.signal, release: () => { redirect.server.close() }, cleanup, listeners, expiry,
  }
  pending.set(state, login)
  try {
    const tokenAuth = quirk.tokenAuth ?? metadata.tokenAuth
    const client = own === undefined
      ? await registerClient(metadata.registrationEndpoint, redirect.redirectUri, quirk.clientName ?? MANOR_CLIENT_NAME, tokenAuth)
      : { ...own, tokenAuth }
    // Cancelled, expired or taken over by a newer start while this one registered: the browser stays closed.
    if (cleaned) return { authorizationUrl: '' }
    login.clientId = client.clientId
    login.clientSecret = client.clientSecret
    login.tokenAuth = client.tokenAuth
    const challenge = base64url(createHash('sha256').update(verifier).digest())
    const authorizationUrl = new URL(metadata.authorizationEndpoint)
    authorizationUrl.searchParams.set('response_type', 'code')
    authorizationUrl.searchParams.set('client_id', client.clientId)
    authorizationUrl.searchParams.set('redirect_uri', redirect.redirectUri)
    const scope = quirk.scope ?? metadata.scope
    if (scope !== undefined) authorizationUrl.searchParams.set('scope', scope)
    authorizationUrl.searchParams.set('state', state)
    authorizationUrl.searchParams.set('code_challenge', challenge)
    authorizationUrl.searchParams.set('code_challenge_method', 'S256')
    for (const [name, value] of Object.entries(resourceField(resource, metadata.audience))) authorizationUrl.searchParams.set(name, value)
    for (const [name, value] of Object.entries(quirk.authorize ?? {})) authorizationUrl.searchParams.set(name, value)
    const open = options.open ?? openLoginBrowser
    await open(authorizationUrl.href)
    return { authorizationUrl: authorizationUrl.href }
  } catch (error: unknown) {
    if (cleaned) return { authorizationUrl: '' }
    // A fixed reason: the open command's own error quotes the authorisation URL.
    cleanup({ status: 'failed', reason: 'The sign-in did not start.' })
    throw error
  }
}

/** The one sign-in with a code that still counts per server; a retry ends the one before it. */
const deviceLogins = new Map<string, { stop: AbortController; listeners: ((result: McpOAuthResult) => void)[] }>()

/** Shows the code, opens the provider's page and waits for the answer in the background. */
async function beginDeviceLogin(
  resource: string,
  client: DeviceClient,
  options: NonNullable<Parameters<typeof beginMcpOAuth>[1]>,
): Promise<{ authorizationUrl: string }> {
  const { signal, onCode, onResult, home } = options
  if (onCode === undefined) throw new Error('This app signs in with a code. Press Test on its row on the Connectors page.')
  const code = await requestDeviceCode(client, signal)
  onCode(code.userCode)
  await (options.open ?? openLoginBrowser)(GITHUB_DEVICE_URL)
  const earlier = deviceLogins.get(resource)
  const login = { stop: new AbortController(), listeners: [...(onResult === undefined ? [] : [onResult]), ...(earlier?.listeners.splice(0) ?? [])] }
  deviceLogins.set(resource, login)
  earlier?.stop.abort()
  const ended = signal === undefined ? login.stop.signal : AbortSignal.any([signal, login.stop.signal])
  const finish = async (): Promise<McpOAuthResult> => {
    try {
      const json = await waitForDeviceLogin(client, code, ended)
      ended.throwIfAborted()
      await writeMcpOAuthTokens({
        resource, clientId: client.clientId, clientSecret: '', tokenAuth: 'none', tokenEndpoint: client.tokenEndpoint,
        ...tokenFields(json, json.access_token, ''),
      }, home)
      return { status: 'connected' }
    } catch (error: unknown) {
      if (ended.aborted) return { status: 'failed', reason: 'The sign-in was cancelled.' }
      return { status: 'failed', reason: error instanceof Error ? error.message : 'The provider did not accept the sign-in.' }
    }
  }
  void finish().then((result) => {
    if (deviceLogins.get(resource) === login) deviceLogins.delete(resource)
    for (const listener of login.listeners) listener(result)
  })
  return { authorizationUrl: GITHUB_DEVICE_URL }
}

interface SignInServer {
  /** What tokens are asked for: the server's own name for itself, on its own address. */
  audience: string
  issuer: string | undefined
  scope: string | undefined
  tokenAuth: TokenAuth
  authorizationEndpoint: string
  tokenEndpoint: string
  /** Empty where Manor signs in with the user's own registration. */
  registrationEndpoint: string
}

/**
 * Where and how to sign in to an MCP server, from its own metadata (RFC 9728, then RFC 8414).
 * `registers`: Manor has no client there yet, so the server must take new ones.
 */
async function discover(resource: string, registers: boolean): Promise<SignInServer> {
  const { origin, pathname } = new URL(resource)
  const challenge = await readChallenge(resource)
  const suffix = pathname === '/' ? '' : pathname
  const resourceDoc = await firstJson([
    // Only an address on the server itself counts: it speaks for this server alone.
    ...(challenge.metadata !== undefined && URL.canParse(challenge.metadata) && new URL(challenge.metadata).origin === origin
      ? [challenge.metadata] : []),
    `${origin}/.well-known/oauth-protected-resource${suffix}`,
    `${origin}/.well-known/oauth-protected-resource`,
  ])
  const audience = stringField(resourceDoc ?? {}, 'resource') ?? resource
  // A server may name itself more broadly than its address, never as somebody else: a
  // token asked for another site's name would work there.
  if (!URL.canParse(audience) || new URL(audience).origin !== origin) {
    throw new Error(`${resource} asks for a sign-in to another server.`)
  }
  const servers = resourceDoc?.['authorization_servers']
  // Servers from before resource metadata are their own authorization server.
  const issuer = Array.isArray(servers) && typeof servers[0] === 'string' ? servers[0] : resourceDoc === undefined ? origin : undefined
  if (issuer === undefined || !URL.canParse(issuer)) throw new Error(`${resource} did not name an authorization server.`)
  const at = new URL(issuer)
  const issuerPath = at.pathname.replace(/\/$/, '')
  const as = await firstJson([
    `${at.origin}/.well-known/oauth-authorization-server${issuerPath}`,
    `${at.origin}${issuerPath}/.well-known/oauth-authorization-server`,
    `${at.origin}${issuerPath}/.well-known/openid-configuration`,
  ])
  const authorizationEndpoint = stringField(as ?? {}, 'authorization_endpoint')
  const tokenEndpoint = stringField(as ?? {}, 'token_endpoint')
  const registrationEndpoint = registers ? stringField(as ?? {}, 'registration_endpoint') : ''
  if (as === undefined || !authorizationEndpoint || !tokenEndpoint) throw new Error(`${resource} OAuth metadata is incomplete.`)
  if (registrationEndpoint === undefined || (registers && registrationEndpoint === '')) throw new Error(`${resource} does not let new apps such as Manor sign in by themselves.`)
  // The Mac opens this address, and the remote server chose it: anything but a web page
  // could start a local file or another app.
  if (!URL.canParse(authorizationEndpoint) || !['http:', 'https:'].includes(new URL(authorizationEndpoint).protocol)) {
    throw new Error(`${resource} named a sign-in page that is not a web address.`)
  }
  // Only a server on this Mac may send Manor to another address on this Mac.
  const local = isLoopback(new URL(resource))
  if (![tokenEndpoint, ...(registers ? [registrationEndpoint] : [])].every((address) => isPrivateAddress(address, local))) {
    throw new Error(`${resource} wants the sign-in sent over an unprotected connection.`)
  }
  return {
    audience,
    issuer: stringField(as, 'issuer'),
    scope: scopeFor(challenge.scope, resourceDoc, as),
    tokenAuth: preferredTokenAuth(as['token_endpoint_auth_methods_supported']),
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
  }
}

const isLoopback = ({ hostname }: URL): boolean => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)

/** https elsewhere, or anything on this Mac for a server that is here too: codes and tokens go nowhere else. */
function isPrivateAddress(address: string, local: boolean): boolean {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  return isLoopback(url) ? local : url.protocol === 'https:'
}

/** What the server says about signing in when it is called without a login. */
async function readChallenge(resource: string): Promise<{ metadata?: string; scope?: string }> {
  const response = await fetch(resource, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  }).catch(() => undefined)
  void response?.body?.cancel().catch(() => undefined)
  const header = response?.headers.get('www-authenticate') ?? ''
  const field = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(header)?.[1]
  const metadata = field('resource_metadata')
  const scope = field('scope')
  return { ...(metadata === undefined ? {} : { metadata }), ...(scope ? { scope } : {}) }
}

/** What the server asks for, else all it offers, plus staying signed in where that is its own scope. */
function scopeFor(challenged: string | undefined, resourceDoc: Record<string, unknown> | undefined, as: Record<string, unknown>): string | undefined {
  const scopes = new Set(challenged?.split(' ') ?? stringList(resourceDoc?.['scopes_supported']))
  if (scopes.size === 0) return undefined
  if (stringList(as['scopes_supported']).includes('offline_access')) scopes.add('offline_access')
  return [...scopes].join(' ')
}

const isTokenAuth = (value: unknown): value is TokenAuth =>
  value === 'none' || value === 'client_secret_post' || value === 'client_secret_basic'

/** No secret where the provider allows it: PKCE already ties the code to this attempt. */
function preferredTokenAuth(supported: unknown): TokenAuth {
  const methods = stringList(supported)
  const order: TokenAuth[] = ['none', 'client_secret_post', 'client_secret_basic']
  return order.find((method) => methods.includes(method)) ?? 'client_secret_post'
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

async function registerClient(
  registrationEndpoint: string,
  redirectUri: string,
  clientName: string,
  tokenAuth: TokenAuth,
): Promise<{ clientId: string; clientSecret: string; tokenAuth: TokenAuth }> {
  const response = await fetch(registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: tokenAuth,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  })
  if (response.status === 403) {
    throw new Error(`${new URL(registrationEndpoint).host} does not let ${clientName} sign in.`)
  }
  if (!response.ok) throw new Error(`OAuth client registration failed (${response.status}).`)
  const json = await response.json()
  if (!isRecord(json) || typeof json['client_id'] !== 'string') {
    throw new Error('OAuth client registration returned no client_id.')
  }
  return {
    clientId: json['client_id'],
    clientSecret: typeof json['client_secret'] === 'string' ? json['client_secret'] : '',
    // The provider has the last word on how its client proves itself.
    tokenAuth: isTokenAuth(json['token_endpoint_auth_method']) ? json['token_endpoint_auth_method'] : tokenAuth,
  }
}

async function listenForCallback(home?: string, fixed?: { host: string; port: number }): Promise<{ redirectUri: string; server: ReturnType<typeof createServer> }> {
  const server = createServer((request, response) => {
    handleCallback(request, response, home).catch(() => response.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE'
      ? new Error('Another sign-in is still open in your browser. Finish or cancel that one first.')
      : error))
    server.listen(fixed?.port ?? 0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('could not bind the OAuth callback port')
  }
  return { redirectUri: `http://${fixed?.host ?? '127.0.0.1'}:${address.port}/callback`, server }
}

async function handleCallback(request: IncomingMessage, response: ServerResponse, home?: string): Promise<void> {
  let url: URL
  try {
    url = new URL(request.url ?? '/', 'http://127.0.0.1')
  } catch {
    // A malformed target is not the callback; the login stays open for the real one.
    response.writeHead(400)
    response.end()
    return
  }
  const html = (body: string) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><title>Manor</title><p>${body}</p>`)
  }
  if (url.pathname !== '/callback') {
    response.writeHead(404)
    response.end()
    return
  }
  const state = url.searchParams.get('state') ?? ''
  const code = url.searchParams.get('code') ?? ''
  const login = pending.get(state)
  if (login === undefined) {
    html('That login did not match an open Manor request.')
    return
  }
  const issuer = url.searchParams.get('iss')
  if (issuer !== null && login.issuer !== undefined && issuer !== login.issuer) {
    // Another server's answer (RFC 9207): its code must never go to this one's token endpoint.
    login.cleanup({ status: 'failed', reason: 'Another server answered the sign-in.' })
    html('That login came from another server. Close this window and retry from Manor.')
    return
  }
  if (code.length === 0) {
    // A matching state without a code is the provider's answer to a cancelled or
    // refused consent (`error=access_denied`); the attempt is over, not still open.
    login.cleanup({ status: 'failed', reason: 'The sign-in was cancelled.' })
    html('The login was cancelled. Close this window and retry from Manor.')
    return
  }
  pending.delete(state)
  // The browser answered; a slow token exchange must not be overtaken by the expiry.
  clearTimeout(login.expiry)
  let result: McpOAuthResult = { status: 'failed', reason: 'The provider did not accept the sign-in.' }
  try {
    const tokens = await exchangeCode(login, code)
    // Cancelled meanwhile: no login stays behind that the user called off.
    login.signal?.throwIfAborted()
    await writeMcpOAuthTokens(tokens, home)
    result = { status: 'connected' }
    html('Manor is signed in. You can close this window and go back to Manor.')
  } catch {
    html('The login failed. Close this window and retry from Manor.')
  } finally {
    login.cleanup(result)
  }
}

async function exchangeCode(login: PendingLogin, code: string): Promise<McpOAuthTokens> {
  const response = await requestToken(login, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: login.redirectUri,
    code_verifier: login.verifier,
    ...resourceField(login.resource, login.audience),
  })
  if (!response.ok) throw new Error(`token exchange failed (${response.status})`)
  const json = (await response.json()) as Record<string, unknown>
  if (typeof json['access_token'] !== 'string') throw new Error('token exchange returned no access_token')
  return {
    resource: login.resource,
    ...(login.audience === login.resource ? {} : { audience: login.audience }),
    clientId: login.clientId,
    clientSecret: login.clientSecret,
    tokenEndpoint: login.tokenEndpoint,
    tokenAuth: login.tokenAuth,
    ...tokenFields(json, json['access_token'], ''),
  }
}

/** The first of these addresses that answers with a JSON object. */
async function firstJson(urls: readonly string[]): Promise<Record<string, unknown> | undefined> {
  for (const url of new Set(urls)) {
    const response = await fetch(url, { signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS) }).catch(() => undefined)
    if (response?.ok !== true) continue
    const json: unknown = await response.json().catch(() => undefined)
    if (isRecord(json)) return json
  }
  return undefined
}

const stringField = (row: Record<string, unknown>, key: string): string | undefined =>
  typeof row[key] === 'string' ? row[key] : undefined

const base64url = (bytes: Buffer): string =>
  bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')

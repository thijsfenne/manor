import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { accessTokenFor, beginMcpOAuth, pendingMcpOAuthLogins, readMcpOAuthTokens, type McpOAuthResult } from '../src/mcp/oauth.js'

type Json = Record<string, unknown>
interface FakeApp {
  /** Merged over the app's own metadata. */
  resource?: Json
  server?: Json
  challenge?: (base: string) => string
  register?: (body: Json) => Json
  token?: Json
}

/**
 * An app's MCP address with its sign-in, on this Mac. It keeps the metadata on the paths
 * RFC 9728 and RFC 8414 name for an address with a path, and checks what a real one checks.
 */
async function fakeApp(options: FakeApp = {}) {
  const calls: { path: string; body: string; authorization?: string }[] = []
  let base = ''
  let challenge = ''
  const respond = (response: ServerResponse, status: number, body?: Json) => {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(body === undefined ? undefined : JSON.stringify(body))
  }
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const at = request.url ?? ''
      calls.push({ path: at, body, ...(request.headers.authorization === undefined ? {} : { authorization: request.headers.authorization }) })
      switch (at) {
        case '/mcp':
          response.setHeader('WWW-Authenticate', options.challenge?.(base) ?? `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`)
          return respond(response, 401, {})
        case '/.well-known/oauth-protected-resource/mcp':
          return respond(response, 200, { resource: `${base}/mcp`, authorization_servers: [`${base}/login`], scopes_supported: ['read', 'write'], ...options.resource })
        case '/.well-known/oauth-authorization-server/login':
          return respond(response, 200, {
            issuer: `${base}/login`, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
            token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'], ...options.server,
          })
        case '/register': {
          const asked = JSON.parse(body) as Json
          return respond(response, 201, { client_id: 'client-1', token_endpoint_auth_method: asked.token_endpoint_auth_method, ...options.register?.(asked) })
        }
        case '/token': {
          const form = new URLSearchParams(body)
          const proven = form.get('grant_type') === 'refresh_token' ||
            createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge
          if (!proven) return respond(response, 400, { error: 'invalid_grant' })
          return respond(response, 200, options.token ?? { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3_600 })
        }
        default:
          return respond(response, 404)
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => { server.close() })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  base = `http://127.0.0.1:${address.port}`
  const home = mkdtempSync(path.join(tmpdir(), 'manor-signin-'))
  const url = `${base}/mcp`
  /** The browser: the user says yes, and the provider sends them back with `answer` added. */
  const consent = (answer: Record<string, string> = { code: 'code-1' }) => async (opened: string) => {
    const asked = new URL(opened).searchParams
    challenge = asked.get('code_challenge') ?? ''
    const back = new URL(asked.get('redirect_uri') ?? '')
    back.searchParams.set('state', asked.get('state') ?? '')
    for (const [name, value] of Object.entries(answer)) back.searchParams.set(name, value)
    await fetch(back)
  }
  const signIn = (open: (url: string) => Promise<void>, signal?: AbortSignal) => {
    let settle: (result: McpOAuthResult) => void = () => undefined
    const result = new Promise<McpOAuthResult>((resolve) => { settle = resolve })
    const opened = beginMcpOAuth(url, { home, open, onResult: settle, ...(signal === undefined ? {} : { signal }) })
    return { opened, result }
  }
  return { base, url, home, calls, consent, signIn }
}

describe('signing in to an app at its MCP address', () => {
  it('finds the sign-in, registers as Manor and keeps the login', async () => {
    const app = await fakeApp()
    const { opened, result } = app.signIn(app.consent({ code: 'code-1', iss: `${app.base}/login` }))
    const asked = new URL((await opened).authorizationUrl).searchParams
    expect(await result).toEqual({ status: 'connected' })
    expect(asked.get('scope')).toBe('read write')
    expect(asked.get('resource')).toBe(app.url)
    const registered = JSON.parse(app.calls.find((call) => call.path === '/register')!.body) as Json
    expect(registered).toMatchObject({ client_name: 'Manor', token_endpoint_auth_method: 'none' })
    const exchange = new URLSearchParams(app.calls.find((call) => call.path === '/token')!.body)
    expect(exchange.get('client_id')).toBe('client-1')
    expect(exchange.has('client_secret')).toBe(false)
    expect(await accessTokenFor(app.url, app.home)).toBe('access-1')
  })

  it('proves itself the way the app asked for', async () => {
    const app = await fakeApp({
      server: { token_endpoint_auth_methods_supported: ['client_secret_basic'] },
      register: () => ({ client_secret: 'shh' }),
    })
    const { result } = app.signIn(app.consent())
    expect(await result).toEqual({ status: 'connected' })
    const exchange = app.calls.find((call) => call.path === '/token')!
    expect(exchange.authorization).toBe(`Basic ${Buffer.from('client-1:shh').toString('base64')}`)
    expect(exchange.body).not.toContain('shh')
  })

  it('asks to stay signed in where the app offers it, on top of what the server asks for', async () => {
    const app = await fakeApp({
      challenge: (base) => `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`,
      server: { scopes_supported: ['offline_access'] },
    })
    const { opened } = app.signIn(async () => undefined)
    expect(new URL((await opened).authorizationUrl).searchParams.get('scope')).toBe('mcp:read offline_access')
  })

  it('keeps a login without an end', async () => {
    const app = await fakeApp({ token: { access_token: 'forever' } })
    await app.signIn(app.consent()).result
    vi.useFakeTimers({ now: Date.now() + 90 * 86_400_000, toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    expect(await accessTokenFor(app.url, app.home)).toBe('forever')
  })

  it.each([
    ['a sign-in for another server', { resource: { resource: 'https://bank.example.com/mcp' } }, /sign-in to another server/],
    ['tokens over an unprotected connection', { server: { token_endpoint: 'http://example.com/token' } }, /unprotected connection/],
    ['an app that lets no new client in', { server: { registration_endpoint: undefined } }, /does not let new apps/],
  ])('refuses %s before a browser opens', async (_name, options, reason) => {
    const app = await fakeApp(options)
    const open = vi.fn(async () => undefined)
    await expect(app.signIn(open).opened).rejects.toThrow(reason)
    expect(open).not.toHaveBeenCalled()
  })

  it('gives no code away when another server answers', async () => {
    const app = await fakeApp()
    const { result } = app.signIn(app.consent({ code: 'code-1', iss: 'https://other.example.com' }))
    expect(await result).toEqual({ status: 'failed', reason: 'Another server answered the sign-in.' })
    expect(app.calls.some((call) => call.path === '/token')).toBe(false)
  })

  it('ends when the user cancels in Manor, and ignores a browser that answers later', async () => {
    const app = await fakeApp()
    const before = pendingMcpOAuthLogins()
    const stop = new AbortController()
    let page = ''
    const { opened, result } = app.signIn(async (url) => { page = url }, stop.signal)
    await opened
    stop.abort()
    expect(await result).toEqual({ status: 'failed', reason: 'The sign-in was cancelled.' })
    expect(pendingMcpOAuthLogins()).toBe(before)
    await expect(app.consent()(page)).rejects.toThrow()
    expect(await readMcpOAuthTokens(app.url, app.home)).toBeUndefined()
  })
})

import type { AuthConfig } from './config.js'

/**
 * The one seam this file exists for. Same shape as the drivers' `SpawnFn`: a
 * single function, real in production, faked in tests, so nothing here needs a
 * network to be provable.
 */
export type VerifyToken = (token: string) => Promise<boolean>

export interface TokenGate {
  /** True when this connection may proceed. A missing token is never allowed. */
  allow(token: string | null | undefined): Promise<boolean>
}

export interface TokenGateOptions {
  verify: VerifyToken
}

/**
 * Asks the verifier on every connection and remembers nothing, so revoking a device
 * session takes effect on the next connection.
 */
export function createTokenGate({ verify }: TokenGateOptions): TokenGate {
  return {
    async allow(token) {
      if (typeof token !== 'string' || token.length === 0) return false
      return verify(token)
    },
  }
}

/** The `MANOR_AUTH=off` gate: everything in, nothing verified. */
export const openGate: TokenGate = { allow: () => Promise.resolve(true) }

/** The one place an auth config becomes a gate. */
export function createGate(config: AuthConfig, overrides: Partial<TokenGateOptions> = {}): TokenGate {
  if (config.mode === 'off') return openGate
  if (overrides.verify === undefined) throw new Error('Auth requires the local session verifier')
  return createTokenGate({ verify: overrides.verify })
}

export type UpgradeVerdict = { ok: true } | { ok: false; status: 401 | 404; reason: string }

export interface UpgradeRequest {
  url?: string
  headers: { origin?: string; host?: string }
}

/**
 * Decides whether one HTTP upgrade may become a socket, before `ws` ever sees it.
 * The token rides in the query string because a browser WebSocket cannot set
 * headers; nothing in this server logs a request URL, and nothing should start.
 */
export function createUpgradeGuard(options: { path: string; gate: TokenGate; allowedOrigins: readonly string[] }) {
  const allowedOrigins = new Set(options.allowedOrigins)
  return async (request: UpgradeRequest): Promise<UpgradeVerdict> => {
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://manor.invalid')
    } catch {
      return { ok: false, status: 404, reason: 'unparseable request target' }
    }
    if (url.pathname !== options.path) return { ok: false, status: 404, reason: 'unknown path' }

    const origin = request.headers.origin
    if (origin !== undefined) {
      let parsed: URL
      try {
        parsed = new URL(origin)
      } catch {
        return { ok: false, status: 401, reason: 'origin not allowed' }
      }
      const sameOrigin = request.headers.host !== undefined && parsed.host === request.headers.host
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || (!sameOrigin && !allowedOrigins.has(parsed.origin))) {
        return { ok: false, status: 401, reason: 'origin not allowed' }
      }
    }

    const allowed = await options.gate.allow(url.searchParams.get('token'))
    return allowed ? { ok: true } : { ok: false, status: 401, reason: 'missing or rejected token' }
  }
}

/** The bits of a raw upgrade socket a refusal touches; narrow so tests can fake it. */
export interface UpgradeSocket {
  write(data: string): unknown
  destroy(): void
}

/** Says no in HTTP and hangs up, rather than leaving a half-open connection. */
export function rejectUpgrade(socket: UpgradeSocket, status: 401 | 404): void {
  const text = status === 401 ? 'Unauthorized' : 'Not Found'
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

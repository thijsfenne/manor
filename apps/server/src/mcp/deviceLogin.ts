import { setTimeout as delay } from 'node:timers/promises'
import { isRecord } from '../isRecord.js'

/**
 * Signing in with a code the user types at the provider (RFC 8628). It is the one flow
 * GitHub offers an app that ships without a secret.
 */
export interface DeviceClient {
  clientId: string
  scope: string
  codeEndpoint: string
  tokenEndpoint: string
}

export interface DeviceCode {
  /** What the user types. */
  userCode: string
  /** What Manor asks with; worth a login, so it never leaves the server. */
  deviceCode: string
  intervalSeconds: number
  expiresAt: number
}

const FETCH_TIMEOUT_MS = 15_000

export async function requestDeviceCode(client: DeviceClient, signal?: AbortSignal): Promise<DeviceCode> {
  const json = await post(client.codeEndpoint, { client_id: client.clientId, scope: client.scope }, signal).catch((error: unknown) => {
    signal?.throwIfAborted()
    throw unreachable(error) ? new Error('Manor could not reach the provider. Check your connection and try again.', { cause: error }) : error
  })
  const { user_code: userCode, device_code: deviceCode, interval, expires_in: expiresIn } = json
  if (typeof userCode !== 'string' || typeof deviceCode !== 'string') throw new Error('The provider gave no code to sign in with.')
  return {
    userCode,
    deviceCode,
    intervalSeconds: typeof interval === 'number' ? interval : 5,
    expiresAt: Date.now() + (typeof expiresIn === 'number' ? expiresIn : 900) * 1_000,
  }
}

/** Asks until the user has answered at the provider; the token answer, or a reason a person can read. */
export async function waitForDeviceLogin(client: DeviceClient, code: DeviceCode, signal?: AbortSignal): Promise<Record<string, unknown> & { access_token: string }> {
  let interval = code.intervalSeconds
  while (Date.now() < code.expiresAt) {
    await delay(interval * 1_000, undefined, { signal })
    const json = await post(client.tokenEndpoint, {
      client_id: client.clientId,
      device_code: code.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }, signal).catch((error: unknown): Record<string, unknown> => {
      signal?.throwIfAborted()
      // One missed question is no answer: the Mac may have slept or changed networks.
      if (unreachable(error)) return { error: 'authorization_pending' }
      throw error
    })
    if (typeof json['access_token'] === 'string') return { ...json, access_token: json['access_token'] }
    switch (json['error']) {
      case 'authorization_pending': break
      case 'slow_down': interval = typeof json['interval'] === 'number' ? json['interval'] : interval + 5; break
      case 'access_denied': throw new Error('The sign-in was cancelled.')
      case 'expired_token': throw new Error('The sign-in was not finished in time.')
      default: throw new Error('The provider did not accept the sign-in.')
    }
  }
  throw new Error('The sign-in was not finished in time.')
}

/** What fetch throws without a connection, and what its deadline throws. */
const unreachable = (error: unknown): boolean =>
  error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')

/** An error comes back as JSON too, with HTTP 200 at GitHub and HTTP 400 in the standard. */
async function post(url: string, fields: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const deadline = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields),
    redirect: 'error',
    signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
  })
  // A provider in trouble answers with a page; that says nothing about the user's answer.
  if (response.status >= 500) return { error: 'authorization_pending' }
  const json: unknown = await response.json().catch(() => undefined)
  return isRecord(json) ? json : {}
}

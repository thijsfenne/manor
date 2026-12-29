import { setTimeout as delay } from 'node:timers/promises'
import { mcpHttpUrl, type McpServerDraft } from '@manor/contracts'
import type { AppConnectionPorts, AppleAccess } from './appConnections.js'
import { appleCalendarMcpDraft } from './mcp/calendarRegistration.js'
import { runEventkit } from './mcp/eventkit.js'
import { beginMcpOAuth, MCP_OAUTH_LOGIN_LIFETIME_MS } from './mcp/oauth.js'
import type { McpProbeResult } from './mcp/probeResult.js'
import { remindersMcpDraft, remindersReachable } from './mcp/remindersRegistration.js'

const isAccess = (value: unknown): value is AppleAccess =>
  value === 'granted' || value === 'denied' || value === 'restricted' || value === 'undetermined'

export function liveAppConnectionPorts(probe: (draft: McpServerDraft) => Promise<McpProbeResult>): AppConnectionPorts {
  return {
    probe,
    signIn: (url, signal) => new Promise((resolve, reject) => {
      beginMcpOAuth(url, {
        signal,
        onResult: (result) => { if (result.status === 'connected') resolve(); else reject(new Error(result.reason)) },
      }).catch(reject)
    }),
    appleAccess: async (helper, app, ask) => {
      // A prompt waits for a person, as long as a browser sign-in may.
      const answer = await runEventkit(helper, ['access', ask, app], ask === 'request' ? MCP_OAUTH_LOGIN_LIFETIME_MS : undefined)
      const access = (answer as { access?: unknown } | null)?.access
      if (!isAccess(access)) throw new Error('macOS did not say whether Manor has access.')
      return access
    },
    appleDraft: (app) => app === 'calendar' ? appleCalendarMcpDraft() : remindersReachable() ? remindersMcpDraft() : undefined,
  }
}

const MOCK_DELAY_MS = 1_800

/**
 * Spike only: no browser, no macOS prompt, no server is called. A sign-in lands after a
 * moment, an address containing "fail" is refused, and `MANOR_MOCK_APPLE=denied` answers
 * the first macOS question with no and every later one with yes.
 */
export function mockAppConnectionPorts(env: NodeJS.ProcessEnv = process.env, delayMs = MOCK_DELAY_MS): AppConnectionPorts {
  const signedIn = new Set<string>()
  let denials = env.MANOR_MOCK_APPLE === 'denied' ? 1 : 0
  const helper = '/mock/manor-eventkit'
  return {
    signIn: async (url, signal) => {
      await delay(delayMs, undefined, { signal })
      if (url.includes('fail')) throw new Error('The sign-in was cancelled.')
      signedIn.add(url)
    },
    appleAccess: async (_helper, _app, ask) => {
      if (ask === 'request') await delay(delayMs)
      if (denials === 0) return 'granted'
      denials -= 1
      return 'denied'
    },
    appleDraft: (app) => app === 'calendar' ? appleCalendarMcpDraft(helper) : remindersMcpDraft({}, helper),
    probe: async (draft) => {
      const url = mcpHttpUrl(draft)
      if (url !== undefined && !signedIn.has(url)) throw new Error(`${url} requires OAuth (HTTP 401)`)
      return { tools: ['search', 'fetch'], readOnlyTools: [], schemaChars: 1_200 }
    },
  }
}

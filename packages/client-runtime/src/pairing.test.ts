import { describe, expect, it } from 'vitest'
import { checkDevice, redeemPairingLink } from './pairing'

const ORIGIN = 'http://100.64.0.1:43179'
const PAIRING_LINK = `${ORIGIN}/pair#code=${'A'.repeat(43)}`

/** A Mac that sends its headers and then never finishes the body. */
function stalledBody(): { fetcher: typeof fetch; signal: () => AbortSignal | undefined } {
  let signal: AbortSignal | undefined
  const fetcher: typeof fetch = async (_input, init) => {
    signal = init?.signal ?? undefined
    return { ok: true, status: 200, json: () => new Promise(() => undefined) } as unknown as Response
  }
  return { fetcher, signal: () => signal }
}

describe('pairing deadlines', () => {
  it('gives up on a pairing reply whose body stalls', async () => {
    const mac = stalledBody()
    const result = await redeemPairingLink(PAIRING_LINK, 'Phone', mac.fetcher, 30)
    expect(result).toEqual({ ok: false, error: expect.stringContaining('Cannot reach your Mac') })
    expect(mac.signal()?.aborted).toBe(true)
  })

  it('reads a device check whose body stalls as unreachable', async () => {
    const mac = stalledBody()
    const result = await checkDevice({ origin: ORIGIN, token: 'tok', deviceId: 'dev_1' }, mac.fetcher, 30)
    expect(result).toBe('unreachable')
    expect(mac.signal()?.aborted).toBe(true)
  })
})

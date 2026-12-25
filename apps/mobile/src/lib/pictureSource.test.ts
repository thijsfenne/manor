import { describe, expect, it } from 'vitest'

import { pictureSource } from './pictureSource'

const MAC = 'https://mac.tailnet.ts.net'
const CHAT = '0b9d2c64-6a53-4e0e-9f0b-3f0f6a1c2d10'
const OTHER_CHAT = '7c1e5a02-91d4-4b7a-8a36-52be0c9d4e21'
/** One server run's signature: 32 characters of base64url. */
const SIGNED = 'Zk3_9aQx-7LmN0pRsTuVwXyZaBcDeFgH'
const SIGNED_AGAIN = 'q1W2e3R4t5Y6u7I8o9P0_-aSdFgHjKlZ'
const link = (path: string, signature = SIGNED, mac = MAC) => `${mac}/media/${path}/${signature}`
const keyOf = (uri: string) => pictureSource(uri).cacheKey

describe('the cache key of a stored picture', () => {
  it.each([`${CHAT}/evt_000012/0`, `${CHAT}/evt_000012/f0`, `${CHAT}/evidence_1/e`])('stays the same when the Mac signs %s again', (path) => {
    expect(keyOf(link(path))).toBe(`${MAC}/media/${path}`)
    expect(keyOf(link(path, SIGNED_AGAIN))).toBe(keyOf(link(path)))
    // The link itself is what gets fetched, so a refused one is still refused.
    expect(pictureSource(link(path, SIGNED_AGAIN)).uri).toBe(link(path, SIGNED_AGAIN))
  })

  it('differs by Mac, chat, message and picture', () => {
    const links = [
      link(`${CHAT}/evt_000012/0`),
      link(`${CHAT}/evt_000012/0`, SIGNED, 'https://studio.tailnet.ts.net'),
      link(`${CHAT}/evt_000012/0`, SIGNED, `${MAC}:8443`),
      link(`${OTHER_CHAT}/evt_000012/0`),
      link(`${CHAT}/evt_000013/0`),
      link(`${CHAT}/evt_000012/1`),
      link(`${CHAT}/evt_000012/f0`),
    ]
    expect(new Set(links.map(keyOf)).size).toBe(links.length)
    expect(links.map(keyOf)).not.toContain(undefined)
  })

  it('is one for every retry, and another for the first page of a PDF', () => {
    const picture = link(`${CHAT}/evt_000012/0`)
    expect(keyOf(`${picture}?retry=2`)).toBe(keyOf(picture))
    expect(pictureSource(`${picture}?retry=2`).uri).toBe(`${picture}?retry=2`)
    const pdf = link(`${CHAT}/evt_000012/f0`)
    expect(keyOf(`${pdf}?preview=1`)).toBe(`${MAC}/media/${CHAT}/evt_000012/f0?preview=1`)
  })

  it.each([
    ['a tool picture, whose file may be written again', link(`${CHAT}/evt_000012/i0`)],
    ['an in-memory chat, whose counted id starts over', link('chat_1/evt_000001/0')],
    ['a Knowledge picture, which has its signature up front', `${MAC}/media/vault/${SIGNED}/2026/plan.png`],
    ['a project icon', `${MAC}/media/project-icon/${SIGNED}/p1/0/favicon.png`],
    ['an unsigned path', `${MAC}/media/${CHAT}/evt_000012/0`],
    ['a link without its Mac', `/media/${CHAT}/evt_000012/0/${SIGNED}`],
    ['an unknown query', `${link(`${CHAT}/evt_000012/f0`)}?view=1`],
    ['a picture from another site', 'https://example.invalid/a.png'],
    ['a picture in the message itself', 'data:image/png;base64,AAAA'],
    ['nothing', ''],
  ])('is left out for %s', (_what, uri) => {
    expect(pictureSource(uri)).toEqual({ uri })
  })
})

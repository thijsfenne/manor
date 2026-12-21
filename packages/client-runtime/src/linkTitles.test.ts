import type { ClientMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { createLinkTitleStore } from './linkTitles'

function harness() {
  let clock = 0
  const timers: (() => void)[] = []
  const sent: ClientMessage[] = []
  const store = createLinkTitleStore({ now: () => clock, schedule: (run) => { timers.push(run) } })
  const tick = () => { for (const run of timers.splice(0)) run() }
  return { store, sent, tick, advance: (ms: number) => { clock += ms } }
}

describe('link titles', () => {
  it('asks once per page, batched, and keeps the answer, a missing title included', () => {
    const { store, sent, tick } = harness()
    store.setSender((message) => { sent.push(message); return true })
    store.want('https://uwv.nl/a')
    store.want('https://uwv.nl/a')
    store.want('https://example.com/')
    tick()
    expect(sent).toEqual([{ type: 'get_link_titles', urls: ['https://uwv.nl/a', 'https://example.com/'] }])
    let heard = 0
    store.subscribe(() => { heard += 1 })
    store.receive({ type: 'link_titles', titles: [{ url: 'https://uwv.nl/a', title: 'Mijn UWV' }, { url: 'https://example.com/', title: null }] })
    expect(heard).toBe(1)
    expect(store.get('https://uwv.nl/a')).toBe('Mijn UWV')
    expect(store.get('https://example.com/')).toBeNull()
    store.want('https://uwv.nl/a')
    tick()
    expect(sent).toHaveLength(1)
  })

  it('never asks for a link off the public web', () => {
    const { store, sent, tick } = harness()
    store.setSender((message) => { sent.push(message); return true })
    for (const url of ['http://localhost:43179/', 'http://192.168.1.2/', 'mailto:a@b.nl', 'http://mac.local/x']) store.want(url)
    tick()
    expect(sent).toEqual([])
  })

  it('asks again on a new socket for what the old one never answered', () => {
    const { store, sent, tick, advance } = harness()
    store.want('https://uwv.nl/a')
    tick()
    expect(sent).toEqual([])
    store.setSender((message) => { sent.push(message); return true })
    tick()
    expect(sent).toEqual([{ type: 'get_link_titles', urls: ['https://uwv.nl/a'] }])
    store.setSender((message) => { sent.push(message); return true })
    tick()
    expect(sent).toHaveLength(2)
    advance(1_000)
    store.want('https://uwv.nl/a')
    tick()
    expect(sent).toHaveLength(2)
  })

  it('keeps an ask a closing socket refused for the next socket', () => {
    const { store, sent, tick } = harness()
    store.setSender(() => false)
    store.want('https://uwv.nl/a')
    tick()
    expect(sent).toEqual([])
    store.setSender((message) => { sent.push(message); return true })
    tick()
    expect(sent).toEqual([{ type: 'get_link_titles', urls: ['https://uwv.nl/a'] }])
  })
})

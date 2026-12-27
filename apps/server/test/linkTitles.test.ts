import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createLinkTitles, pageTitle } from '../src/linkTitles.js'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => {
    server.closeAllConnections()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }))
})

/** One loopback server playing every site; the tests' DNS points every name at it. */
const site = async () => {
  const hits: { url: string; cookie?: string; referer?: string }[] = []
  const server = createServer((request, response) => {
    hits.push({ url: request.url ?? '', ...(request.headers.cookie === undefined ? {} : { cookie: request.headers.cookie }), ...(request.headers.referer === undefined ? {} : { referer: request.headers.referer }) })
    if (request.url === '/page') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'tracker=1' })
      response.end('<html><head><title>\n  Mijn UWV &amp; DigiD &#8211; inloggen\n</title></head><body>…</body></html>')
    } else if (request.url === '/latin') {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(Buffer.concat([Buffer.from('<head><meta charset="iso-8859-1"><title>Caf'), Buffer.from([0xe9]), Buffer.from('</title>')]))
    } else if (request.url === '/moved') {
      response.writeHead(302, { location: '/page' })
      response.end()
    } else if (request.url === '/picture') {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end('<title>not a page</title>')
    } else if (request.url === '/silent') {
      // Never answers: the fetch must give up on its own.
    } else {
      response.writeHead(404)
      response.end()
    }
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { hits, url: (path: string, host = 'pages.example') => `http://${host}:${port}${path}` }
}

/** DNS that answers every name with one address. */
const resolvesTo = (address: string, family = 4) =>
  ((_host: string, _options: unknown, callback: (error: null, addresses: { address: string; family: number }[]) => void) =>
    callback(null, [{ address, family }])) as never

describe('pageTitle', () => {
  it.each(['<title', '<title ', '<title>', '<svg ', '<meta name ', '<meta name="x">', '<title><'])('reads a page of repeated %s without holding the server up', (unit) => {
    const page = unit.repeat(Math.ceil(512 * 1024 / unit.length))
    for (const html of [page, `\u4e00${page}>`]) {
      const started = performance.now()
      pageTitle(html)
      expect(performance.now() - started).toBeLessThan(1_000)
    }
  }, 60_000)

  it('reads past a drawing\'s own title and takes the first card title', () => {
    expect(pageTitle('<svg><title>icon</title></svg><title lang="en">Page</title >')).toBe('Page')
    expect(pageTitle("<meta name='description' content='no'><meta content='First' name='twitter:title'><meta property='og:title' content='Second'>")).toBe('First')
    expect(pageTitle('<title>open <meta property="og:title" content="Card">')).toBe('Card')
  })

  it('reads the head title, else og:title, decoded and folded', () => {
    expect(pageTitle('<head><title> A  &quot;quoted&quot;\n title </title></head>')).toBe('A "quoted" title')
    expect(pageTitle('<head><meta property="og:title" content="From the card"></head><body><svg><title>icon</title></svg>')).toBe('From the card')
    expect(pageTitle('<head></head><body><svg><title>icon</title></svg></body>')).toBeNull()
    expect(pageTitle('<head><title>   </title></head>')).toBeNull()
    expect(pageTitle(`<title>${'x'.repeat(400)}</title>`)?.length).toBe(160)
  })
})

describe('createLinkTitles', () => {
  it('reads a public page\'s title once, without sending cookies or a referrer', async () => {
    const { hits, url } = await site()
    const titles = createLinkTitles({ allowPrivateHosts: true, lookup: resolvesTo('127.0.0.1') })
    expect(await titles.titles([url('/page'), url('/latin')])).toEqual([
      { url: url('/page'), title: 'Mijn UWV & DigiD – inloggen' },
      { url: url('/latin'), title: 'Café' },
    ])
    expect(await titles.titles([url('/page')])).toEqual([{ url: url('/page'), title: 'Mijn UWV & DigiD – inloggen' }])
    expect(hits.filter((hit) => hit.url === '/page')).toEqual([{ url: '/page' }])
  })

  it('follows a redirect, and gives no title for a page that is not HTML or is missing', async () => {
    const { url } = await site()
    const titles = createLinkTitles({ allowPrivateHosts: true, lookup: resolvesTo('127.0.0.1') })
    expect(await titles.titles([url('/moved'), url('/picture'), url('/gone')])).toEqual([
      { url: url('/moved'), title: 'Mijn UWV & DigiD – inloggen' },
      { url: url('/picture'), title: null },
      { url: url('/gone'), title: null },
    ])
  })

  it('refuses a name that resolves to a private address, an IPv4-mapped one included, without a request', async () => {
    const { hits, url } = await site()
    for (const [address, family] of [['127.0.0.1', 4], ['::ffff:127.0.0.1', 6], ['::ffff:7f00:1', 6]] as const) {
      const titles = createLinkTitles({ lookup: resolvesTo(address, family) })
      expect(await titles.titles([url('/page')])).toEqual([{ url: url('/page'), title: null }])
    }
    expect(hits).toEqual([])
  })

  it('never asks a local, LAN or credentialed address', async () => {
    const { hits, url } = await site()
    const titles = createLinkTitles({ allowPrivateHosts: true, lookup: resolvesTo('127.0.0.1') })
    const local = [url('/page', '127.0.0.1'), url('/page', 'localhost'), url('/page', 'mac.local'), url('/page', 'user:secret@pages.example'), 'file:///etc/hosts']
    expect((await titles.titles(local)).map((entry) => entry.title)).toEqual([null, null, null, null, null])
    expect(hits).toEqual([])
  })

  it('gives up on a page that does not answer in time, so the link keeps its short address', async () => {
    const { url } = await site()
    const titles = createLinkTitles({ allowPrivateHosts: true, timeoutMs: 100, lookup: resolvesTo('127.0.0.1') })
    const started = Date.now()
    expect(await titles.titles([url('/silent')])).toEqual([{ url: url('/silent'), title: null }])
    expect(Date.now() - started).toBeLessThan(2_000)
  })
})

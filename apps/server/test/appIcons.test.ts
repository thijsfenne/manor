import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_ICON_PREFIX, createAppIcons } from '../src/appIcons.js'

describe('app icons', () => {
  let stop: (() => void) | undefined
  afterEach(() => stop?.())

  const serve = async (read: (bundle: string) => Promise<Buffer>) => {
    const icons = createAppIcons(read)
    const server = createServer((request, response) => {
      if (!icons.handle(request, response)) response.writeHead(418).end()
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    stop = () => server.close()
    const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    return { icons, get: (link: string) => fetch(origin + link) }
  }

  it('serves an app it handed a link out for, and reads it once', async () => {
    const reads: string[] = []
    const { icons, get } = await serve(async (bundle) => { reads.push(bundle); return Buffer.from('png') })
    const link = icons.src('/Applications/Notes.app')
    expect(icons.src('/Applications/Notes.app')).toBe(link)
    expect(reads).toEqual([])
    const answers = await Promise.all([get(link), get(link)])
    expect(await Promise.all(answers.map((answer) => answer.text()))).toEqual(['png', 'png'])
    expect(answers[0]!.headers.get('content-type')).toBe('image/png')
    expect(reads).toEqual(['/Applications/Notes.app'])
  })

  it('answers 404 for a link it never gave and for an app without an icon', async () => {
    const { icons, get } = await serve(async () => { throw new Error('no icon file') })
    expect((await get(`${APP_ICON_PREFIX}${encodeURIComponent('/Applications/Notes.app')}`)).status).toBe(404)
    expect((await get(icons.src('/Applications/Bare.app'))).status).toBe(404)
    expect((await get('/elsewhere')).status).toBe(418)
  })
})

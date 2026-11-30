import type { CanvasFrame } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { CanvasPictures } from '../src/canvasPictures.js'

const frame: CanvasFrame = { id: 'frame1', title: 'Card', width: 400, height: 300, revision: 1, style: '', tree: { roots: [], layers: {} } }
const picture = 'data:image/png;base64,iVBORw0KGgo='

/** A window socket that keeps the request ids it was sent. */
function windowHost() {
  const asked: string[] = []
  return {
    asked,
    send: (payload: string) => { asked.push((JSON.parse(payload) as { requestId: string }).requestId) },
  }
}

describe('canvas pictures', () => {
  it('asks the latest window and takes the answer only from it', async () => {
    const pictures = new CanvasPictures()
    const first = windowHost()
    const latest = windowHost()
    pictures.register(first)
    pictures.register(latest)
    const drawn = pictures.picture(frame)
    expect(first.asked).toEqual([])
    const requestId = latest.asked[0] ?? ''
    pictures.settle(first, { requestId, ok: true, picture: 'data:image/png;base64,AAAA', scale: 1 })
    pictures.settle(latest, { requestId, ok: true, picture, scale: 0.5 })
    expect(await drawn).toEqual({ picture, scale: 0.5 })
  })

  it('refuses at once with no window, and after the timeout without an answer', async () => {
    const pictures = new CanvasPictures(5)
    await expect(pictures.picture(frame)).rejects.toThrow('No Manor window is open to draw the picture. Work from the outline of read_canvas.')
    pictures.register(windowHost())
    await expect(pictures.picture(frame)).rejects.toThrow('The picture could not be drawn: the Manor window did not answer in time.')
  })

  it('refuses when the window closes mid request or reports a failure', async () => {
    const pictures = new CanvasPictures()
    const host = windowHost()
    pictures.register(host)
    const closing = pictures.picture(frame)
    pictures.unregister(host)
    await expect(closing).rejects.toThrow('The picture could not be drawn: the Manor window closed before it answered.')
    await expect(pictures.picture(frame)).rejects.toThrow('No Manor window is open')

    pictures.register(host)
    const failing = pictures.picture(frame)
    pictures.settle(host, { requestId: host.asked[1] ?? '', ok: false, error: 'The image did not load.' })
    await expect(failing).rejects.toThrow('The picture could not be drawn: The image did not load.')
  })

  it.each([
    { picture: 'data:image/svg+xml;base64,AAAA', scale: 1 },
    { picture: 'data:image/png;base64,AA<script>', scale: 1 },
    { picture: `data:image/png;base64,${'A'.repeat(4 * 1024 * 1024)}`, scale: 1 },
    { picture, scale: 0 },
    { picture, scale: 1.5 },
    { picture },
  ])('refuses a bad answer %#', async (answer) => {
    const pictures = new CanvasPictures()
    const host = windowHost()
    pictures.register(host)
    const drawn = pictures.picture(frame)
    pictures.settle(host, { requestId: host.asked[0] ?? '', ok: true, ...answer })
    await expect(drawn).rejects.toThrow('The picture could not be drawn')
  })
})

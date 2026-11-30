// @vitest-environment jsdom
import type { CanvasLayer } from '@manor/canvas'
import { describe, expect, it } from 'vitest'
import { canvasPictureAnswer, framePicture, framePictureMarkup } from '../src/canvas/framePicture'

const layers: Record<string, CanvasLayer> = {
  card: { id: 'card', kind: 'element', tag: 'div', attrs: { style: 'padding: 24px' }, children: ['line'] },
  line: { id: 'line', kind: 'element', tag: 'p', attrs: { onclick: 'x()' }, children: ['hello'] },
  hello: { id: 'hello', kind: 'text', text: 'Hello <b>' },
}
const frame = { width: 400, height: 300, style: 'background: white', tree: { roots: ['card'], layers } }

describe('a frame picture', () => {
  it('draws the checked layers in a foreignObject of the frame size, under the panel rules', () => {
    const svg = new DOMParser().parseFromString(framePictureMarkup(frame), 'image/svg+xml').documentElement
    const object = svg.querySelector('foreignObject')
    expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual(['400', '300'])
    expect([object?.getAttribute('width'), object?.getAttribute('height')]).toEqual(['400', '300'])
    const host = object?.firstElementChild
    expect(host?.namespaceURI).toBe('http://www.w3.org/1999/xhtml')
    expect(host?.getAttribute('style')).toBe('width: 400px; height: 300px;')
    const rules = host?.querySelector('style')?.textContent ?? ''
    expect(rules).toContain('foreignObject > div { all: initial; display: block; contain: strict; overflow: clip; container-type: size; color-scheme: light; }')
    expect(rules).toContain('foreignObject > div > div { width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }')
    expect(rules).toContain('button { font: inherit; }')
    expect(rules).not.toContain(':host')
    const frameRoot = host?.children[1]
    expect(frameRoot?.getAttribute('style')).toBe('background: white')
    expect(frameRoot?.querySelector('div')?.getAttribute('style')).toBe('padding: 24px')
    expect(frameRoot?.querySelector('p')?.hasAttribute('onclick')).toBe(false)
    expect(frameRoot?.textContent).toBe('Hello <b>')
  })

  it('refuses a tree that does not check', async () => {
    const broken = { ...frame, tree: { roots: ['missing'], layers } }
    expect(() => framePictureMarkup(broken)).toThrow()
    await expect(framePicture(broken)).rejects.toThrow()
  })

  it('answers a request with the picture, or with the reason drawing failed', async () => {
    const request = { type: 'canvas_picture_request' as const, requestId: 'p1', frame: { id: 'f', title: 'Card', revision: 1, ...frame } }
    expect(await canvasPictureAnswer(request, async () => ({ picture: 'data:image/png;base64,AAAA', scale: 1 })))
      .toEqual({ type: 'canvas_picture', requestId: 'p1', ok: true, picture: 'data:image/png;base64,AAAA', scale: 1 })
    expect(await canvasPictureAnswer(request, async () => { throw new Error('the frame did not load as an image') }))
      .toEqual({ type: 'canvas_picture', requestId: 'p1', ok: false, error: 'the frame did not load as an image' })
  })
})

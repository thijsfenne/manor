// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasFrameView, frameBox } from '../src/canvas/CanvasFrameView'

describe('frameBox', () => {
  it('turns a box on screen into the frame’s own pixels at the scale the frame is drawn', () => {
    const origin = { left: 100, top: 50, width: 200, height: 150 }
    expect(frameBox({ left: 110, top: 60, width: 40, height: 20 }, origin, 0.5)).toEqual({ left: 20, top: 20, width: 80, height: 40, ratio: 0.5 })
  })
})

describe('CanvasFrameView', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const tree = { roots: ['b'], layers: { b: { id: 'b', kind: 'element' as const, tag: 'p', attrs: {}, children: ['t'] }, t: { id: 't', kind: 'text' as const, text: 'Hi' } } }
  const show = (selectedId: string | null, onSelect = vi.fn()) => {
    act(() => root.render(<CanvasFrameView frame={{ width: 400, height: 300, style: '', tree }} selectedId={selectedId} onSelect={onSelect} />))
    return onSelect
  }
  const layer = () => {
    const found = Array.from(host.querySelectorAll('div'), (div) => div.shadowRoot).find(Boolean)?.querySelector('p')
    if (!found) throw new Error('the layer was not drawn')
    return found
  }
  const mouse = (type: string, button = 0) => act(() => { layer().dispatchEvent(new MouseEvent(type, { button, bubbles: true, composed: true, cancelable: true })) })

  it('selects with the primary button only', () => {
    const onSelect = show(null)
    mouse('mousedown', 2)
    expect(onSelect).not.toHaveBeenCalled()
    mouse('mousedown')
    expect(onSelect).toHaveBeenCalledWith('b')
  })

  it('outlines the selected layer, and a hovered one only while it is not the selected one', () => {
    show(null)
    expect(host.querySelector('[data-canvas-outline]')).toBeNull()
    mouse('pointermove')
    expect(host.querySelector('[data-canvas-hover]')).not.toBeNull()
    show('b')
    expect(host.querySelector('[data-canvas-outline]')).not.toBeNull()
    expect(host.querySelector('[data-canvas-hover]')).toBeNull()
  })
})

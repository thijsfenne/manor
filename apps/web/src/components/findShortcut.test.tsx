// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFindSurface } from './findShortcut'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function Surface({ id, open, fallback = false, children }: { id: string; open: (() => void) | null; fallback?: boolean; children?: React.ReactNode }) {
  const ref = useFindSurface(open, fallback)
  return <div ref={ref} data-testid={id}><input aria-label={`${id} field`} />{children}</div>
}

const field = (id: string) => host.querySelector<HTMLInputElement>(`[aria-label="${id} field"]`)!
const pressFind = () => {
  const event = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
  window.dispatchEvent(event)
  return event
}

beforeEach(() => {
  // jsdom lays nothing out; every element counts as shown.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('⌘F routing', () => {
  it('opens only the surface holding focus, a panel beside the chat included', () => {
    const chat = vi.fn()
    const panel = vi.fn()
    act(() => root.render(<><Surface id="chat" open={chat} fallback /><Surface id="panel" open={panel} /></>))
    field('panel').focus()
    expect(pressFind().defaultPrevented).toBe(true)
    expect(panel).toHaveBeenCalledTimes(1)
    expect(chat).not.toHaveBeenCalled()
    field('chat').focus()
    pressFind()
    expect(chat).toHaveBeenCalledTimes(1)
    expect(panel).toHaveBeenCalledTimes(1)
  })

  it('picks the innermost surface when a panel sits inside a chat pane', () => {
    const chat = vi.fn()
    const panel = vi.fn()
    act(() => root.render(<Surface id="chat" open={chat} fallback><Surface id="panel" open={panel} /></Surface>))
    field('panel').focus()
    pressFind()
    expect(panel).toHaveBeenCalledTimes(1)
    expect(chat).not.toHaveBeenCalled()
  })

  it('with focus nowhere, goes to the surface last pressed, else the fallback', () => {
    const chat = vi.fn()
    const panel = vi.fn()
    act(() => root.render(<><Surface id="chat" open={chat} fallback /><Surface id="panel" open={panel} /></>))
    pressFind()
    expect(chat).toHaveBeenCalledTimes(1)
    host.querySelector('[data-testid="panel"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    pressFind()
    expect(panel).toHaveBeenCalledTimes(1)
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('a surface with nothing to search claims ⌘F, so neither the chat nor the page finds', () => {
    const chat = vi.fn()
    act(() => root.render(<><Surface id="chat" open={chat} fallback /><Surface id="files" open={null} /></>))
    field('files').focus()
    expect(pressFind().defaultPrevented).toBe(true)
    expect(chat).not.toHaveBeenCalled()
  })

  it('with no chat on screen, the one surface that shows takes ⌘F', () => {
    const page = vi.fn()
    act(() => root.render(<Surface id="knowledge" open={page} />))
    pressFind()
    expect(page).toHaveBeenCalledTimes(1)
  })

  it('leaves ⌘F to an open dialog', () => {
    const chat = vi.fn()
    act(() => root.render(<><Surface id="chat" open={chat} fallback /><div role="dialog"><input aria-label="dialog field" /></div></>))
    field('dialog').focus()
    pressFind()
    expect(chat).not.toHaveBeenCalled()
  })
})

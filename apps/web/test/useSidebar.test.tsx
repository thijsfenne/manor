import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isPhoneLayout } from '../src/phoneLayout'
import { useSidebar } from '../src/useSidebar'
import { useViewportWidth } from '../src/useViewportWidth'

let resized: Set<() => void>
let viewport: { innerWidth: number }
let renders: { phone: boolean; overlay: boolean; collapsed: boolean }[]
let view: ReactTestRenderer

function Workspace() {
  const width = useViewportWidth()
  const phone = isPhoneLayout(width)
  const { overlay, collapsed } = useSidebar(width, phone)
  renders.push({ phone, overlay, collapsed })
  return null
}

beforeEach(() => {
  resized = new Set()
  renders = []
  viewport = {
    innerWidth: 1280,
    addEventListener: (type: string, listener: () => void) => { if (type === 'resize') resized.add(listener) },
    removeEventListener: (_type: string, listener: () => void) => { resized.delete(listener) },
  } as { innerWidth: number }
  vi.stubGlobal('window', viewport)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  act(() => view.unmount())
  vi.unstubAllGlobals()
})

const resizeTo = (width: number) => {
  renders = []
  viewport.innerWidth = width
  // Each listener on its own, as the browser runs them.
  for (const listener of [...resized]) act(listener)
}

it('watches the window once, so one resize step renders the workspace once', () => {
  act(() => { view = create(<Workspace />) })
  expect(resized.size).toBe(1)
  resizeTo(1200)
  expect(renders).toEqual([{ phone: false, overlay: false, collapsed: false }])
})

it('turns into a closed drawer below the chat floor, opens on the list on a phone, and docks again when wide', () => {
  act(() => { view = create(<Workspace />) })
  resizeTo(640)
  expect(renders.at(-1)).toEqual({ phone: false, overlay: true, collapsed: true })
  resizeTo(390)
  expect(renders.at(-1)).toEqual({ phone: true, overlay: true, collapsed: false })
  resizeTo(1280)
  expect(renders.at(-1)).toEqual({ phone: false, overlay: false, collapsed: false })
  // The drawer left open on the phone does not stand open on the way back down.
  resizeTo(640)
  expect(renders.at(-1)).toEqual({ phone: false, overlay: true, collapsed: true })
})

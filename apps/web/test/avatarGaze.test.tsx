import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Blobatar } from '@manor/blobatar/react'
import type { FaceState } from '@manor/client-runtime/face-activity'
import { Avatar } from '../src/components/Avatar'

/** Whether the latest render lets the face look at the mouse, and how it hears that the eyes left home. */
const gaze = vi.hoisted(() => ({ active: undefined as boolean | undefined, away: (_away: boolean) => {} }))
vi.mock('../src/components/faceGaze', () => ({
  useFaceGaze: (_slot: unknown, active: boolean, _face: string, onAway: (away: boolean) => void) => {
    gaze.active = active
    gaze.away = onAway
  },
}))
/** The reader's motion setting, in place before the face module asks for it. */
const motion = vi.hoisted(() => {
  const setting = { reduced: false }
  Object.assign(globalThis, { matchMedia: () => ({ get matches() { return setting.reduced }, addEventListener: () => {}, removeEventListener: () => {} }) })
  return setting
})

let view: ReactTestRenderer
let intersect: (entries: { isIntersecting: boolean }[]) => void
let pageChanged: () => void
let page: { visibilityState: string; focused: boolean }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  page = { visibilityState: 'visible', focused: true }
  vi.stubGlobal('document', {
    get visibilityState() { return page.visibilityState },
    hasFocus: () => page.focused,
    addEventListener: (_event: string, callback: () => void) => { pageChanged = callback },
    removeEventListener: () => {},
  })
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect() {}
  })
})

afterEach(() => {
  act(() => view.unmount())
  motion.reduced = false
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

type Moment = { working?: boolean; face?: FaceState; src?: string }
const face = (props: Moment = {}) => <Avatar name="Smith" color="var(--color-dim)" size={32} {...props} />
function show(props: Moment = {}) {
  act(() => { view = create(face(props), { createNodeMock: () => ({ querySelector: () => null, querySelectorAll: () => [] }) }) })
  act(() => intersect([{ isIntersecting: true }]))
}

it('lets a resting face look only while it can be seen', () => {
  show()
  expect(gaze.active).toBe(true)
  act(() => intersect([{ isIntersecting: false }]))
  expect(gaze.active).toBe(false)
  act(() => intersect([{ isIntersecting: true }]))
  act(() => { page.visibilityState = 'hidden'; pageChanged() })
  expect(gaze.active).toBe(false)
})

it.each<Moment>([{ working: true }, { working: true, face: 'typing' }, { face: 'needs' }, { face: 'waiting' }, { face: 'done' }, { face: 'failed' }, { src: 'data:image/png;base64,AA==' }])('keeps the eyes of a face that is not resting to themselves: %o', (props) => {
  show(props)
  expect(gaze.active).toBe(false)
})

it('leaves a reader who asked for less motion alone', () => {
  motion.reduced = true
  show()
  expect(gaze.active).toBe(false)
})

it('waits until a face is home from work', () => {
  show({ working: true })
  act(() => view.update(face()))
  expect(gaze.active).toBe(false)
  act(() => { vi.advanceTimersByTime(600) })
  expect(gaze.active).toBe(true)
})

it('stays drawn live after the window loses focus until the eyes are home', () => {
  show()
  act(() => gaze.away(true))
  act(() => { page.focused = false; pageChanged() })
  expect(view.root.findByType(Blobatar).props.animate).toBe('always')
  act(() => gaze.away(false))
  expect(view.root.findByType(Blobatar).props.animate).toBeUndefined()
})

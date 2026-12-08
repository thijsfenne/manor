// @vitest-environment jsdom
import type { CanvasDesignSummary } from '@manor/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDesignBodies, type DesignBodies } from '../src/canvas/frameBodies'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})

const summary = (id: string, revision: number): CanvasDesignSummary =>
  ({ id, title: id, revision, frames: [], undo: false, redo: false }) as unknown as CanvasDesignSummary

function Asker({ wanted, bodies, ask, priorityId }: { wanted: readonly CanvasDesignSummary[]; bodies: DesignBodies; ask: (designId: string) => boolean; priorityId?: string | null }) {
  useDesignBodies(wanted, bodies, true, ask, priorityId)
  return null
}

it('moves on to the next design when an unreadable one answers null again', () => {
  const ask = vi.fn((_designId: string) => true)
  const [a1, b1, a2, b2] = [summary('a', 1), summary('b', 1), summary('a', 2), summary('b', 2)]
  const draw = (wanted: readonly CanvasDesignSummary[], bodies: DesignBodies) => act(() => root.render(<Asker wanted={wanted} bodies={bodies} ask={ask} />))
  draw([a1, b1], {})
  // Another view's body arriving is not the answer this one waits for.
  draw([a1, b1], { c: null })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a'])
  draw([a1, b1], { a: null })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
  // A new revision of the design that does not read is asked for, and its null answer frees the queue.
  draw([a2, b1], { a: null, b: null })
  draw([a2, b1], { a: null, b: null })
  draw([a2, b2], { a: null, b: null })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a', 'b'])
})

it('re-fetches an evicted design immediately when it becomes the priority design opened for editing', () => {
  const ask = vi.fn((_designId: string) => true)
  const [a1, b1] = [summary('a', 1), summary('b', 1)]
  const wanted = [a1, b1]
  const bodyOf = (id: string) => ({ id, title: id, revision: 1, undo: false, redo: false, frames: [] }) as never
  const draw = (bodies: DesignBodies, priorityId?: string | null) =>
    act(() => root.render(<Asker wanted={wanted} bodies={bodies} ask={ask} priorityId={priorityId} />))

  draw({})
  draw({ a: bodyOf('a') })
  draw({ a: bodyOf('a'), b: bodyOf('b') })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])

  // Simulate `a` getting evicted from the cache; passive previews do not thrash,
  // but opening `a` as priorityId re-fetches it immediately.
  draw({ b: bodyOf('b') })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
  draw({ b: bodyOf('b') }, 'a')
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a'])
})

it('re-fetches a preview card automatically when it scrolls out, is evicted, and scrolls back into view', () => {
  const ask = vi.fn((_designId: string) => true)
  const [a1, b1] = [summary('a', 1), summary('b', 1)]
  const bodyOf = (id: string) => ({ id, title: id, revision: 1, undo: false, redo: false, frames: [] }) as never
  const draw = (wanted: readonly CanvasDesignSummary[], bodies: DesignBodies) =>
    act(() => root.render(<Asker wanted={wanted} bodies={bodies} ask={ask} />))

  draw([a1, b1], {})
  draw([a1, b1], { a: bodyOf('a') })
  draw([a1, b1], { a: bodyOf('a'), b: bodyOf('b') })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])

  // Card `a` scrolls out of view and is later evicted from the cache.
  draw([b1], { b: bodyOf('b') })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])

  // Card `a` scrolls back into view: its stale asked entry was pruned so it re-fetches immediately.
  draw([a1, b1], { b: bodyOf('b') })
  expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a'])
})

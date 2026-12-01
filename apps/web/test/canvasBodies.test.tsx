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

function Asker({ wanted, bodies, ask }: { wanted: readonly CanvasDesignSummary[]; bodies: DesignBodies; ask: (designId: string) => boolean }) {
  useDesignBodies(wanted, bodies, true, ask)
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

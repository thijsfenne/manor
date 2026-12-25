// @vitest-environment jsdom
import type { AgentConfig } from '@manor/contracts'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Markdown, type MarkdownLinks } from '@/components/Markdown'
import { takeDrawn } from '@/test/nativeViews'

vi.mock('react-native', () => import('@/test/nativeViews'))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('react-native-gesture-handler', () => ({
  Gesture: { Native: () => ({ blocksExternalGesture: () => undefined }) },
  GestureDetector: ({ children }: { children: unknown }) => children,
}))
vi.mock('@hugeicons/react-native', async () => ({ HugeiconsIcon: (await import('@/test/nativeViews')).nativeView('icon') }))
vi.mock('@react-native-masked-view/masked-view', async () => ({ default: (await import('@/test/nativeViews')).nativeView('mask') }))
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }))
vi.mock('expo-image', async () => ({ Image: (await import('@/test/nativeViews')).nativeView('image') }))
vi.mock('expo-clipboard', () => ({}))
vi.mock('@/components/Attachments', () => ({ ImageViewer: () => null }))
vi.mock('@/components/Blobatar', () => ({ Blobatar: () => null }))
vi.mock('@/components/ThreadPager', async () => ({ PagerSwipe: (await import('react')).createContext(undefined) }))

const NOBODY: AgentConfig[] = []

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
  takeDrawn()
})
afterEach(() => root.unmount())

const show = (text: string, more: { agents?: AgentConfig[]; links?: MarkdownLinks } = {}) =>
  flushSync(() => root.render(<Markdown agents={NOBODY} text={text} {...more} />))

/** The same text drawn from nothing, which is what a streamed reply must look like. */
function drawnAtOnce(text: string): string {
  const at = document.createElement('div')
  const once = createRoot(at)
  flushSync(() => once.render(<Markdown agents={NOBODY} text={text} />))
  const tree = at.innerHTML
  once.unmount()
  return tree
}

const PART = [
  '## Plan', '', 'The room is **booked** and `src/plan/room.ts` holds [the source](https://example.com/a).', '',
  '- first *thing*', '- second `thing`', '  wrapped line', '- [x] done', '- https://example.com/b', '',
  '| Name | State |', '| --- | :---: |', '| Iris | **ok** |', '| Sage | waits |', '',
  '1. one', '2. two', '', '> a quote', '> over two lines', '', '![plan](https://example.com/plan.png)', '',
  '```ts', 'const value = 1', '', 'const other = 2', '```', '', 'A closing line.', '',
]
const REPLY = [...PART, ...PART].join('\n')

describe('a streamed reply', () => {
  it('draws only the block that grows', () => {
    show('First paragraph.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| c | d |\n\nLast')
    expect(takeDrawn()).toContain('First paragraph.')
    show('First paragraph.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| c | d |\n\nLast words')
    expect(takeDrawn()).toEqual(['Last words'])
    show('First paragraph.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| c | d |\n\nLast words\n\nNext')
    expect(takeDrawn()).toEqual(['Next'])
  })

  it('looks at every step as if it was drawn at once', () => {
    // Each step draws the whole reply again, so the text is short and the steps are small.
    for (let end = 12; end < REPLY.length + 12; end += 12) {
      const text = REPLY.slice(0, end)
      show(text)
      expect(host.innerHTML).toBe(drawnAtOnce(text))
    }
  })

  it('redraws a block that later characters turn into another one', () => {
    const text = 'Before\n\na | b\n- | -\n1 | 2\n\n~~~\nopen **code**\n\n- not a list\n~~~\n\n- item\n  goes on\n- [ ] task\n\n[a link](https://example.com)\n***\n![alt](https://example.com/a.png) after'
    for (let end = 1; end <= text.length; end += 1) {
      show(text.slice(0, end))
      expect(host.innerHTML).toBe(drawnAtOnce(text.slice(0, end)))
    }
  })

  it('redraws finished blocks when the roster or the links they read change', () => {
    const text = 'Ask @Iris about `src/plan.ts`.\n\nMore'
    show(text)
    expect(host.querySelector('[data-pressable]')).toBeNull()

    show(text, { agents: [{ id: 'iris', name: 'Iris', color: '#123456' } as AgentConfig] })
    expect(host.innerHTML).toContain('#123456')

    const opened: string[] = []
    const links = (by: string): MarkdownLinks => ({ repo: { resolve: (path) => path, open: (path) => opened.push(`${by} ${path}`) } })
    for (const by of ['first', 'second']) {
      show(text, { links: links(by) })
      host.querySelector('[data-pressable]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    expect(opened).toEqual(['first src/plan.ts', 'second src/plan.ts'])
  })
})

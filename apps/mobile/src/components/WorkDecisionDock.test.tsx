// @vitest-environment jsdom
import type { WorkHandoffRow } from '@manor/client-runtime/state'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { WaitingDock, WorkDecisionDock } from '@/components/WorkDecisionDock'

vi.mock('react-native', () => import('@/test/nativeViews'))
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('@/test/nativeViews')
  const animation = { duration: () => animation }
  return {
    default: { View }, Easing: { bezier: () => undefined }, FadeIn: animation, FadeOut: animation, ReduceMotion: {},
    interpolate: () => 0, useAnimatedStyle: () => ({}), useSharedValue: () => ({ get: () => 0, set: () => undefined }), withTiming: () => 0,
  }
})
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('@/components/CardButton', async () => ({ CardButton: (await import('@/test/nativeViews')).nativeView('button') }))
vi.mock('@/components/GlassSurface', () => ({ GlassSurface: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/FadingScrollView', () => ({
  FadingScrollView: ({ contentContainerStyle, children }: { contentContainerStyle: object[]; children: ReactNode }) => (
    <main data-style={JSON.stringify(Object.assign({}, ...contentContainerStyle))}>{children}</main>
  ),
}))
vi.mock('@/components/KeyboardFooter', () => ({ FOOTER_GAP: 8 }))
vi.mock('@/components/WorkResultBody', () => ({ useConfirmWait: () => undefined }))
vi.mock('@/lib/glassMotion', () => ({ glassRise: undefined, glassSink: undefined }))
vi.mock('@/lib/useWorkProposal', () => ({ useWorkProposal: () => ({ accepting: false, error: null }) }))
vi.mock('@/providers/WorkspaceProvider', () => ({ useWorkspaceActions: () => ({ askCheckoutStatus: () => undefined }), useWorkspaceStatus: () => 'live' }))

const ready = { kind: 'work_handoff', key: 'work:1', handoffId: '1', title: 'Export', session: 'ready', report: { handoffId: '1', workChatId: 'c1', decision: 'open', version: 1 } } as unknown as WorkHandoffRow

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => root.unmount())

const dock = (direct: boolean) => (
  <WorkDecisionDock rows={[ready]} inView={new Set()} direct={direct} expanded={false} room={400} onExpand={() => undefined} bots={[]} onReject={() => undefined} onReveal={() => undefined} onRequestChanges={() => undefined} />
)
/** The style of the box straight around the rows. */
const boxOf = (label: string) => {
  const box = [...host.querySelectorAll('native-view')].find((view) => view.getAttribute('data-props')!.includes(label))!
  return (JSON.parse(box.getAttribute('data-props')!) as { style: Record<string, number> }).style
}

it('gives the row of a Session equal room above and below', () => {
  flushSync(() => root.render(dock(true)))
  expect(host.textContent).toContain('Export')
  expect(boxOf('"accessibilityLabel":"Needs you"')).toEqual({ padding: 4 })
})

it('gives the waiting row the same', () => {
  flushSync(() => root.render(<WaitingDock onOpen={() => undefined} />))
  expect(boxOf('"padding":4')).toEqual({ padding: 4 })
})

it('lets the last row of the open list scroll clear of the pill', () => {
  flushSync(() => root.render(dock(false)))
  expect(JSON.parse(host.querySelector('main')!.dataset.style!)).toEqual({ padding: 4, paddingBottom: 48 })
})

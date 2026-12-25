// @vitest-environment jsdom
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AttachmentThumbnail } from '@/components/Attachments'

vi.mock('react-native', async () => {
  const views = await import('@/test/nativeViews')
  return { ...views, ActivityIndicator: views.nativeView('spinner'), FlatList: views.nativeView('list') }
})
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: () => null }))
vi.mock('react-native-reanimated', () => ({ default: {}, Easing: {}, Extrapolation: {} }))
vi.mock('react-native-safe-area-context', () => ({}))
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }))
vi.mock('expo-image', async () => ({ Image: (await import('@/test/nativeViews')).nativeView('image') }))
vi.mock('expo-web-browser', () => ({}))
vi.mock('@/components/GlassIconButton', () => ({ GlassIconButton: () => null }))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('@/components/ViewerModal', () => ({ ViewerModal: () => null }))
vi.mock('@/components/ZoomableImage', () => ({ ZoomableImage: () => null, usePageZoom: () => ({}) }))
vi.mock('@/lib/viewerOrientation', () => ({ useKeepPage: () => undefined }))

const PICTURE = 'https://mac.tailnet.ts.net/media/0b9d2c64-6a53-4e0e-9f0b-3f0f6a1c2d10/evt_000012/0'

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => root.unmount())

const drawnSource = (src: string): unknown => {
  flushSync(() => root.render(<AttachmentThumbnail image={{ name: 'plan.png', src }} onOpen={() => undefined} size={120} />))
  const props = JSON.parse(host.querySelector('native-image')?.getAttribute('data-props') ?? '{}') as { source?: unknown }
  return props.source
}

it('keeps a sent picture under one cache key when a restarted Mac signs it again', () => {
  for (const signature of ['a'.repeat(32), 'b'.repeat(32)]) {
    expect(drawnSource(`${PICTURE}/${signature}`)).toEqual({ uri: `${PICTURE}/${signature}`, cacheKey: PICTURE })
  }
})

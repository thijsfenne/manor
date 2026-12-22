import type { LegendListRef } from '@legendapp/list/react-native'
import { useEffect, type RefObject } from 'react'
import { Settings } from 'react-native'
import { runOnJS, runOnUI, useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated'

import { ENABLED, post } from '@/lib/bench'

const POST_EVERY_MS = 1_000
/** Past the first and the last row there is nothing to come late. */
const NOWHERE = 1e9

/**
 * Watches the open thread for `simctl launch … -benchOpen <chatId> -benchScroll 1` while the
 * script swipes it, and posts a `scroll` mark a second: `frames`, when the UI thread drew and
 * where the thread stood; `js`, when JavaScript ran a frame; `shown`, the span of rows the
 * list held at each of those. Returns the offset the list reports into.
 */
function useScrollWatch(listRef: RefObject<LegendListRef | null>, topInset: number): SharedValue<number> | undefined {
  const offset = useSharedValue(0)
  const frames = useSharedValue<number[]>([])
  const watching = String(Settings.get('benchScroll')) === '1'
  useFrameCallback(() => {
    if (watching) frames.get().push(Date.now(), offset.get())
  })
  useEffect(() => {
    if (!watching) return undefined
    let js: number[] = []
    let shown: number[] = []
    let viewport = 0
    let frame = requestAnimationFrame(function tick() {
      const state = listRef.current?.getState()
      js.push(Date.now())
      if (state !== undefined) {
        const { startBuffered, endBuffered } = state
        viewport = state.scrollLength
        const top = startBuffered <= 0 ? -NOWHERE : topInset + state.positionAtIndex(startBuffered)
        const bottom = endBuffered >= state.data.length - 1 ? NOWHERE : topInset + state.positionAtIndex(endBuffered) + state.sizeAtIndex(endBuffered)
        shown.push(Date.now(), top, bottom)
      }
      frame = requestAnimationFrame(tick)
    })
    const send = (drawn: number[]) => {
      post(JSON.stringify({ name: 'scroll', viewport, frames: drawn, js, shown }))
      js = []
      shown = []
    }
    const timer = setInterval(() => {
      runOnUI(() => {
        'worklet'
        const drawn = frames.get()
        frames.set([])
        runOnJS(send)(drawn)
      })()
    }, POST_EVERY_MS)
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
    }
  }, [frames, listRef, offset, topInset, watching])
  return offset
}

/** Nothing outside a bench build: the check folds at bundle time. */
export const useBenchScroll: typeof useScrollWatch = ENABLED ? useScrollWatch : () => undefined

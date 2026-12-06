import { useEffect, useRef, useState } from 'react'
import { Settings } from 'react-native'

import { serverMediaUri } from '@/lib/connection'

/**
 * Timing marks for the reopen benchmark (`scripts/bench-reopen.mjs`). Only a build bundled
 * with `EXPO_PUBLIC_MANOR_BENCH=1` sends them; in every other build the check folds to
 * false at bundle time and the marks cost nothing.
 */
const ENABLED = process.env.EXPO_PUBLIC_MANOR_BENCH === '1'

/**
 * Posts a mark to the connected Mac's `/bench` once the frame that shows it is drawn. The
 * simulator shares the Mac's clock, so the script compares `painted` with its own times.
 */
export function benchMark(name: string, detail: Record<string, string | number> = {}): void {
  if (!ENABLED) return
  const at = Date.now()
  requestAnimationFrame(() => post(JSON.stringify({ name, at, painted: Date.now(), ...detail })))
}

/**
 * Marks `screen` once the frame that first shows `ready` content is drawn, with `born`, the
 * time of the screen's first render, so the script reads how long the screen took to fill.
 */
export function useBenchScreen(screen: string, ready: boolean): void {
  const [born] = useState(Date.now)
  const marked = useRef(false)
  useEffect(() => {
    if (!ENABLED || !ready || marked.current) return
    marked.current = true
    benchMark('screen', { screen, born })
  }, [born, ready, screen])
}

/** A mark drawn before the saved Mac is read waits for it. */
function post(body: string): void {
  const url = serverMediaUri('/bench')
  if (url === undefined) {
    setTimeout(() => post(body), 50)
    return
  }
  void fetch(url, { method: 'POST', body }).catch(() => {})
}

/**
 * The chat a bench launch opens on, from `simctl launch … -benchOpen <chatId>`, which the
 * system hands the app as a launch argument. It opens the way a tapped notification does.
 */
export function benchLaunchChat(): string | null {
  if (!ENABLED) return null
  const chatId: unknown = Settings.get('benchOpen')
  return typeof chatId === 'string' && chatId !== '' ? chatId : null
}

interface StartupTiming {
  startTime?: number | null
  initializeRuntimeStart?: number | null
  executeJavaScriptBundleEntryPointStart?: number | null
}

/**
 * When the native app started, its JavaScript runtime came up and the bundle began, on
 * the wall clock, from the runtime's own startup timing. The script times a cold launch
 * from `start` as well as from its own launch command, which on a simulator adds seconds
 * of its own.
 */
export function benchStartup(): Record<string, number> {
  if (!ENABLED) return {}
  // React Native's own extension of `performance`, not in the DOM types.
  const timing = (performance as unknown as { rnStartupTiming?: StartupTiming }).rnStartupTiming ?? {}
  const origin = Date.now() - performance.now()
  const wall = (value: number | null | undefined) => value == null ? 0 : Math.round(origin + value)
  return { start: wall(timing.startTime), runtime: wall(timing.initializeRuntimeStart), bundle: wall(timing.executeJavaScriptBundleEntryPointStart) }
}

import { router, type Href } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Settings } from 'react-native'

import { serverMediaUri } from '@/lib/connection'

/**
 * Timing marks for the reopen benchmark (`scripts/bench-reopen.mjs`). Only a build bundled
 * with `EXPO_PUBLIC_MANOR_BENCH=1` sends them; in every other build the check folds to
 * false at bundle time and the marks cost nothing.
 */
export const ENABLED = process.env.EXPO_PUBLIC_MANOR_BENCH === '1'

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
 * A screen that is not ready at once also marks `shown`, the frame its loading state is drawn in.
 */
export function useBenchScreen(screen: string, ready: boolean): void {
  const [born] = useState(Date.now)
  const marked = useRef(false)
  useEffect(() => {
    if (ENABLED) benchMark('shown', { screen, born })
  }, [born, screen])
  useEffect(() => {
    if (!ENABLED || !ready || marked.current) return
    marked.current = true
    benchMark('screen', { screen, born })
  }, [born, ready, screen])
}

/** A mark drawn before the saved Mac is read waits for it. */
export function post(body: string): void {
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

const pressable = new Map<string, (open: boolean) => void>()

/** Registers what opens a view that is no route, such as a sheet, so the tour can press it; the first one keeps the name. */
export function useBenchPress(name: string, press: (open: boolean) => void): void {
  useEffect(() => {
    if (ENABLED && !pressable.has(name)) pressable.set(name, press)
  }, [name, press])
}

const TOUR_CHAT = 'chat-dm-smith'
const TABS: Record<string, Href> = { sessions: '/sessions', knowledge: '/knowledge', search: '/search' }
const ROOMS: Record<string, Href> = {
  routines: '/routines',
  plugins: '/plugins',
  artifacts: '/artifacts',
  'new-chat': '/new-chat',
  agent: { pathname: '/agent/[chatId]', params: { chatId: TOUR_CHAT } },
  tasks: { pathname: '/agent/[chatId]/[list]', params: { chatId: TOUR_CHAT, list: 'tasks' } },
  files: { pathname: '/files/[chatId]', params: { chatId: TOUR_CHAT } },
}

/**
 * Opens every screen twice from the agents list, for `simctl launch … -benchTour 1`, and marks
 * each `press`. `painted` of a press is the second frame after it: the screen's first render is
 * then committed, also for a tab that stays mounted and so never marks itself again.
 */
export async function benchTour(): Promise<void> {
  if (!ENABLED || String(Settings.get('benchTour')) !== '1') return
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
  await wait(4_000)
  for (const pass of ['first', 'again']) {
    for (const screen of [...Object.keys(TABS), ...Object.keys(ROOMS), ...pressable.keys()]) {
      const at = Date.now()
      const tab = TABS[screen]
      const room = ROOMS[screen]
      if (tab !== undefined) router.navigate(tab)
      else if (room !== undefined) router.push(room)
      else pressable.get(screen)?.(true)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        post(JSON.stringify({ name: 'press', screen, pass, at, painted: Date.now() }))
      }))
      await wait(1_500)
      if (tab !== undefined) router.navigate('/')
      else if (room !== undefined) router.back()
      else pressable.get(screen)?.(false)
      await wait(900)
    }
  }
  benchMark('toured')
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

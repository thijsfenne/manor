import { useSyncExternalStore } from 'react'

/**
 * Whether anyone can see the page, and whether its window has the keyboard.
 *
 * Chromium in the desktop shell never learns that a hidden or minimized window is gone:
 * `document.hidden` stays false and every loop keeps drawing. The shell reports the
 * window itself, and while it is gone this module tells the page the truth, so code
 * that already rests on `visibilitychange` (the stage scene's SDK among it) rests here
 * too. `<html>` carries `data-window-hidden` meanwhile, which pauses every CSS animation.
 */
let desktopShown = true
let bridged = false
const listeners = new Set<() => void>()

function readShown(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

function readFocused(): boolean {
  return typeof document !== 'undefined' && typeof document.hasFocus === 'function' && document.hasFocus()
}

function publish(): void {
  for (const listener of listeners) listener()
}

/** Overrides the two visibility reads while the shell says the window is gone, then lets go. */
function tellPage(shown: boolean): void {
  if (shown) {
    Reflect.deleteProperty(document, 'hidden')
    Reflect.deleteProperty(document, 'visibilityState')
  } else {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  }
  document.documentElement.toggleAttribute('data-window-hidden', !shown)
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Listens to the desktop shell once; main calls it before the first render. */
export function installWindowShown(): void {
  if (bridged || typeof window === 'undefined') return
  bridged = true
  window.manorDesktop?.onWindowShown?.((value) => {
    const shown = value !== false
    if (shown === desktopShown) return
    desktopShown = shown
    tellPage(shown)
  })
}

/** One set of page listeners while anything subscribes, none after the last one leaves. */
function subscribe(listener: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', publish)
    window.addEventListener('focus', publish)
    window.addEventListener('blur', publish)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    document.removeEventListener('visibilitychange', publish)
    window.removeEventListener('focus', publish)
    window.removeEventListener('blur', publish)
  }
}

/** False while the tab is hidden or the desktop window is hidden or minimized. */
export function useWindowShown(): boolean {
  return useSyncExternalStore(subscribe, readShown, () => true)
}

/** True while the window has the keyboard, which is when idle decoration plays. */
export function useWindowFocused(): boolean {
  return useSyncExternalStore(subscribe, readFocused, () => false)
}

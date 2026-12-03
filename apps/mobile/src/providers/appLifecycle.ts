/**
 * The part of React Native's `AppState` the providers listen to. Kept structural so
 * this module stays free of `react-native` and runs under plain vitest.
 */
export interface AppStateSource {
  currentState: string
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void }
}

export interface ForegroundOptions {
  /** A connection that is not live retries on return instead of waiting out its backoff. */
  isLive: () => boolean
  /** The socket may have died unannounced while the app was away. */
  onResume: () => void
  /** Runs on every return to the foreground, resume or not. */
  onForeground: () => void
}

/**
 * A socket left in the background may be dead without having said so, however short
 * the absence, so every return from the background resumes it. A glance at a system
 * sheet only makes the app inactive and keeps the socket as it is, unless it was
 * already down. Returns the teardown.
 */
export function watchForeground(appState: AppStateSource, options: ForegroundOptions): () => void {
  let away = appState.currentState === 'background'
  const subscription = appState.addEventListener('change', (state) => {
    if (state === 'background') away = true
    if (state !== 'active') return
    if (away || !options.isLive()) options.onResume()
    options.onForeground()
    away = false
  })
  return () => subscription.remove()
}

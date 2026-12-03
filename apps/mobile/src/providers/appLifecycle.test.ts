import { describe, expect, it, vi } from 'vitest'

import { watchForeground, type AppStateSource } from './appLifecycle'

function appState(currentState = 'active') {
  let listener: (state: string) => void = () => {}
  const remove = vi.fn()
  const source: AppStateSource = {
    currentState,
    addEventListener: (_type, next) => {
      listener = next
      return { remove }
    },
  }
  return { source, remove, emit: (state: string) => listener(state) }
}

describe('mobile foreground resume', () => {
  it('resumes on every return from the background, and when not live, and refreshes push on every return', () => {
    const state = appState()
    const onResume = vi.fn()
    const onForeground = vi.fn()
    let live = true
    const stop = watchForeground(state.source, { isLive: () => live, onResume, onForeground })

    // A system sheet over the app: inactive only, the socket stays as it is.
    state.emit('inactive')
    state.emit('active')
    expect(onResume).not.toHaveBeenCalled()

    state.emit('inactive')
    state.emit('background')
    state.emit('active')
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onForeground).toHaveBeenCalledTimes(2)

    // Down before it left: even a glance retries now rather than after its backoff.
    live = false
    state.emit('inactive')
    state.emit('active')
    expect(onResume).toHaveBeenCalledTimes(2)

    stop()
    expect(state.remove).toHaveBeenCalled()
  })

  it('counts an absence that began before it was watching', () => {
    const state = appState('background')
    const onResume = vi.fn()
    const stop = watchForeground(state.source, { isLive: () => true, onResume, onForeground: () => {} })
    state.emit('active')
    expect(onResume).toHaveBeenCalledOnce()
    stop()
  })
})

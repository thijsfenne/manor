// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

describe('installWindowShown', () => {
  afterEach(() => {
    vi.resetModules()
    delete window.manorDesktop
    Reflect.deleteProperty(document, 'hidden')
    Reflect.deleteProperty(document, 'visibilityState')
    document.documentElement.removeAttribute('data-window-hidden')
  })

  it('tells the page a hidden shell window is hidden, then lets go when it is back', async () => {
    let report: (shown: boolean) => void = () => undefined
    window.manorDesktop = { onWindowShown: (listener: (shown: boolean) => void) => { report = listener; return () => undefined } } as never
    const { installWindowShown } = await import('./windowShown')
    installWindowShown()
    const changes = vi.fn()
    document.addEventListener('visibilitychange', changes)
    report(true)
    expect(changes).not.toHaveBeenCalled()

    report(false)
    expect(document.hidden).toBe(true)
    expect(document.visibilityState).toBe('hidden')
    expect(document.documentElement.hasAttribute('data-window-hidden')).toBe(true)

    report(true)
    expect(document.hidden).toBe(false)
    expect(document.visibilityState).toBe('visible')
    expect(document.documentElement.hasAttribute('data-window-hidden')).toBe(false)
    expect(changes).toHaveBeenCalledTimes(2)
    document.removeEventListener('visibilitychange', changes)
  })
})

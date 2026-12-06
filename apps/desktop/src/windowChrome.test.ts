import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { bindPageFullscreen, bindWindowChrome, bindWindowShown, isZoomShortcut, nextZoomLevel, trafficLightPositionForZoom, TRAFFIC_LIGHT_X } from './windowChrome'

describe('trafficLightPositionForZoom', () => {
  it('leaves X at 18 and keeps the lights on the zoomed top bar\'s centre line', () => {
    expect(trafficLightPositionForZoom(1)).toEqual({ x: TRAFFIC_LIGHT_X, y: 12 })
    expect(trafficLightPositionForZoom(0.8)).toEqual({ x: TRAFFIC_LIGHT_X, y: 8 })
    expect(trafficLightPositionForZoom(0.5)).toEqual({ x: TRAFFIC_LIGHT_X, y: 3 })
    expect(trafficLightPositionForZoom(1.2)).toEqual({ x: TRAFFIC_LIGHT_X, y: 16 })
  })

  it('treats a missing zoom as 1 rather than parking the lights at 0,0', () => {
    expect(trafficLightPositionForZoom(Number.NaN)).toEqual({ x: TRAFFIC_LIGHT_X, y: 12 })
    expect(trafficLightPositionForZoom(0)).toEqual({ x: TRAFFIC_LIGHT_X, y: 12 })
  })
})

describe('isZoomShortcut', () => {
  it('matches Cmd+/−/0 and ignores anything else', () => {
    expect(isZoomShortcut({ type: 'keyDown', key: '-', meta: true, control: false })).toBe(true)
    expect(isZoomShortcut({ type: 'keyDown', key: '=', meta: true, control: false })).toBe(true)
    expect(isZoomShortcut({ type: 'keyDown', key: '0', meta: false, control: true })).toBe(true)
    expect(isZoomShortcut({ type: 'keyDown', key: '-', meta: false, control: false })).toBe(false)
    expect(isZoomShortcut({ type: 'keyUp', key: '-', meta: true, control: false })).toBe(false)
  })
})

describe('nextZoomLevel', () => {
  it('steps by Chromium\'s half-level and resets on 0', () => {
    expect(nextZoomLevel(0, '-')).toBe(-0.5)
    expect(nextZoomLevel(-0.5, '-')).toBe(-1)
    expect(nextZoomLevel(-0.5, '=')).toBe(0)
    expect(nextZoomLevel(-1, '0')).toBe(0)
  })

  it('stops at the chrome clamp rather than shrinking the page to nothing', () => {
    expect(nextZoomLevel(-3, '-')).toBe(-3)
    expect(nextZoomLevel(3, '=')).toBe(3)
  })
})

describe('bindWindowChrome zoom keys', () => {
  const press = (held: boolean, key: string) => {
    const webContents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1, getZoomLevel: () => 0, setZoomLevel: vi.fn() })
    const window = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false, isFullScreen: () => false, setWindowButtonPosition: vi.fn() })
    const handed: string[] = []
    bindWindowChrome(window as unknown as Parameters<typeof bindWindowChrome>[0], () => {}, () => {}, (taken) => {
      if (held) handed.push(taken)
      return held
    })
    const event = { preventDefault: vi.fn() }
    webContents.emit('before-input-event', event, { type: 'keyDown', key, meta: true, control: false })
    return { event, handed, setZoomLevel: webContents.setZoomLevel }
  }

  it('zooms the app while the page holds nothing', () => {
    expect(press(false, '=').setZoomLevel).toHaveBeenCalledWith(0.5)
  })

  it.each([['+', '='], ['=', '='], ['-', '-'], ['NumpadSubtract', '-'], ['NumpadAdd', '='], ['0', '0']])('hands %s to a page that holds the keys, as %s', (key, character) => {
    const { event, handed, setZoomLevel } = press(true, key)
    expect(handed).toEqual([character])
    expect(setZoomLevel).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })
})

describe('bindPageFullscreen', () => {
  // Electron on macOS: a change is an animation that reports the old state until
  // it lands, a change asked for mid-animation queues, one matching the current
  // state is ignored, and a landed exit ends any page fullscreen. Shell and guest
  // each report page changes, so every one arrives twice.
  const electronWindow = (fullscreen: boolean) => {
    const window = Object.assign(new EventEmitter(), {
      fullscreen,
      page: false,
      animating: null as boolean | null,
      queued: [] as boolean[],
      isFullScreen: () => window.fullscreen,
      setFullScreen: (next: boolean) => {
        if (window.animating !== null) {
          if ((window.queued.at(-1) ?? !next) !== next) window.queued.push(next)
          return
        }
        if (next !== window.fullscreen) window.animating = next
      },
      pageChange: (enter: boolean) => {
        window.page = enter
        const event = enter ? 'enter-html-full-screen' : 'leave-html-full-screen'
        window.emit(event)
        window.emit(event)
      },
      land: () => {
        while (window.animating !== null) {
          window.fullscreen = window.animating
          window.animating = null
          if (!window.fullscreen && window.page) window.pageChange(false)
          window.emit(window.fullscreen ? 'enter-full-screen' : 'leave-full-screen')
          while (window.animating === null && window.queued.length > 0) window.setFullScreen(window.queued.shift()!)
        }
      },
    })
    bindPageFullscreen(window)
    return window
  }

  it('fills the screen from a normal window and gives the window back on exit', () => {
    const window = electronWindow(false)
    window.pageChange(true)
    window.land()
    expect(window.fullscreen).toBe(true)
    window.pageChange(false)
    window.land()
    expect(window.fullscreen).toBe(false)
  })

  it('ends windowed when the video comes back during the exit animation', () => {
    const window = electronWindow(false)
    window.pageChange(true)
    window.land()
    window.pageChange(false)
    window.pageChange(true)
    window.land()
    // Electron ended the returning video when the exit landed; nothing may reopen Manor.
    expect(window).toMatchObject({ fullscreen: false, page: false, animating: null })
  })

  it('keeps the video fullscreen when it leaves and returns during the enter animation', () => {
    const window = electronWindow(false)
    window.pageChange(true)
    window.pageChange(false)
    window.pageChange(true)
    window.land()
    expect(window).toMatchObject({ fullscreen: true, page: true })
    window.pageChange(false)
    window.land()
    expect(window.fullscreen).toBe(false)
  })

  it('leaves an already fullscreen Manor fullscreen after the video exits', () => {
    const window = electronWindow(true)
    window.pageChange(true)
    window.land()
    window.pageChange(false)
    window.land()
    expect(window.fullscreen).toBe(true)
  })
})

describe('bindWindowShown', () => {
  // Electron: hide(), showInactive() and Cmd+H fire no event, and a restore can fire a stray `hide`.
  const electronWindow = () => Object.assign(new EventEmitter(), {
    visible: true,
    minimized: false,
    destroyed: false,
    isVisible() { return this.visible },
    isMinimized() { return this.minimized },
    isDestroyed() { return this.destroyed },
  })

  it('reports a change the moment an event hints at one', () => {
    vi.useFakeTimers()
    try {
      const window = electronWindow()
      const report = vi.fn()
      const read = bindWindowShown(window, report)
      window.minimized = true
      window.emit('minimize')
      expect(report.mock.calls).toEqual([[false]])
      window.minimized = false
      window.emit('restore')
      window.emit('hide')
      expect(report.mock.calls).toEqual([[false], [true]])
      expect(read()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('finds a silent hide and a silent show within a second', () => {
    vi.useFakeTimers()
    try {
      const window = electronWindow()
      const report = vi.fn()
      bindWindowShown(window, report, 1_000)
      window.visible = false
      vi.advanceTimersByTime(1_000)
      expect(report.mock.calls).toEqual([[false]])
      window.visible = true
      vi.advanceTimersByTime(1_000)
      expect(report.mock.calls).toEqual([[false], [true]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers the first read from the record it pushes from', () => {
    vi.useFakeTimers()
    try {
      const window = electronWindow()
      const report = vi.fn()
      const read = bindWindowShown(window, report, 1_000)
      window.visible = false
      expect(read()).toBe(false)
      window.visible = true
      vi.advanceTimersByTime(1_000)
      expect(report.mock.calls).toEqual([[false], [true]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops reading once the window is destroyed', () => {
    vi.useFakeTimers()
    try {
      const window = electronWindow()
      bindWindowShown(window, vi.fn(), 1_000)
      window.destroyed = true
      vi.advanceTimersByTime(1_000)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

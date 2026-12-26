import type { DesktopBrowserBridge, ServerMessage } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { BrowserCursorLifecycle } from '../src/browserCursorLifecycle'

const setup = () => {
  const endBotUse = vi.fn(async () => {})
  const onEnd = vi.fn()
  const lifecycle = new BrowserCursorLifecycle(() => ({ endBotUse }) as unknown as DesktopBrowserBridge, onEnd)
  return { lifecycle, endBotUse, onEnd }
}

describe('browser cursor turn ownership', () => {
  it.each(['done', 'aborted', 'error'] as const)('clears on %s, independently of the provider', (state) => {
    const { lifecycle, endBotUse, onEnd } = setup()
    const active = lifecycle.begin('chat', 'smith')
    lifecycle.receive({ type: 'turn_state', chatId: 'chat', turnId: 'turn', botId: 'smith', state: 'running' })
    expect(active()).toBe(true)
    expect(endBotUse).not.toHaveBeenCalled()
    lifecycle.receive({ type: 'turn_state', chatId: 'chat', turnId: 'turn', botId: 'smith', state })
    expect(active()).toBe(false)
    expect(endBotUse.mock.calls).toEqual([['chat']])
    expect(onEnd.mock.calls).toEqual([['chat']])
  })

  it('ends the shared home tabs when a browser session turn finishes', () => {
    const endBotUse = vi.fn(async () => {})
    const lifecycle = new BrowserCursorLifecycle(
      () => ({ endBotUse }) as unknown as DesktopBrowserBridge, undefined,
      (chatId) => chatId === 'pane' ? 'browser:home' : chatId,
    )
    const active = lifecycle.begin('browser:home', 'smith')
    lifecycle.receive({ type: 'turn_state', chatId: 'pane', turnId: 'turn', botId: 'smith', state: 'done' })
    expect(active()).toBe(false)
    expect(endBotUse.mock.calls).toEqual([['browser:home']])
  })

  it('keeps one owner across tools and ignores another bot finishing', () => {
    const { lifecycle, endBotUse } = setup()
    const first = lifecycle.begin('chat', 'smith')
    lifecycle.begin('chat', 'smith')
    expect(first()).toBe(true)
    const next = lifecycle.begin('chat', 'wren')
    lifecycle.receive({ type: 'turn_state', chatId: 'chat', turnId: 'old', botId: 'smith', state: 'done' })
    expect(first()).toBe(false)
    expect(next()).toBe(true)
    expect(endBotUse).not.toHaveBeenCalled()
  })

  it('clears every owning chat on disconnect and invalidates pending tools', () => {
    const { lifecycle, endBotUse } = setup()
    const first = lifecycle.begin('one', 'smith')
    const second = lifecycle.begin('two', 'smith')
    lifecycle.disconnect()
    lifecycle.disconnect()
    expect(first()).toBe(false)
    expect(second()).toBe(false)
    expect(endBotUse.mock.calls).toEqual([['one'], ['two']])
  })

  it('works without a native browser and with an older shell', () => {
    for (const browser of [undefined, {} as DesktopBrowserBridge]) {
      const lifecycle = new BrowserCursorLifecycle(() => browser)
      lifecycle.begin('chat', 'smith')
      expect(() => lifecycle.disconnect()).not.toThrow()
    }
  })
})

describe('browser session hold', () => {
  const sessions = () => {
    const bridge = {
      beginBotUse: vi.fn(async () => {}), endBotUse: vi.fn(async () => {}), interruptBotInput: vi.fn(async () => {}),
    }
    const lifecycle = new BrowserCursorLifecycle(() => bridge as unknown as DesktopBrowserBridge, undefined,
      (chatId) => chatId.startsWith('pane') ? 'browser:home' : chatId)
    return { lifecycle, bridge }
  }
  const turn = (chatId: string, turnId: string, botId: string, state: 'running' | 'done' | 'aborted') =>
    ({ type: 'turn_state', chatId, turnId, botId, state }) as ServerMessage

  it('holds the home tabs from turn start, never for an ordinary chat', () => {
    const { lifecycle, bridge } = sessions()
    lifecycle.receive(turn('pane', 't1', 'smith', 'running'))
    lifecycle.receive(turn('work', 't2', 'smith', 'running'))
    expect(bridge.beginBotUse.mock.calls).toEqual([['browser:home']])
    lifecycle.receive(turn('pane', 't1', 'smith', 'done'))
    expect(bridge.endBotUse.mock.calls).toEqual([['browser:home']])
  })

  it.each([['smith', 'smith'], ['smith', 'wren']])('releases only when the last overlapping turn settles (%s, %s)', (first, second) => {
    const { lifecycle, bridge } = sessions()
    lifecycle.receive(turn('pane-a', 't1', first, 'running'))
    lifecycle.receive(turn('pane-b', 't2', second, 'running'))
    lifecycle.receive(turn('pane-a', 't1', first, 'aborted'))
    expect(bridge.endBotUse).not.toHaveBeenCalled()
    lifecycle.receive(turn('pane-b', 't2', second, 'done'))
    expect(bridge.endBotUse.mock.calls).toEqual([['browser:home']])
  })

  it.each([['smith', 'smith'], ['smith', 'wren']])('cancels a tool with its own turn, not with a neighbour (%s, %s)', (first, second) => {
    const { lifecycle } = sessions()
    lifecycle.receive(turn('pane-a', 't1', first, 'running'))
    const toolA = lifecycle.begin('browser:home', first, 't1')
    lifecycle.receive(turn('pane-b', 't2', second, 'running'))
    const toolB = lifecycle.begin('browser:home', second, 't2')
    expect([toolA(), toolB()]).toEqual([true, true])
    lifecycle.receive(turn('pane-a', 't1', first, 'aborted'))
    expect([toolA(), toolB()]).toEqual([false, true])
    expect(lifecycle.begin('browser:home', first, 't1')()).toBe(false)
  })

  it('interrupts a stopped turn\'s running action while a neighbour keeps the tabs held', () => {
    const { lifecycle, bridge } = sessions()
    lifecycle.receive(turn('pane-a', 't1', 'smith', 'running'))
    lifecycle.receive(turn('pane-b', 't2', 'wren', 'running'))
    const answered = lifecycle.begin('browser:home', 'wren', 't2')
    lifecycle.finish(answered)
    lifecycle.begin('browser:home', 'smith', 't1')
    lifecycle.receive(turn('pane-b', 't2', 'wren', 'done'))
    expect(bridge.interruptBotInput).not.toHaveBeenCalled()
    lifecycle.receive(turn('pane-a', 't1', 'smith', 'aborted'))
    // The last turn ending releases the session, which stops input on its own.
    expect(bridge.interruptBotInput).not.toHaveBeenCalled()

    lifecycle.receive(turn('pane-a', 't3', 'smith', 'running'))
    lifecycle.receive(turn('pane-b', 't4', 'wren', 'running'))
    lifecycle.begin('browser:home', 'smith', 't3')
    lifecycle.receive(turn('pane-a', 't3', 'smith', 'aborted'))
    expect(bridge.interruptBotInput.mock.calls).toEqual([['browser:home']])
    expect(bridge.endBotUse).toHaveBeenCalledTimes(1)
  })

  it('keeps a tool from before a reconnect cancelled when its turn is held again', () => {
    const { lifecycle } = sessions()
    lifecycle.receive(turn('pane', 't1', 'smith', 'running'))
    const before = lifecycle.begin('browser:home', 'smith', 't1')
    lifecycle.disconnect()
    lifecycle.receive({ type: 'browser_session_turns', turnIds: ['t1'] })
    const after = lifecycle.begin('browser:home', 'smith', 't1')
    expect([before(), after()]).toEqual([false, true])
  })

  it('restores hidden sessions from the reconnect list and skips turns that already settled', () => {
    const { lifecycle, bridge } = sessions()
    lifecycle.receive(turn('pane', 't1', 'smith', 'running'))
    lifecycle.receive(turn('pane', 't1', 'smith', 'done'))
    lifecycle.receive(turn('pane', 't2', 'smith', 'running'))
    lifecycle.disconnect()
    expect(bridge.endBotUse).toHaveBeenCalledTimes(2)

    // 'hidden' is a Browser session this client has not loaded, so sessionOf cannot place it.
    lifecycle.receive({ type: 'browser_session_turns', turnIds: ['t3', 't1'] })
    expect(bridge.beginBotUse.mock.calls.at(-1)).toEqual(['browser:home'])
    const tool = lifecycle.begin('browser:home', 'wren', 't3')
    lifecycle.receive(turn('pane', 't1', 'smith', 'done'))
    expect(bridge.endBotUse).toHaveBeenCalledTimes(2)
    lifecycle.receive(turn('hidden', 't3', 'wren', 'done'))
    expect(bridge.endBotUse).toHaveBeenCalledTimes(3)
    expect(tool()).toBe(false)
  })

  it('restores the hold from a snapshot, but not for a turn that already settled', () => {
    const { lifecycle, bridge } = sessions()
    const snapshot = (turnId: string) => ({
      type: 'snapshot', chatId: 'pane', events: [], usage: {},
      activeTurn: { turnId, botId: 'smith', startedAt: 0 },
    }) as ServerMessage
    lifecycle.receive(snapshot('t1'))
    expect(bridge.beginBotUse.mock.calls).toEqual([['browser:home']])
    lifecycle.receive(turn('pane', 't1', 'smith', 'done'))
    expect(bridge.endBotUse).toHaveBeenCalledTimes(1)
    lifecycle.receive(snapshot('t1'))
    expect(bridge.beginBotUse).toHaveBeenCalledTimes(1)
  })
})

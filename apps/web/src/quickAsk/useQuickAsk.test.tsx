import { QUICK_ASK_TEXT_MAX, type DesktopQuickAskBridge, type QuickAskClientMessage, type QuickAskOpening, type QuickAskServerMessage, type QuickAskShot } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState, QuickAskConnection } from './connection'
import { useQuickAsk } from './useQuickAsk'

const PICTURE: QuickAskShot = { state: 'picture', picture: { dataUrl: 'data:image/png;base64,aGk=', over: { kind: 'window', app: 'Preview' } } }
const house = { bots: [{ id: 'marlow', name: 'Marlow', role: '', color: '#000', isDefault: true }], dictation: { model: 'm', language: 'auto', microphone: '' } }

let view: ReactTestRenderer
let ask: ReturnType<typeof useQuickAsk>
let sent: QuickAskClientMessage[]
let online: boolean
let connect: (up: boolean) => void
let say: (message: QuickAskServerMessage) => void
let bridge: DesktopQuickAskBridge & { shot: QuickAskShot }
const onDone = vi.fn()

function open(shot: QuickAskShot) {
  sent = []
  online = true
  let listener: (message: QuickAskServerMessage) => void = () => undefined
  let state: ConnectionState = { online: true, house, last: null }
  let changed: () => void = () => undefined
  const connection = {
    subscribe: (next: () => void) => { changed = next; return () => undefined }, getState: () => state,
    onMessage: (next: typeof listener) => { listener = next; return () => undefined },
    send: (message: QuickAskClientMessage) => { if (online) sent.push(message); return online },
  } as unknown as QuickAskConnection
  connect = (up) => act(() => {
    online = up
    state = { ...state, online: up }
    changed()
  })
  say = (message) => act(() => listener(message))
  bridge = {
    shot, takePicture: vi.fn(async () => bridge.shot), openScreenPermission: vi.fn(async () => undefined),
    closed: vi.fn(), setBot: vi.fn(), showChat: vi.fn(async () => undefined),
  } as unknown as typeof bridge
  const opening: QuickAskOpening = { shot, botId: null }
  const Probe = () => {
    ask = useQuickAsk({ opening, bridge, connection, onDone })
    return null
  }
  act(() => { view = create(<Probe />) })
}
const submit = (text: string) => {
  act(() => ask.setDraft(text))
  act(() => ask.submit())
}
const asked = () => sent.filter((message) => message.type === 'ask')

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
  onDone.mockClear()
})
afterEach(() => {
  act(() => view.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('a quick ask window', () => {
  it('sends the picture only with the question, and none by itself with a follow-up', () => {
    open(PICTURE)
    expect(sent).toEqual([])
    submit('What is this?')
    expect(asked()).toEqual([expect.objectContaining({ text: 'What is this?', followUp: false, picture: expect.anything() })])
    say({ type: 'answer', askId: asked()[0]!.askId, status: 'done', text: 'An agreement.' })
    submit('And that?')
    expect(asked()[1]).toMatchObject({ followUp: true, conversationId: asked()[0]!.conversationId })
    expect(asked()[1]).not.toHaveProperty('picture')
    expect(bridge.takePicture).not.toHaveBeenCalled()
  })

  it('gives the question and its picture back on Stop', () => {
    open(PICTURE)
    submit('What is this?')
    act(() => ask.stop())
    expect(sent.at(-1)).toEqual({ type: 'stop', askId: asked()[0]!.askId })
    expect(ask).toMatchObject({ draft: 'What is this?', turns: [], attached: { picture: { over: { app: 'Preview' } } } })
  })

  it('keeps the question and its picture through an error, and sends both again', () => {
    open(PICTURE)
    online = false
    submit('What is this?')
    expect(ask.failed).toMatchObject({ text: 'What is this?', error: 'Manor is offline.', attached: expect.anything() })
    online = true
    act(() => ask.retry())
    expect(asked()).toEqual([expect.objectContaining({ text: 'What is this?', picture: expect.anything() })])
  })

  it('keeps an unanswered follow-up and its picture when the connection comes back', async () => {
    open(PICTURE)
    submit('First')
    const { askId, conversationId } = asked()[0]!
    say({ type: 'answer', askId, status: 'done', text: 'Yes.' })
    await act(() => ask.addPicture())
    submit('Second')
    connect(false)
    connect(true)
    expect(sent.at(-1)).toEqual({ type: 'reopen', conversationId })
    say({ type: 'conversation', conversationId, botId: 'marlow', turns: [{ askId, text: 'First', answer: 'Yes.' }] })
    expect(ask.turns).toHaveLength(2)
    expect(ask.failed).toMatchObject({ text: 'Second', attached: expect.anything() })
    act(() => ask.retry())
    expect(asked()[2]).toMatchObject({ text: 'Second', followUp: true, conversationId, picture: expect.anything() })
  })

  it('keeps a question the server would refuse for its length in the field', () => {
    open(PICTURE)
    submit('a'.repeat(QUICK_ASK_TEXT_MAX + 1))
    expect(ask).toMatchObject({ tooLong: true, turns: [], attached: expect.anything() })
    expect(sent).toEqual([])
    submit('a'.repeat(QUICK_ASK_TEXT_MAX))
    expect(asked()).toHaveLength(1)
  })

  it('starts a new conversation when the old one is gone', () => {
    open(PICTURE)
    submit('First')
    say({ type: 'answer', askId: asked()[0]!.askId, status: 'done', text: 'Yes.' })
    submit('Second')
    say({ type: 'answer', askId: asked()[1]!.askId, status: 'failed', text: 'Gone.', gone: true })
    act(() => ask.retry())
    expect(asked()[2]).toMatchObject({ text: 'Second', followUp: false })
    expect(asked()[2]!.conversationId).not.toBe(asked()[0]!.conversationId)
  })

  it('asks without a picture while macOS refuses one, and picks it up once allowed', async () => {
    open({ state: 'no-permission' })
    expect(ask.notice).toEqual({ kind: 'no-permission' })
    act(() => ask.openPermission())
    // System Settings takes the focus now, which may not close the window.
    expect(ask.empty).toBe(false)
    bridge.shot = PICTURE
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
    expect(ask).toMatchObject({ notice: null, attached: expect.anything() })
    act(() => view.unmount())
    open({ state: 'protected', app: 'Passwords' })
    submit('Which one do I need?')
    expect(asked()[0]).not.toHaveProperty('picture')
  })

  it('tells the server it closed, which stops the turn and starts the ten minutes', () => {
    open(PICTURE)
    submit('What is this?')
    act(() => ask.close())
    act(() => { vi.runAllTimers() })
    expect(sent.at(-1)).toEqual({ type: 'close' })
    expect(bridge.closed).toHaveBeenCalledTimes(1)
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})

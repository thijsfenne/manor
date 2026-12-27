// @vitest-environment jsdom
import type { UserInputQuestion } from '@manor/contracts'
import type { OpenAsk } from '@manor/client-runtime/state'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ArtifactsScreen from '@/app/(tabs)/(bots,sessions,knowledge,search)/artifacts'
import { AskCard } from '@/components/AskCard'
import { SecretCard } from '@/components/SecretCard'
import { useAnswersLost } from '@/lib/sendWait'

const mac = vi.hoisted(() => ({ socket: 1, asked: [] as string[] }))

vi.mock('@/providers/WorkspaceProvider', () => {
  const artifacts = { status: 'ready', askingQuery: null, query: '', objects: [], error: null, hasMore: false, loadingMore: false }
  const listArtifacts = (query: string) => {
    mac.asked.push(query)
    return 'request'
  }
  return {
    useWorkspace: () => ({ status: 'live', workspace: { artifacts: { ...artifacts, query: mac.asked.at(-1) ?? '' } }, listArtifacts }),
    useWorkspaceStatus: () => 'live',
    useWorkspaceSocket: () => mac.socket,
  }
})
vi.mock('react-native', () => import('@/test/nativeViews'))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('@/components/TextInput', () => ({
  TextInput: ({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) =>
    <input value={value} onChange={(event) => onChangeText(event.target.value)} />,
}))
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('@/test/nativeViews')
  const step = { duration: () => step, easing: () => step, reduceMotion: () => step }
  return {
    default: { View },
    Easing: { out: () => undefined, exp: undefined },
    FadeInLeft: step,
    FadeInRight: step,
    ReduceMotion: {},
    useAnimatedStyle: () => ({}),
    useSharedValue: () => ({ get: () => -1, set: () => undefined }),
    withTiming: (value: number) => value,
  }
})
vi.mock('react-native-keyboard-controller', () => ({ KeyboardController: { dismiss: () => Promise.resolve() } }))
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }))
vi.mock('expo-image', () => ({ Image: () => null }))
vi.mock('expo-web-browser', () => ({}))
vi.mock('@/lib/bench', () => ({ useBenchScreen: () => undefined }))
vi.mock('@/lib/connection', () => ({ serverMediaUri: () => undefined }))
vi.mock('@/components/ConnectGate', () => ({ ConnectGate: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/SectionScaffold', () => ({ SectionScaffold: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/EdgeScrim', () => ({ ScrimFlatList: ({ ListHeaderComponent }: { ListHeaderComponent: React.ReactNode }) => ListHeaderComponent }))
vi.mock('@/components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/GlassSurface', async () => ({ GlassSurface: (await import('@/test/nativeViews')).View }))
vi.mock('@/components/FadingScrollView', async () => ({ FadingScrollView: (await import('@/test/nativeViews')).View }))
vi.mock('@/components/CardButton', () => ({
  CardButton: ({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress: () => void }) => <button disabled={disabled} onClick={onPress}>{label}</button>,
}))

let root: Root
let host: HTMLElement
const draw = (node: React.ReactNode) => flushSync(() => root.render(node))
const type = (text: string) => {
  const input = host.querySelector('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })))
}
const press = (label: string) => flushSync(() => [...host.querySelectorAll('button')].find((button) => button.textContent === label)!.click())

beforeEach(() => {
  vi.useFakeTimers()
  mac.socket = 1
  mac.asked = []
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  flushSync(() => root.unmount())
  vi.useRealTimers()
})

describe('a socket that is replaced while the status stays live', () => {
  const question: UserInputQuestion = { id: 'name', question: 'What name?', options: [{ label: 'One' }, { label: 'Two' }] }
  const ask = (requestId: string): OpenAsk => ({ requestId, questions: [question] }) as unknown as OpenAsk

  it('unlocks a question whose answer was lost, once it is read again', () => {
    const answers: unknown[] = []
    const onAnswer = (given: unknown) => answers.push(given) > 0
    const first = ask('lost')
    draw(<AskCard ask={first} onAnswer={onAnswer} />)
    type('Three')
    press('Send')
    press('Sending…')
    expect(answers).toHaveLength(1)
    mac.socket = 2
    draw(<AskCard ask={first} onAnswer={onAnswer} />)
    draw(<AskCard ask={ask('lost')} onAnswer={onAnswer} />)
    press('Send')
    expect(answers).toEqual([{ name: 'Three' }, { name: 'Three' }])
  })

  it('keeps a typed answer when the card goes away and comes back', () => {
    draw(<AskCard ask={ask('kept')} onAnswer={() => true} />)
    type('Half an answer')
    draw(null)
    draw(<AskCard ask={ask('kept')} onAnswer={() => true} />)
    expect(host.querySelector('input')!.value).toBe('Half an answer')
  })

  it('unlocks a secret request too, without keeping the value', async () => {
    const secret = { ...question, secret: { target: 'command', command: 'x', env: 'X' } } as unknown as UserInputQuestion
    const given: unknown[] = []
    const card = (reading: object) => <SecretCard ask={reading} question={secret} who="A bot" onAnswer={(value) => given.push(value) > 0} />
    const first = {}
    draw(card(first))
    press('Decline')
    await vi.advanceTimersByTimeAsync(0)
    press('Decline')
    await vi.advanceTimersByTimeAsync(0)
    expect(given).toHaveLength(1)
    mac.socket = 2
    draw(card(first))
    draw(card({}))
    press('Decline')
    await vi.advanceTimersByTimeAsync(0)
    expect(given).toHaveLength(2)
    expect(host.querySelector('input')!.value).toBe('')
  })

  it('asks for the artifacts again, and for a search only once', async () => {
    const later = async () => {
      await vi.advanceTimersByTimeAsync(400)
      draw(<ArtifactsScreen />)
      await vi.advanceTimersByTimeAsync(400)
      draw(<ArtifactsScreen />)
    }
    draw(<ArtifactsScreen />)
    await later()
    expect(mac.asked).toEqual([''])
    type('house ')
    await later()
    await later()
    expect(mac.asked).toEqual(['', 'house'])
    mac.socket = 2
    draw(<ArtifactsScreen />)
    await later()
    expect(mac.asked).toEqual(['', 'house', 'house'])
  })

  it('releases a form that waits for a confirmation, once', () => {
    function Form({ live, socket }: { live: boolean; socket: number }) {
      const lost = useAnswersLost(live, socket)
      const [pending, setPending] = useState(false)
      if (pending && lost) setPending(false)
      return <button onClick={() => setPending(true)}>{pending ? 'waiting' : 'send'}</button>
    }
    draw(<Form live socket={1} />)
    press('send')
    expect(host.textContent).toBe('waiting')
    draw(<Form live socket={2} />)
    expect(host.textContent).toBe('send')
    press('send')
    draw(<Form live socket={2} />)
    expect(host.textContent).toBe('waiting')
    draw(<Form live={false} socket={2} />)
    expect(host.textContent).toBe('send')
  })
})

import type { BotConfig } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionBotsDialog } from '../src/components/SessionBotsDialog'

vi.mock('../src/components/Modal', () => ({
  Modal: ({ children }: { children: unknown }) => children,
  ModalFooter: ({ children }: { children: unknown }) => children,
}))
vi.mock('../src/components/Avatar', () => ({ Avatar: () => null }))

let tree: ReactTestRenderer | undefined
afterEach(() => {
  act(() => tree?.unmount())
  tree = undefined
})

const bot = (placement: 'chat' | 'session') =>
  ({ id: 'a1', name: 'Scout', color: '#000', description: '', placement }) as unknown as BotConfig

function render(bots: BotConfig[], onNewSessionBot: () => void) {
  const onClose = vi.fn()
  act(() => {
    tree = create(<SessionBotsDialog bots={bots} onEdit={() => {}} onClose={onClose} onNewSessionBot={onNewSessionBot} />)
  })
  return { onClose }
}
const addButton = () => tree?.root.findAll((node) => node.type === 'button' && node.children.includes('Add a session bot')) ?? []

describe('the Session bots dialog empty state', () => {
  it('offers Add a session bot, which closes the dialog and opens the form', () => {
    const door = vi.fn()
    const { onClose } = render([bot('chat')], door)
    expect(addButton()).toHaveLength(1)
    act(() => addButton()[0]?.props.onClick())
    expect(onClose).toHaveBeenCalledOnce()
    expect(door).toHaveBeenCalledOnce()
  })

  it('has no button while Session bots are listed', () => {
    render([bot('session')], vi.fn())
    expect(addButton()).toHaveLength(0)
  })
})

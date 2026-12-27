import type { ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { McpServerDialog } from '../src/components/bots/McpServerDialog'
import { GroupDialog, GroupDialogContent } from '../src/components/chats/GroupDialog'
import { CommitDialog } from '../src/components/session/CommitDialog'

vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
let leave: () => void
vi.mock('../src/components/Modal', () => ({
  Modal: ({ children, onClose }: { children: ReactNode; onClose: () => void }) => { leave = onClose; return <div>{children}</div> },
  ModalFooter: ({ children }: { children: ReactNode }) => <footer>{children}</footer>,
}))
vi.mock('../src/components/Confirm', () => ({
  ConfirmModal: ({ title, onConfirm }: { title: string; onConfirm: () => void }) => <button type="button" onClick={onConfirm}>{title}</button>,
}))

const QUESTION = 'Discard unsaved changes?'
let tree: ReactTestRenderer
const text = () => JSON.stringify(tree.toJSON())
const button = (label: string) => tree.root.findAllByType('button').find((node) => node.children.includes(label))!
afterEach(() => act(() => tree.unmount()))

const mcp = (onClose: () => void, onSave = vi.fn((_draft: { args: string[] }) => true)) => {
  act(() => {
    tree = create(<McpServerDialog
      initial={{ name: 'files', command: 'npx', args: ['--root', '/Users/sam/My notes'], envKeys: [], url: '', description: 'Files' } as never}
      saved={undefined as never} notice={null} pending={null} onSave={onSave as never} onVerify={() => true} onDelete={() => true} onDismissNotice={() => {}} onClose={onClose} hostStatus={null as never}
    />)
  })
  return onSave
}

it('asks before a half-filled server form is dropped, and closes an untouched one at once', () => {
  const onClose = vi.fn()
  mcp(onClose)
  act(() => leave())
  expect(onClose).toHaveBeenCalledTimes(1)
  act(() => tree.root.findAllByType('input').find((node) => node.props.value === 'npx')!.props.onChange({ target: { value: 'node' } }))
  act(() => leave())
  expect(onClose).toHaveBeenCalledTimes(1)
  act(() => button(QUESTION).props.onClick())
  expect(onClose).toHaveBeenCalledTimes(2)
})

it('saves an argument with a space in it as the one argument it was', () => {
  const onSave = mcp(() => {})
  act(() => tree.root.findAll((node) => node.type === 'button' && /^(Save|Add)/.test(String(node.props.children)))[0]!.props.onClick())
  expect(onSave.mock.calls[0]![0].args).toEqual(['--root', '/Users/sam/My notes'])
})

it('asks before a typed commit message is dropped', () => {
  const onClose = vi.fn()
  act(() => {
    tree = create(<CommitDialog repo={{ label: 'app', branch: 'main', uncommitted: [] } as never} pending={false} error={null} connected onClose={onClose} onCommit={() => {}} />)
  })
  act(() => tree.root.findByType('textarea').props.onChange({ target: { value: 'Fix the door' } }))
  act(() => leave())
  expect(onClose).not.toHaveBeenCalled()
  expect(text()).toContain(QUESTION)
})

it('says a group change was not sent while offline', () => {
  act(() => {
    tree = create(<GroupDialogContent mode="edit" bots={[]} members={['a', 'b', 'c']} onSubmit={() => false} onClose={() => {}} />)
  })
  act(() => tree.root.findAllByProps({ role: 'checkbox' })[0]!.props.onClick())
  act(() => button('Save members').props.onClick())
  expect(text()).toContain('Nothing was sent')
})

it('says a group delete was not sent while offline', () => {
  act(() => {
    tree = create(<GroupDialog mode="edit" bots={[]} members={['a', 'b']} title="Trip" onSubmit={() => true} onDelete={() => false} onClose={() => {}} />)
  })
  act(() => button('Delete group').props.onClick())
  act(() => button('Delete “Trip”?').props.onClick())
  expect(text()).toContain('Nothing was sent')
})

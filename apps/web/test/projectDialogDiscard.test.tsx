import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectDraft } from '../src/components/projects/ProjectDialog'
import { ProjectDialogHost } from '../src/components/projects/ProjectDialogHost'

interface FormProps { draft: ProjectDraft; onDraft: (draft: ProjectDraft) => void; onClose: () => void; onCancel: () => void }
let form: FormProps
vi.mock('../src/components/projects/ProjectDialog', async (original) => ({
  ...(await original<object>()),
  ProjectDialog: (props: FormProps) => { form = props; return 'form' },
}))
let question: { onKeep: () => void; onDiscard: () => void } | undefined
vi.mock('../src/components/DiscardModal', () => ({
  DiscardModal: (props: { onKeep: () => void; onDiscard: () => void }) => { question = props; return 'question' },
}))

let tree: ReactTestRenderer | undefined
afterEach(() => { act(() => tree?.unmount()); tree = undefined; question = undefined })

function open() {
  const onClose = vi.fn()
  const nothing = () => {}
  act(() => {
    tree = create(
      <ProjectDialogHost
        dialog={{ mode: 'create' }} projects={[]} notice={null} requestEvents={{ subscribe: () => nothing } as never}
        dirs={{ listing: null, asking: false }} onNewProject={() => true} onUpdateProject={() => true} repoIcons={{}}
        onFindRepoIcon={() => true} onListDirs={nothing} onCloseDirs={nothing} onDismissNotice={nothing}
        onClose={onClose} onDeleteProject={() => true}
      />,
    )
  })
  return onClose
}
const asks = () => JSON.stringify(tree!.toJSON()).includes('question')

it('closes an untouched form at once, also after an edit was undone', () => {
  const onClose = open()
  const untouched = form.draft
  act(() => form.onDraft({ ...untouched, name: 'Garden' }))
  act(() => form.onDraft({ ...form.draft, name: untouched.name }))
  act(() => form.onClose())
  expect(asks()).toBe(false)
  expect(onClose).toHaveBeenCalledOnce()
})

it('asks before Escape or the backdrop drops an edited form', () => {
  const onClose = open()
  act(() => form.onDraft({ ...form.draft, name: 'Garden' }))
  act(() => form.onClose())
  expect(asks()).toBe(true)
  expect(onClose).not.toHaveBeenCalled()

  act(() => question!.onKeep())
  expect(asks()).toBe(false)
  expect(form.draft.name).toBe('Garden')

  act(() => form.onClose())
  act(() => question!.onDiscard())
  expect(onClose).toHaveBeenCalledOnce()
})

it('lets Cancel drop the edits without a question', () => {
  const onClose = open()
  act(() => form.onDraft({ ...form.draft, name: 'Garden' }))
  act(() => form.onCancel())
  expect(asks()).toBe(false)
  expect(onClose).toHaveBeenCalledOnce()
})

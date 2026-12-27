import type { RepoFileResult } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileDrafts, REPO_FILE_AUTOSAVE_MS, RepoFilesPanel } from '../src/components/RepoFilesPanel'
import { KnowledgePanel, NOTE_AUTOSAVE_MS } from '../src/components/knowledge/KnowledgePanel'
import { editorMemory } from '../src/components/knowledge/knowledgeDrafts'
import { NoteDocument } from '../src/components/knowledge/NoteDocument'
import type { RepoFileWrite, VaultState } from '../src/state'

vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../src/components/ContentTabStrip', () => ({ ContentTabStrip: () => null }))
vi.mock('../src/components/ui/TextEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/ui/TextEditor')>()),
  TextEditor: ({ path, text, onChange }: { path: string; text: string; onChange?: (text: string) => void }) => (
    <textarea aria-label={path} value={text} onChange={(event) => onChange?.(event.target.value)} />
  ),
}))
vi.mock('../src/components/knowledge/NoteRail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/knowledge/NoteRail')>()),
  NoteRail: () => null,
}))
vi.mock('../src/components/knowledge/NoteDocument', () => ({ NoteDocument: () => null }))

let root: ReactTestRenderer
beforeEach(() => {
  fileDrafts.clear()
  editorMemory.clear()
  vi.useFakeTimers()
  const events = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
  vi.stubGlobal('document', { activeElement: null, ...events })
  vi.stubGlobal('window', {
    ...events,
    document: { visibilityState: 'hidden', ...events },
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    matchMedia: vi.fn(() => ({ matches: true, ...events })),
  })
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('text typed in Files', () => {
  const onSave = vi.fn((_path: string, _content: string, _base: string) => true)
  const onClearWrite = vi.fn()
  beforeEach(() => { onSave.mockClear(); onClearWrite.mockClear() })
  const ready = (content: string, revision: string): RepoFileResult => ({ status: 'ready', content, revision })
  const panel = (path: string | null, result: RepoFileResult | null, over: { canEdit?: boolean; write?: RepoFileWrite } = {}) => (
    <RepoFilesPanel
      memoryKey="chat"
      files={['a.ts', 'b.ts']}
      selectedPath={path}
      {...(path === null ? {} : { preview: { path, result } })}
      canEdit={over.canEdit ?? true}
      {...(over.write === undefined ? {} : { write: over.write })}
      width={600}
      expanded={false}
      resizing={false}
      resizeProps={{}}
      onToggleExpanded={() => {}}
      onSelect={() => {}}
      onClearSelection={() => {}}
      onSave={onSave}
      onClearWrite={onClearWrite}
      onClose={() => {}}
    />
  )
  const text = (path: string) => root.root.findByProps({ 'aria-label': path }).props.value as string
  const type = (path: string, value: string) => act(() => root.root.findByProps({ 'aria-label': path }).props.onChange({ target: { value } }))

  it('is sent and kept when a link in the chat opens another file', () => {
    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    type('a.ts', 'one two')

    act(() => root.update(panel('b.ts', null)))
    expect(onSave).toHaveBeenCalledWith('a.ts', 'one two', 'r1')
    // The other file is not on screen with this one's text while it is read.
    expect(root.root.findAllByType('textarea')).toHaveLength(0)
    act(() => root.update(panel('b.ts', ready('bee', 'b1'))))
    expect(text('b.ts')).toBe('bee')

    act(() => root.update(panel('a.ts', ready('one', 'r1'))))
    expect(text('a.ts')).toBe('one two')
  })

  it('is let go of once its save lands behind another file', () => {
    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    type('a.ts', 'one two')
    act(() => root.update(panel('b.ts', ready('bee', 'b1'))))
    act(() => root.update(panel('b.ts', ready('bee', 'b1'), { write: { path: 'a.ts', result: null } })))
    act(() => root.update(panel('b.ts', ready('bee', 'b1'), { write: { path: 'a.ts', result: { status: 'saved', revision: 'r2' } } })))
    act(() => root.update(panel('b.ts', ready('bee', 'b1'), { write: { path: 'b.ts', result: { status: 'saved', revision: 'b2' } } })))
    // Changed since by somebody else.
    act(() => root.update(panel('a.ts', ready('theirs', 'r3'))))
    expect(text('a.ts')).toBe('theirs')
  })

  it('is held while the answer that came may be for an older save', () => {
    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    type('a.ts', 'one X')
    act(() => { vi.advanceTimersByTime(REPO_FILE_AUTOSAVE_MS) })
    act(() => root.update(panel('a.ts', ready('one', 'r1'), { write: { path: 'a.ts', result: null } })))
    type('a.ts', 'one X and Y')
    act(() => root.update(panel('b.ts', ready('bee', 'b1'), { write: { path: 'a.ts', result: null } })))
    expect(onSave.mock.calls.map(([, content]) => content)).toEqual(['one X', 'one X and Y'])
    act(() => root.update(panel('b.ts', ready('bee', 'b1'), { write: { path: 'a.ts', result: { status: 'saved', revision: 'r2' } } })))
    act(() => root.update(panel('a.ts', ready('one X', 'r2'))))
    expect(text('a.ts')).toBe('one X and Y')
  })

  it('survives a dropped connection that takes the panel away, and goes out again', () => {
    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    type('a.ts', 'one two')
    onSave.mockReturnValueOnce(false)
    act(() => root.unmount())

    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    expect(text('a.ts')).toBe('one two')
    onSave.mockClear()
    act(() => { vi.advanceTimersByTime(REPO_FILE_AUTOSAVE_MS) })
    expect(onSave).toHaveBeenCalledWith('a.ts', 'one two', 'r1')
  })

  it('takes a save that landed without an answer as its own, not as a conflict', () => {
    act(() => { root = create(panel('a.ts', ready('one', 'r1'))) })
    type('a.ts', 'one two')
    act(() => { vi.advanceTimersByTime(REPO_FILE_AUTOSAVE_MS) })
    // The connection dropped, the slot was let go of, and more was typed.
    type('a.ts', 'one two three')
    act(() => { vi.advanceTimersByTime(REPO_FILE_AUTOSAVE_MS) })
    const stale = { path: 'a.ts', result: { status: 'stale' as const, content: 'one two', revision: 'r2' } }
    act(() => root.update(panel('a.ts', ready('one', 'r1'), { write: stale })))
    expect(onClearWrite).toHaveBeenCalled()
    act(() => root.update(panel('a.ts', ready('one', 'r1'))))
    act(() => { vi.advanceTimersByTime(REPO_FILE_AUTOSAVE_MS) })
    expect(onSave).toHaveBeenLastCalledWith('a.ts', 'one two three', 'r2')
  })
})

describe('text typed in Knowledge', () => {
  const onSave = vi.fn(() => true)
  const onOpen = vi.fn(() => true)
  beforeEach(() => { onSave.mockClear(); onOpen.mockClear() })
  const base = {
    status: 'ready', name: 'Notes', root: null, files: ['a.md', 'b.md'], truncated: false, write: null,
    note: { path: 'a.md', result: { status: 'ready', content: 'one', revision: 'r1' } },
  } as VaultState
  const stale = { path: 'a.md', result: { status: 'stale' as const, content: 'theirs', revision: 'r2' } }
  const panel = (vault: VaultState, request: { path: string; id: number } | null = null) => (
    <KnowledgePanel
      vault={vault} status="live" openRequest={request} memoryKey="chat"
      onList={() => {}} onCreateFolder={() => true} onDelete={() => true} onRename={() => true} onMove={() => true}
      onOpen={onOpen} onSave={onSave} onClearWrite={() => {}} onEditNote={() => true} onForgetNoteEdit={() => {}}
      noteAiModel="claude-sonnet-5-5" onClose={() => {}}
    />
  )
  const doc = () => root.root.findByType(NoteDocument).props

  it('is saved on the way out of the view, before the autosave is due', () => {
    act(() => { root = create(panel(base)) })
    act(() => doc().onChange('one two'))
    act(() => root.unmount())
    expect(onSave).toHaveBeenCalledWith('a.md', 'one two', 'r1')

    // Back again, the answer that came meanwhile settles the draft.
    act(() => { root = create(panel({ ...base, write: { path: 'a.md', result: { status: 'saved', revision: 'r2' } } })) })
    expect(doc().editor).toMatchObject({ text: 'one two', disk: 'one two', base: 'r2' })
  })

  it('opens the note that waited once a conflict is settled with theirs', () => {
    act(() => { root = create(panel(base)) })
    act(() => doc().onChange('mine'))
    act(() => root.update(panel(base, { path: 'b.md', id: 1 })))
    act(() => root.update(panel({ ...base, write: stale })))
    act(() => doc().onTakeTheirs())
    act(() => root.update(panel(base)))
    expect(onOpen).toHaveBeenLastCalledWith('b.md')
  })

  it('saves again after typing past a conflict with a way out waiting', () => {
    act(() => { root = create(panel(base)) })
    act(() => doc().onChange('mine'))
    act(() => root.update(panel(base, { path: 'b.md', id: 1 })))
    act(() => root.update(panel({ ...base, write: stale })))
    onSave.mockClear()
    act(() => doc().onChange('mine again'))
    act(() => root.update(panel(base)))
    act(() => { vi.advanceTimersByTime(NOTE_AUTOSAVE_MS) })
    expect(onSave).toHaveBeenCalledWith('a.md', 'mine again', 'r1')
  })
})

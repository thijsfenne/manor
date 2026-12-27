import type { ClientMessage, RepoFileResult, ServerMessage } from '@manor/contracts'
import { createWorkspaceCommands } from '@manor/client-runtime/commands'
import { useSyncExternalStore } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askVaultWrite, clearVaultWrite, createWorkspaceStore, emptyWorkspace, reduce } from '../src/state'
import { KnowledgePanel, NOTE_AUTOSAVE_MS, NOTE_REFRESH_MS } from '../src/components/knowledge/KnowledgePanel'
import { editorMemory } from '../src/components/knowledge/knowledgeDrafts'
import { NoteDocument } from '../src/components/knowledge/NoteDocument'

vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
vi.mock('../src/components/knowledge/NoteRail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/knowledge/NoteRail')>()),
  NoteRail: () => null,
}))
vi.mock('../src/components/knowledge/NoteDocument', () => ({ NoteDocument: () => null }))

beforeEach(() => {
  editorMemory.clear()
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    document: { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The panel over the real store, commands and reducer, with a one-note disk behind them. */
function open({ quiet, text = 'one' }: { quiet: boolean; text?: string }) {
  const disk = new Map<string, string>([['a.md', text]])
  const revision = (text: string) => `rev:${text}`
  const read = (path: string): RepoFileResult => {
    const content = disk.get(path)
    return content === undefined ? { status: 'unavailable', message: 'gone' } : { status: 'ready', content, revision: revision(content) }
  }
  const store = createWorkspaceStore({
    ...emptyWorkspace,
    vault: { ...emptyWorkspace.vault, status: 'ready', name: 'Notes', root: '/v', files: ['a.md'], note: { path: 'a.md', result: read('a.md') } },
  })
  const inbox: ServerMessage[] = []
  const reads: string[] = []
  const send = (message: ClientMessage) => {
    if (message.type === 'read_vault_file') {
      reads.push(message.path)
      inbox.push({ type: 'vault_file', path: message.path, result: read(message.path) })
    } else if (message.type === 'write_vault_file') {
      const now = disk.get(message.path)!
      if (message.baseRevision === revision(now)) {
        disk.set(message.path, message.content)
        inbox.push({ type: 'vault_write', path: message.path, result: { status: 'saved', revision: revision(message.content) } })
      } else inbox.push({ type: 'vault_write', path: message.path, result: { status: 'stale', revision: revision(now), content: now } })
    } else if (message.type === 'rename_vault_file') {
      disk.set(message.newPath, disk.get(message.path)!)
      disk.delete(message.path)
      inbox.push({ type: 'vault_renamed', requestId: message.requestId, path: message.path, newPath: message.newPath, result: { status: 'renamed', revision: message.baseRevision } })
    }
    return true
  }
  const commands = createWorkspaceCommands(send, store.update)
  const onList = () => undefined
  // Without `quiet` every re-read goes out as an opening read: the old behaviour, to compare with.
  const onOpen = (path: string, refresh?: boolean) => commands.readVaultFile(path, quiet && refresh === true)
  const onSave = (path: string, content: string, baseRevision: string | null) => {
    send({ type: 'write_vault_file', path, content, baseRevision })
    store.update((state) => askVaultWrite(state, path))
    return true
  }
  const onRename = (requestId: string, path: string, newPath: string, baseRevision: string) => {
    send({ type: 'rename_vault_file', requestId, path, newPath, baseRevision })
    store.update((state) => ({ ...state, vault: { ...state.vault, rename: { requestId, path, newPath, result: null } } }))
    return true
  }
  const onClearWrite = () => store.update(clearVaultWrite)
  const yes = () => true
  const nothing = () => undefined
  function Screen() {
    const { vault } = useSyncExternalStore(store.subscribe, store.quiet, store.quiet)
    return (
      <KnowledgePanel vault={vault} status="live" onList={onList} onCreateFolder={yes} onDelete={yes} onRename={onRename} onMove={yes}
        onOpen={onOpen} onSave={onSave} onClearWrite={onClearWrite} onEditNote={yes} onForgetNoteEdit={nothing}
        noteAiModel="claude-sonnet-5-5" onClose={nothing} />
    )
  }
  let notified = 0
  store.subscribe(() => { notified += 1 })
  let root!: ReactTestRenderer
  act(() => { root = create(<Screen />) })
  const doc = () => root.root.findByType(NoteDocument).props
  const answer = () => {
    for (let round = 0; inbox.length > 0 && round < 10; round += 1) {
      act(() => {
        for (const message of inbox.splice(0)) {
          if (message.type === 'vault_file') commands.vaultFileRead(message.path)
          store.update((state) => reduce(state, message))
        }
      })
    }
  }
  const wait = (ms: number) => { act(() => { vi.advanceTimersByTime(ms) }) }
  const tick = () => { wait(NOTE_REFRESH_MS); answer() }
  const seen = () => {
    const { editor, conflict, rejected, path } = doc()
    return { path, text: editor?.text, disk: editor?.disk, base: editor?.base, document: editor?.document !== undefined, conflict, rejected }
  }
  answer()
  return { disk, reads, store, doc, wait, answer, tick, seen, count: () => notified, reset: () => { notified = 0 }, close: () => act(() => root.unmount()) }
}

describe('an open note re-read from disk every second', () => {
  it('moves no state while the note is unchanged, and still reads it', () => {
    const note = open({ quiet: true })
    note.reset()
    const before = note.store.get()
    const reads = note.reads.length
    for (let second = 0; second < 60; second += 1) note.tick()
    expect(note.reads.length - reads).toBe(60)
    expect(note.count()).toBe(0)
    expect(note.store.get()).toBe(before)
    note.close()
  })

  it('does not stack a re-read on one still out, and goes on once it answers', () => {
    const note = open({ quiet: true })
    const reads = note.reads.length
    for (let second = 0; second < 5; second += 1) note.wait(NOTE_REFRESH_MS)
    expect(note.reads.length - reads).toBe(1)
    note.answer()
    note.wait(NOTE_REFRESH_MS)
    expect(note.reads.length - reads).toBe(2)
    note.close()
  })

  it('opens on what was written elsewhere while the panel was away, and saves an edit without a conflict', () => {
    open({ quiet: true }).close()
    const note = open({ quiet: true, text: 'written elsewhere' })
    expect(note.seen()).toMatchObject({ text: 'written elsewhere', base: 'rev:written elsewhere' })
    act(() => note.doc().onChange('written elsewhere, and here'))
    note.wait(NOTE_AUTOSAVE_MS)
    note.answer()
    expect(note.disk.get('a.md')).toBe('written elsewhere, and here')
    expect(note.seen().conflict).toBeNull()
    note.close()
  })

  const flows: Record<string, (note: ReturnType<typeof open>) => unknown[]> = {
    'an external edit': (note) => {
      note.disk.set('a.md', 'from elsewhere')
      note.tick()
      const after = note.seen()
      note.disk.set('a.md', 'one')
      note.tick()
      return [after, note.seen()]
    },
    'a save': (note) => {
      act(() => note.doc().onChange('one two'))
      const typed = note.seen()
      note.wait(NOTE_AUTOSAVE_MS)
      note.answer()
      const saved = note.seen()
      note.tick()
      note.tick()
      act(() => note.doc().onChange('one two three'))
      note.wait(NOTE_AUTOSAVE_MS)
      note.answer()
      return [typed, saved, note.seen(), note.disk.get('a.md')]
    },
    'typing while a re-read is out': (note) => {
      note.wait(NOTE_REFRESH_MS)
      act(() => note.doc().onChange('one!'))
      note.answer()
      const typed = note.seen()
      note.wait(NOTE_AUTOSAVE_MS)
      note.answer()
      note.tick()
      return [typed, note.seen(), note.disk.get('a.md')]
    },
    'a conflict, taking theirs': (note) => {
      act(() => note.doc().onChange('mine'))
      note.disk.set('a.md', 'theirs')
      note.wait(NOTE_AUTOSAVE_MS)
      note.answer()
      const refused = note.seen()
      note.tick()
      const held = note.seen()
      act(() => note.doc().onTakeTheirs())
      note.tick()
      return [refused, held, note.seen(), note.disk.get('a.md')]
    },
    'a conflict, keeping mine': (note) => {
      act(() => note.doc().onChange('mine'))
      note.disk.set('a.md', 'theirs')
      note.wait(NOTE_AUTOSAVE_MS)
      note.answer()
      act(() => note.doc().onOverwrite())
      note.answer()
      note.tick()
      return [note.seen(), note.disk.get('a.md')]
    },
    'a rename with a re-read out, then an external edit': (note) => {
      note.wait(NOTE_REFRESH_MS)
      act(() => note.doc().title.onSubmit('b'))
      note.answer()
      const renamed = note.seen()
      note.disk.set('b.md', 'later')
      note.tick()
      note.tick()
      return [renamed, note.seen()]
    },
    'a note gone from disk': (note) => {
      note.disk.delete('a.md')
      note.tick()
      const gone = note.seen()
      note.disk.set('a.md', 'back')
      note.tick()
      return [gone, note.seen()]
    },
  }
  const expected: Record<string, unknown> = {
    'an external edit': { text: 'one', base: 'rev:one' },
    'a save': 'one two three',
    'typing while a re-read is out': 'one!',
    'a conflict, taking theirs': 'theirs',
    'a conflict, keeping mine': 'mine',
    'a rename with a re-read out, then an external edit': { path: 'b.md', text: 'later', base: 'rev:later' },
    'a note gone from disk': { text: 'back', base: 'rev:back' },
  }
  for (const [name, flow] of Object.entries(flows)) {
    it(`ends ${name} exactly as when every re-read reopened the note`, () => {
      const run = (quiet: boolean) => {
        editorMemory.clear()
        const note = open({ quiet })
        const steps = flow(note)
        note.close()
        return steps
      }
      const steps = run(true)
      expect(steps).toEqual(run(false))
      const last = steps.at(-1)
      if (typeof expected[name] === 'string') expect(last).toBe(expected[name])
      else expect(last).toMatchObject(expected[name] as object)
    })
  }
})

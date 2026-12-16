import { describe, expect, it } from 'vitest'
import { createFileBackend, type DiskFiles } from './threadDiskCache'

const MAC_A = 'ws://mac-a.local:43199/ws'
const MAC_B = 'ws://mac-b.local:43199/ws'

function memoryFiles(): DiskFiles & { files: Map<string, string> } {
  const files = new Map<string, string>()
  return {
    files,
    readText: async (name) => files.get(name) ?? null,
    writeText: (name, content) => void files.set(name, content),
    deleteFile: (name) => void files.delete(name),
    clearAll: () => files.clear(),
  }
}

describe('the phone folder of disk copies', () => {
  it('keeps a file per chat and lists them oldest write first across a restart', async () => {
    const folder = memoryFiles()
    const backend = createFileBackend(MAC_A, folder)
    await backend.put('chat-1', 'one')
    await backend.put('chat-2', 'two')
    await backend.put('chat-1', 'one again')

    const restarted = createFileBackend(MAC_A, folder)
    expect(await restarted.keys()).toEqual(['chat-2', 'chat-1'])
    expect(await restarted.get('chat-1')).toBe('one again')
  })

  it('removes a chat from the folder and from the index', async () => {
    const folder = memoryFiles()
    const backend = createFileBackend(MAC_A, folder)
    await backend.put('chat-1', 'one')
    await backend.del('chat-1')

    expect(await backend.get('chat-1')).toBeNull()
    expect(await createFileBackend(MAC_A, folder).keys()).toEqual([])
    expect([...folder.files.keys()]).toEqual(['index.json'])
  })

  it('empties a folder another Mac left before reading anything from it', async () => {
    const folder = memoryFiles()
    await createFileBackend(MAC_A, folder).put('chat-1', 'one')

    const other = createFileBackend(MAC_B, folder)
    expect(await other.keys()).toEqual([])
    expect(await other.get('chat-1')).toBeNull()
    expect(folder.files.size).toBe(0)
  })

  it('empties a folder whose index cannot be read', async () => {
    const folder = memoryFiles()
    folder.files.set('index.json', '{not-json')
    folder.files.set('chat-chat-1.json', 'one')

    expect(await createFileBackend(MAC_A, folder).keys()).toEqual([])
    expect(folder.files.size).toBe(0)
  })

  it('names files in plain ASCII whatever the chat id holds', async () => {
    const folder = memoryFiles()
    await createFileBackend(MAC_A, folder).put('a/b:c', 'one')

    expect([...folder.files.keys()].every((name) => /^[\w.-]+$/.test(name))).toBe(true)
  })
})

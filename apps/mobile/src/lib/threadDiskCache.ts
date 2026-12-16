import type { ThreadDiskBackend } from '@manor/client-runtime/thread-disk-cache'

const FORMAT = 1
const INDEX_FILE = 'index.json'

/** The folder the copies live in. Removing what is already gone is no error. */
export interface DiskFiles {
  /** A file's text, or null when it is missing or cannot be read. */
  readText(name: string): Promise<string | null>
  writeText(name: string, content: string): void
  deleteFile(name: string): void
  clearAll(): void
}

/** Which Mac the folder's copies came from, and the chats that have one, the one written longest ago first. */
interface DiskIndex {
  format: number
  origin: string
  chatIds: string[]
}

/** A file name that is plain ASCII whatever the chat id holds. */
const fileFor = (chatId: string) =>
  `chat-${chatId.replace(/[^a-zA-Z0-9_-]/g, (char) => `_${char.charCodeAt(0).toString(16)}_`)}.json`

/** The chats the folder's index lists for this Mac. A folder left by another Mac, or by an older layout, is emptied. */
async function indexedChatIds(origin: string, files: DiskFiles): Promise<string[]> {
  const stored = await files.readText(INDEX_FILE)
  if (stored === null) return []
  try {
    const index = JSON.parse(stored) as Partial<DiskIndex>
    if (index.format === FORMAT && index.origin === origin && Array.isArray(index.chatIds)) {
      return index.chatIds.filter((chatId) => typeof chatId === 'string')
    }
  } catch { /* Not an index. */ }
  files.clearAll()
  return []
}

/** One Mac's copies as a file per chat, beside an index that names the Mac and the chats. */
export function createFileBackend(origin: string, files: DiskFiles): ThreadDiskBackend {
  const chatIds = new Set<string>()
  const saveIndex = () => {
    const index: DiskIndex = { format: FORMAT, origin, chatIds: [...chatIds] }
    files.writeText(INDEX_FILE, JSON.stringify(index))
  }
  const ready = indexedChatIds(origin, files).then((stored) => {
    for (const chatId of stored) chatIds.add(chatId)
  })

  return {
    async keys() {
      await ready
      return [...chatIds]
    },
    async get(chatId) {
      await ready
      return chatIds.has(chatId) ? files.readText(fileFor(chatId)) : null
    },
    async put(chatId, payload) {
      await ready
      files.writeText(fileFor(chatId), payload)
      chatIds.delete(chatId)
      chatIds.add(chatId)
      saveIndex()
    },
    async del(chatId) {
      await ready
      files.deleteFile(fileFor(chatId))
      if (chatIds.delete(chatId)) saveIndex()
    },
  }
}

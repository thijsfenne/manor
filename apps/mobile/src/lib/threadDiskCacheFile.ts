import { Directory, File, Paths } from 'expo-file-system'
import { createThreadDiskCache, MAX_DISK_ENTRY_BYTES, type ThreadDiskCache } from '@manor/client-runtime/thread-disk-cache'

import { createFileBackend, type DiskFiles } from '@/lib/threadDiskCache'

/** How many chats keep a copy on the phone; past it the one touched longest ago goes. */
const MAX_DISK_CHATS = 20
/** UTF-8 takes at most three bytes for each character a copy's length counts. */
const MAX_FILE_BYTES = MAX_DISK_ENTRY_BYTES * 3

const folder = () => new Directory(Paths.cache, 'manor-threads')

const cacheFolder: DiskFiles = {
  async readText(name) {
    try {
      const file = new File(folder(), name)
      // A file no copy could have written is not read into memory to find that out.
      return file.exists && file.size <= MAX_FILE_BYTES ? await file.text() : null
    } catch {
      return null
    }
  },
  writeText(name, content) {
    const dir = folder()
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true })
    new File(dir, name).write(content)
  },
  deleteFile(name) {
    try {
      const file = new File(folder(), name)
      if (file.exists) file.delete()
    } catch { /* Already gone. */ }
  },
  clearAll() {
    try {
      const dir = folder()
      if (dir.exists) dir.delete()
    } catch { /* Already gone. */ }
  },
}

/** The phone's disk copies of the chats on the Mac at `origin`. */
export function openThreadDiskCache(origin: string): ThreadDiskCache {
  return createThreadDiskCache(createFileBackend(origin, cacheFolder), MAX_DISK_CHATS)
}

/** Forgetting a Mac takes its chats' copies with it. */
export function clearThreadDiskCache(): void {
  cacheFolder.clearAll()
}

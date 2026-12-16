import { createThreadDiskCache, type ThreadDiskBackend, type ThreadDiskCache } from '@manor/client-runtime/thread-disk-cache'

const DB_NAME = 'manor-thread-cache'
const DB_VERSION = 1
const STORE_NAME = 'threads'
const FORMAT = 1
/** How many chats keep a copy on disk; past it the one touched longest ago goes. */
const MAX_DISK_CHATS = 24

interface DiskRecord {
  key: string
  format: number
  payload: string
}

/**
 * One server's copies in IndexedDB. A record's key leads with the server's origin, so two
 * servers reached from the same page never read each other's chats, and a key range
 * lists a server's chats without loading a single payload.
 */
function openIndexedDb(origin: string): Promise<ThreadDiskBackend | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  const prefix = `${origin}\0`
  const ownKeys = IDBKeyRange.bound(prefix, `${prefix}\uffff`)
  return new Promise((resolve) => {
    let opening: IDBOpenDBRequest
    try {
      opening = indexedDB.open(DB_NAME, DB_VERSION)
    } catch {
      resolve(null)
      return
    }
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(STORE_NAME, { keyPath: 'key' })
    }
    opening.onerror = () => resolve(null)
    opening.onsuccess = () => {
      const db = opening.result
      const run = <T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
        new Promise((done, fail) => {
          const request = ask(db.transaction(STORE_NAME, mode).objectStore(STORE_NAME))
          request.onsuccess = () => done(request.result)
          request.onerror = () => fail(request.error)
        })
      resolve({
        async keys() {
          const keys = await run('readonly', (store) => store.getAllKeys(ownKeys))
          return keys.flatMap((key) => (typeof key === 'string' ? [key.slice(prefix.length)] : []))
        },
        async get(chatId) {
          const record = await run<DiskRecord | undefined>('readonly', (store) => store.get(prefix + chatId))
          return record?.format === FORMAT ? record.payload : null
        },
        async put(chatId, payload) {
          const record: DiskRecord = { key: prefix + chatId, format: FORMAT, payload }
          await run('readwrite', (store) => store.put(record))
        },
        async del(chatId) {
          await run('readwrite', (store) => store.delete(prefix + chatId))
        },
      })
    }
  })
}

/** The browser's disk copies of the chats on the server at `origin`. */
export function openThreadDiskCache(origin: string): ThreadDiskCache {
  return createThreadDiskCache(openIndexedDb(origin), MAX_DISK_CHATS)
}

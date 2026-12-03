import { File, Paths } from 'expo-file-system'

import { createBootSnapshotStore } from '@/lib/bootSnapshot'

/** The longest a start waits on its own cache; a slower read is not used. */
const READ_WAIT_MS = 500

export const bootSnapshot = createBootSnapshotStore(new File(Paths.cache, 'boot-snapshot.json'))

/**
 * Starts reading at launch, beside the keychain read. The saved connection counts as
 * read once both are done, so the first screen draws from the cache instead of empty.
 */
export const bootSnapshotRead: Promise<void> = Promise.race([
  bootSnapshot.prefetch(),
  new Promise<void>((resolve) => setTimeout(resolve, READ_WAIT_MS)),
])

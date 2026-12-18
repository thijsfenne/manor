import { randomBytes } from 'node:crypto'
import { chmod, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Writes a file that holds a secret: owner-only from its first byte, and renamed over
 * the old one from a temporary file in the same folder, so a reader never finds half
 * a file and a failed write leaves the old one as it was. The folder must exist.
 */
export async function writePrivateFile(file: string, text: string): Promise<void> {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
    // The mode above passes through the umask, which can only take bits away.
    await chmod(temporary, 0o600)
    await rename(temporary, file)
  } catch (error: unknown) {
    await rm(temporary, { force: true })
    throw error
  }
}

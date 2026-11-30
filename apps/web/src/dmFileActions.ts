import type { DmFile } from '@manor/contracts'
import { desktopFiles } from './desktopBrowser'

/**
 * Saves a file from a DM's library. The Mac asks where through its own dialog; a
 * browser tab downloads the signed link. Resolves to what went wrong, or null.
 */
export async function saveDmFile(file: DmFile): Promise<string | null> {
  if (file.src === undefined) return 'This file is no longer available in Manor.'
  const bridge = desktopFiles()
  if (bridge === undefined) {
    const link = document.createElement('a')
    link.href = `${file.src}?download=1`
    link.download = file.name
    link.click()
    return null
  }
  try {
    const result = await bridge.save(file.src, file.name)
    return result.ok ? null : result.error
  } catch {
    return 'Manor could not reach the desktop shell for this file.'
  }
}

/**
 * Files another app may open from the viewer: passive documents only. A page, a script, an
 * app or an Office format that carries macros is never handed to the Mac to open.
 */
const OPENS_IN_APP = /\.(pdf|png|jpe?g|gif|webp|heic|txt|csv|md|rtf|docx|xlsx|pptx|odt|ods|odp|pages|numbers|key|zip)$/i
export const opensInApp = (file: DmFile): boolean => OPENS_IN_APP.test(file.name)

/**
 * Opens a file in the Mac's default app for its type, through a copy the shell writes to
 * its temp folder. Only the desktop shell can; resolves to what went wrong, or null.
 */
export async function openDmFileInApp(file: DmFile): Promise<string | null> {
  const bridge = desktopFiles()
  if (file.src === undefined) return 'This file is no longer available in Manor.'
  if (!opensInApp(file)) return 'Manor does not open this kind of file in another app. Download it instead.'
  if (bridge === undefined) return 'Only the Manor app on the Mac can open a file in another app.'
  try {
    const result = await bridge.open(file.src, file.name)
    return result.ok ? null : result.error
  } catch {
    return 'Manor could not reach the desktop shell for this file.'
  }
}

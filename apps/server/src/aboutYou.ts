import { readContextFiles, saveContextFile } from './contextFiles.js'
import { ABOUT_ME_STARTER } from './memoryScaffold.js'

const FILE = 'user-core.md'

/** What the onboarding asks about the user. Empty means they left it open. */
export interface AboutYou {
  name: string
  work: string
  language: string
}

const line = (label: string, value: string): string => {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat === '' ? `- ${label}:` : `- ${label}: ${flat}`
}

/** The standing file as the answers fill it in. The rest of it stays the user's to write. */
export function aboutYouFile({ name, work, language }: AboutYou): string {
  return ABOUT_ME_STARTER.replace(/- Work:[\s\S]*$/, [
    line('Name', name),
    line('Work', work),
    line('Languages', language === '' ? 'Answer in the language I write in.' : `Answer in ${language}.`),
    '- Preferences:',
    '',
  ].join('\n'))
}

/**
 * Whose the memory folder is. Only a file that still reads exactly as Manor wrote it,
 * empty or with the answers given last time, is Manor's to fill in.
 */
export async function readAboutYou(root: string | null, given: AboutYou): Promise<{ memory: 'new' | 'yours' | 'off'; files: string[]; hash?: string }> {
  if (root === null) return { memory: 'off', files: [] }
  const { files } = await readContextFiles(root)
  const names = files.map((file) => file.name)
  const own = files.find((file) => file.name === FILE)
  if (own === undefined || (own.content !== ABOUT_ME_STARTER && own.content !== aboutYouFile(given))) return { memory: 'yours', files: names }
  return { memory: 'new', files: names, hash: own.hash }
}

/** Writes the answers, unless the file is somebody's own or changed a moment ago. */
export async function writeAboutYou(root: string | null, given: AboutYou, next: AboutYou): Promise<void> {
  const { memory, hash } = await readAboutYou(root, given)
  if (memory !== 'new' || hash === undefined) return
  await saveContextFile(root, FILE, aboutYouFile(next), hash)
}

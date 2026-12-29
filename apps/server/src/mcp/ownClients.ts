import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { OwnClientProvider } from '@manor/contracts'
import { isRecord } from '../isRecord.js'
import { writePrivateFile } from '../privateFile.js'

/**
 * The user's own registration at a provider that does not let Manor register itself. It
 * belongs to the user and is kept owner-only beside the tokens it earns; Google's holds
 * a secret, Slack's is a public ID.
 */
export interface OwnClient {
  clientId: string
  clientSecret: string
}

const fileOf = (dir: string, provider: OwnClientProvider): string => path.join(dir, `client-${provider}.json`)

export const hasOwnClient = (dir: string, provider: OwnClientProvider): boolean => existsSync(fileOf(dir, provider))

export async function readOwnClient(dir: string, provider: OwnClientProvider): Promise<OwnClient | undefined> {
  try {
    const raw: unknown = JSON.parse(await readFile(fileOf(dir, provider), 'utf8'))
    if (!isRecord(raw) || typeof raw['clientId'] !== 'string' || typeof raw['clientSecret'] !== 'string') return undefined
    return { clientId: raw['clientId'], clientSecret: raw['clientSecret'] }
  } catch {
    return undefined
  }
}

/** Throws a sentence for the setup form, which never quotes what was given. */
export const parseOwnClient = (provider: OwnClientProvider, given: string): OwnClient =>
  provider === 'google' ? googleClient(given) : slackClient(given)

export async function saveOwnClient(dir: string, provider: OwnClientProvider, given: string): Promise<void> {
  const client = parseOwnClient(provider, given)
  await mkdir(dir, { recursive: true })
  await writePrivateFile(fileOf(dir, provider), JSON.stringify(client))
}

/** The file Google offers for download after creating a client for a desktop app. */
function googleClient(text: string): OwnClient {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    raw = undefined
  }
  if (isRecord(raw) && isRecord(raw['web'])) {
    throw new Error('That file is for a web app. Choose “Desktop app” at Google and download the new file.')
  }
  const client = isRecord(raw) ? raw['installed'] : undefined
  const id = isRecord(client) ? client['client_id'] : undefined
  const secret = isRecord(client) ? client['client_secret'] : undefined
  if (typeof id !== 'string' || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(id) || typeof secret !== 'string' || secret === '') {
    throw new Error('That is not the file from Google. Choose the JSON file you downloaded there.')
  }
  return { clientId: id, clientSecret: secret }
}

function slackClient(text: string): OwnClient {
  const id = text.trim()
  if (!/^\d+\.\d+$/.test(id)) throw new Error('That is not a Slack client ID. It is two numbers with a dot between them.')
  return { clientId: id, clientSecret: '' }
}

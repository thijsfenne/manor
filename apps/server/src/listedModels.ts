import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  AntigravityModelSchema,
  GrokModelSchema,
  readAntigravityModels,
  readGrokModels,
  setAntigravityModels,
  setGrokModels,
  type ListedModel,
  type ServerMessage,
} from '@manor/contracts'
import { z } from 'zod/v4'

const PROVIDERS = {
  antigravity: { name: 'Antigravity', schema: AntigravityModelSchema, read: readAntigravityModels, set: setAntigravityModels, type: 'antigravity_models' },
  grok: { name: 'Grok Build', schema: GrokModelSchema, read: readGrokModels, set: setGrokModels, type: 'grok_models' },
} as const

export interface ListedModels {
  read(): readonly ListedModel[]
  write(models: readonly ListedModel[]): void
  message(): ServerMessage
}

/**
 * The models a signed-in account lists itself. Kept in a file, so a chat pinned on one
 * still knows its name and levels before the program has answered after a restart.
 */
export function createListedModels(
  provider: keyof typeof PROVIDERS,
  options: { file: string; broadcast: (message: ServerMessage) => void },
): ListedModels {
  const { name, schema, read, set, type } = PROVIDERS[provider]
  try {
    set(z.array(schema).parse(JSON.parse(readFileSync(options.file, 'utf8'))))
  } catch {
    // No list yet, or an unreadable one; the account fills it again.
  }
  const message = (): ServerMessage => ({ type, models: [...read()] })
  return {
    read,
    write(models) {
      if (JSON.stringify(models) === JSON.stringify(read())) return
      set(models)
      try {
        mkdirSync(path.dirname(options.file), { recursive: true })
        writeFileSync(options.file, JSON.stringify(models))
      } catch (error) {
        console.warn(`[manor] could not keep the ${name} model list`, error)
      }
      options.broadcast(message())
    },
    message,
  }
}

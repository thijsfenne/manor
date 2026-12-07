import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { AntigravityModelSchema, readAntigravityModels, setAntigravityModels, type AntigravityModel, type ServerMessage } from '@manor/contracts'
import { z } from 'zod/v4'

/**
 * The models the signed-in Google account offers. Kept in a file, so a chat pinned on
 * one still knows its name and levels before the program has answered after a restart.
 */
export function createAntigravityModels(options: { file: string; broadcast: (message: ServerMessage) => void }) {
  try {
    setAntigravityModels(z.array(AntigravityModelSchema).parse(JSON.parse(readFileSync(options.file, 'utf8'))))
  } catch {
    // No list yet, or an unreadable one; the account fills it again.
  }
  const message = (): ServerMessage => ({ type: 'antigravity_models', models: [...readAntigravityModels()] })
  return {
    read: readAntigravityModels,
    write(models: readonly AntigravityModel[]): void {
      if (JSON.stringify(models) === JSON.stringify(readAntigravityModels())) return
      setAntigravityModels(models)
      try {
        mkdirSync(path.dirname(options.file), { recursive: true })
        writeFileSync(options.file, JSON.stringify(models))
      } catch (error) {
        console.warn('[manor] could not keep the Antigravity model list', error)
      }
      options.broadcast(message())
    },
    message,
  }
}

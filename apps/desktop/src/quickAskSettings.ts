import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { QuickAskProtectedApp } from '@manor/contracts'

/** macOS 27 gives ⇧⌘Space to Siri, and most shortcuts with Space alone to an app or an input source. */
export const DEFAULT_SHORTCUT = 'Alt+Shift+Space'
export const DEFAULT_PROTECTED_APPS: readonly QuickAskProtectedApp[] = [
  { id: 'com.apple.Passwords', name: 'Passwords' },
  { id: 'com.apple.keychainaccess', name: 'Keychain Access' },
  { id: 'com.1password.1password', name: '1Password' },
]

export interface QuickAskStored {
  shortcut: string | null
  protectedApps: QuickAskProtectedApp[]
  botId: string | null
}

const MODIFIERS = ['Control', 'Alt', 'Shift', 'Command']
const KEY = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|20)|Space|Up|Down|Left|Right|[-=[\]\\;',./`])$/

/**
 * A shortcut that may be taken from every other app. One modifier with a letter is
 * refused, because that is how other apps spell copy and paste, and Escape is not a key
 * here at all, because the computer stop registers it.
 */
export function isShortcut(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parts = value.split('+')
  const key = parts.pop() ?? ''
  if (!KEY.test(key) || new Set(parts).size !== parts.length || parts.some((part) => !MODIFIERS.includes(part))) return false
  if (/^F\d/.test(key)) return true
  return parts.length >= 2 || (key === 'Space' && (parts[0] === 'Alt' || parts[0] === 'Control'))
}

function isProtectedApp(value: unknown): value is QuickAskProtectedApp {
  if (typeof value !== 'object' || value === null) return false
  const { id, name } = value as Record<string, unknown>
  return typeof id === 'string' && /^[\w.-]{1,200}$/.test(id) && typeof name === 'string' && name !== ''
}

/**
 * Every field falls back on its own, so one bad value cannot take the others along. A
 * list that cannot be read falls back to the default one, never to protecting nothing.
 */
export function parseQuickAskSettings(raw: unknown): QuickAskStored {
  const { shortcut, protectedApps, botId } = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  return {
    shortcut: shortcut === null || isShortcut(shortcut) ? shortcut : DEFAULT_SHORTCUT,
    protectedApps: Array.isArray(protectedApps) && protectedApps.every(isProtectedApp)
      ? protectedApps.map(({ id, name }) => ({ id, name }))
      : [...DEFAULT_PROTECTED_APPS],
    botId: typeof botId === 'string' && botId !== '' ? botId : null,
  }
}

export interface QuickAskStore {
  read(): QuickAskStored
  write(change: Partial<QuickAskStored>): QuickAskStored
}

export function quickAskStore(file: string): QuickAskStore {
  let current: QuickAskStored | null = null
  const read = () => {
    if (current !== null) return current
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      raw = null
    }
    current = parseQuickAskSettings(raw)
    return current
  }
  return {
    read,
    write(change) {
      const next = { ...read(), ...change }
      mkdirSync(path.dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`)
      renameSync(temporary, file)
      current = next
      return next
    },
  }
}

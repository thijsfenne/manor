import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AutoRulesSchema, moveCursorRuntimes, type AutoRules } from '@manor/contracts'
import { checkoutFile, hasCheckoutServerDir, readBuildInfo, serverFile } from './serverRoot.js'

/**
 * The model rules: what Auto classifies against, and what the subagent rule and a project
 * thread's Session cards follow. Edited in Settings, Model rules.
 * Run from source (or a checkout bundle) it is the file in the package folder. A
 * packaged app bundle is read-only, so there the rules live in the data folder and
 * read as the bundled defaults until the first save.
 */
export const AUTO_RULES_DEFAULTS = serverFile('auto-runtime.json')
export const AUTO_RULES_PATH = readBuildInfo() === undefined || hasCheckoutServerDir()
  ? checkoutFile('auto-runtime.json')
  : path.join(process.env.MANOR_DATA_DIR ?? path.join(os.homedir(), '.manor'), 'auto-runtime.json')

export interface AutoRulesFile {
  /** Undefined when the file is missing, malformed or fails the shared schema. */
  read(): Promise<AutoRules | undefined>
  /** Rejects an invalid document before touching disk; the replace itself is atomic. */
  write(rules: unknown): Promise<AutoRules>
}

export function createAutoRulesFile(file: URL | string = AUTO_RULES_PATH, defaults: string = AUTO_RULES_DEFAULTS): AutoRulesFile {
  const target = typeof file === 'string' ? file : file.pathname
  // A rule saved for Cursor, from before it became Grok Build, reads as its Grok runtime.
  const parse = (from: string) => readFile(from, 'utf8').then((text) => AutoRulesSchema.parse(moveCursorRuntimes(JSON.parse(text))))
  return {
    read: () =>
      parse(target)
        // Never saved here yet: the defaults that shipped. A saved file that is broken stays broken.
        .catch((error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT' && target !== defaults ? parse(defaults) : Promise.reject(error))
        .catch(() => undefined),
    async write(rules) {
      const checked = AutoRulesSchema.parse(rules)
      // Temp plus rename, so a selector reading mid-save sees the old file or the new one.
      const temp = `${target}.${process.pid}.tmp`
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(temp, `${JSON.stringify(checked, null, 2)}\n`, 'utf8')
      await rename(temp, target)
      return checked
    },
  }
}

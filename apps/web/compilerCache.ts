import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin, PluginOption, ResolvedConfig } from 'vite'

/**
 * Keeps what the React plugin's Babel step made of a file, so a test run or a verify build
 * compiles only the files that changed. Compiling took about half the CPU of a build.
 *
 * An entry is keyed on everything its output depends on: the source as the step receives
 * it, the file's place in the checkout, the build mode and the versions and settings in
 * `seed`. The compiler never reads another file. The checkout's own path is left out of the
 * key and the entry, so the commit hook's snapshot, a new folder each time, hits as well.
 */
const ROOT_MARK = '\u0000manor-root\u0000'
const MAX_ENTRIES = 600

interface Entry { code: string; map: string | null }
type Transform = (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown

export function cacheCompiled(plugins: PluginOption[], options: { root: string; dir: string; seed: string; compiles: (id: string) => boolean }): PluginOption[] {
  const checkout = path.resolve(options.root, '../..')
  const babel = plugins.flat().find((plugin): plugin is Plugin => (plugin as Plugin | undefined)?.name === 'vite:react-babel')
  const hook = babel?.transform
  // A plugin upgrade that moves this step must not pass as a cache that never hits.
  if (babel === undefined || typeof hook !== 'object') throw new Error('compilerCache: @vitejs/plugin-react no longer has the Babel step this cache wraps')
  const compile = hook.handler as unknown as Transform
  let mode = ''
  const resolved = babel.configResolved as ((config: ResolvedConfig) => void) | undefined
  babel.configResolved = function configResolved(config) {
    // The compiler itself reads NODE_ENV and adds a reset on source changes in development.
    mode = JSON.stringify([config.command, config.mode, config.isProduction, config.server.hmr === false, process.env.NODE_ENV])
    return resolved?.call(this as never, config)
  }
  mkdirSync(options.dir, { recursive: true })
  prune(options.dir)

  hook.handler = (async function handler(this: unknown, code: string, id: string, transformOptions?: { ssr?: boolean }) {
    if (!options.compiles(id)) return compile.call(this, code, id, transformOptions)
    const key = createHash('sha256')
      .update(JSON.stringify([options.seed, mode, path.relative(checkout, id), transformOptions?.ssr === true, code]))
      .digest('hex')
    const file = path.join(options.dir, `${key}.json`)
    const kept = read(file)
    if (kept !== undefined) {
      return { code: kept.code.replaceAll(ROOT_MARK, checkout), map: kept.map === null ? null : JSON.parse(kept.map.replaceAll(JSON.stringify(ROOT_MARK).slice(1, -1), checkout)) }
    }
    const result = await compile.call(this, code, id, transformOptions) as { code: string; map?: unknown } | undefined
    if (result !== undefined) {
      const entry: Entry = {
        code: result.code.replaceAll(checkout, ROOT_MARK),
        map: result.map === undefined || result.map === null ? null : JSON.stringify(result.map).replaceAll(checkout, JSON.stringify(ROOT_MARK).slice(1, -1)),
      }
      // Renamed into place, so a run beside this one never reads half an entry.
      const staged = `${file}.${process.pid}`
      try {
        writeFileSync(staged, JSON.stringify(entry))
        renameSync(staged, file)
      } catch {
        // Not kept, for instance because an install just replaced the folder: compiled again next time.
      }
    }
    return result
  }) as unknown as typeof hook.handler
  return plugins
}

function read(file: string): Entry | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Entry
  } catch {
    return undefined
  }
}

/** Drops the oldest entries over the limit. Another run may be doing the same. */
function prune(dir: string) {
  const names = readdirSync(dir)
  if (names.length <= MAX_ENTRIES) return
  const aged = names.flatMap((name) => {
    try {
      return [{ name, at: statSync(path.join(dir, name)).mtimeMs }]
    } catch {
      return []
    }
  })
  for (const { name } of aged.sort((a, b) => b.at - a.at).slice(MAX_ENTRIES / 2)) rmSync(path.join(dir, name), { force: true })
}

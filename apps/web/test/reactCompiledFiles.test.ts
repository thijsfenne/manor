import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PURE_MODULES, REACT_COMPILED_FILES, pureModuleKey, reactCompilerOptions } from '../reactCompiler'

const root = path.resolve(import.meta.dirname, '..')
const options = reactCompilerOptions()

/**
 * Inside pre-commit, `MANOR_HOOK_CHANGED_FILES` lists the staged repo-relative paths.
 * Compiling one file reads only that file plus `reactCompiler.ts`, so checking only the
 * staged entries gives the exact same commit-time verdict while pre-push checks all of
 * them. Changing `reactCompiler.ts`, this test, or a manifest runs the full list.
 */
function hookScope(): Set<string> | null {
  const raw = process.env.MANOR_HOOK_CHANGED_FILES
  if (raw === undefined || raw.trim() === '') return null
  const changed = new Set(raw.split('\n').map((line) => line.trim()).filter(Boolean))
  const fullTriggers = ['apps/web/reactCompiler.ts', 'apps/web/test/reactCompiledFiles.test.ts', 'apps/web/package.json', 'package.json', 'pnpm-lock.yaml']
  if (fullTriggers.some((file) => changed.has(file))) return null
  return changed
}

const changedFiles = hookScope()
const targetCompiledFiles = changedFiles === null
  ? REACT_COMPILED_FILES
  : REACT_COMPILED_FILES.filter((file) => changedFiles.has(`apps/web/${file}`))
const targetPureModules = changedFiles === null
  ? Object.entries(PURE_MODULES)
  : Object.entries(PURE_MODULES).filter(([, { file }]) => changedFiles.has(`apps/web/${file}`))

let babelPromise: Promise<{
  transformSync: typeof import('@babel/core')['transformSync']
  reactCompiler: typeof import('babel-plugin-react-compiler')['default']
}> | undefined

function loadBabel() {
  babelPromise ??= Promise.all([import('@babel/core'), import('babel-plugin-react-compiler')]).then(
    ([babel, compiler]) => ({ transformSync: babel.transformSync, reactCompiler: compiler.default }),
  )
  return babelPromise
}

/** What the compiler said about each function in one file: compiled names and the reasons it skipped any. */
async function compile(file: string) {
  const { transformSync, reactCompiler } = await loadBabel()
  const compiled: string[] = []
  const skipped: string[] = []
  transformSync(readFileSync(path.join(root, file), 'utf8'), {
    filename: path.join(root, file),
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [[reactCompiler, {
      ...options,
      // Collect every reason instead of stopping at the first.
      panicThreshold: 'none',
      logger: {
        logEvent(_filename: string | null, event: { kind: string; fnName?: string | null; fnLoc?: { start: { line: number } } | null; detail?: { reason?: string; options?: { reason?: string } } }) {
          if (event.kind === 'CompileSuccess') compiled.push(event.fnName ?? 'anonymous')
          if (event.kind === 'CompileError' || event.kind === 'PipelineError') {
            skipped.push(`${event.fnName ?? 'function'} at line ${event.fnLoc?.start.line ?? '?'}: ${event.detail?.options?.reason ?? event.detail?.reason ?? event.kind}`)
          }
        },
      },
    }]],
  })
  return { compiled, skipped }
}

describe('React Compiler file list', () => {
  it('declares compiled files and pure modules', () => {
    expect(REACT_COMPILED_FILES.length).toBeGreaterThan(0)
    expect(Object.keys(PURE_MODULES).length).toBeGreaterThan(0)
  })

  if (targetCompiledFiles.length > 0) {
    it.each(targetCompiledFiles)('%s compiles with no manual memoization', async (file) => {
      const source = readFileSync(path.join(root, file), 'utf8')
      const { compiled, skipped } = await compile(file)
      expect(skipped).toEqual([])
      expect(compiled.length).toBeGreaterThan(0)
      expect(source).not.toMatch(/\buse(Memo|Callback)\s*\(/)
      // A hook that calls no other hook is not inferred as one and would lose its caching
      // without a word; such a hook says 'use memo'.
      const hooks = [...source.matchAll(/(?:function|const)\s+(use[A-Z]\w*)/g)].map((match) => match[1])
      expect(hooks.filter((hook) => !compiled.includes(hook!))).toEqual([])
    }, 30_000)

    it.each(targetCompiledFiles)('%s imports pure modules from the files they name', (file) => {
      const source = readFileSync(path.join(root, file), 'utf8')
      for (const [, specifier] of source.matchAll(/^import\s[^']*?from '([^']+)'/gm)) {
        const declared = PURE_MODULES[pureModuleKey(specifier!)]
        if (declared === undefined || !specifier!.startsWith('.')) continue
        const resolved = path.resolve(path.dirname(path.join(root, file)), specifier!)
        expect(`${resolved}.ts`, specifier).toBe(path.resolve(root, declared.file))
      }
    })
  }

  if (targetPureModules.length > 0) {
    it.each(targetPureModules)('%s exports every function declared pure', async (_key, { file, functions }) => {
      const exports: Record<string, unknown> = await import(path.resolve(root, file))
      expect(functions.filter((name) => typeof exports[name] !== 'function')).toEqual([])
    }, 30_000)
  }
})

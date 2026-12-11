import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { compile, hookScope } from './compilerCheck'
import { PURE_MODULES, REACT_COMPILED_FILES, pureModuleKey, reactCompilerOptions } from '../reactCompiler'

const root = path.resolve(import.meta.dirname, '..')
const options = reactCompilerOptions()

const changedFiles = hookScope('apps/web/reactCompiler.ts', 'apps/web/test/reactCompiledFiles.test.ts')
const targetCompiledFiles = changedFiles === null
  ? REACT_COMPILED_FILES
  : REACT_COMPILED_FILES.filter((file) => changedFiles.has(`apps/web/${file}`))
const targetPureModules = changedFiles === null
  ? Object.entries(PURE_MODULES)
  : Object.entries(PURE_MODULES).filter(([, { file }]) => changedFiles.has(`apps/web/${file}`))

describe('React Compiler file list', () => {
  it('declares compiled files and pure modules', () => {
    expect(REACT_COMPILED_FILES.length).toBeGreaterThan(0)
    expect(Object.keys(PURE_MODULES).length).toBeGreaterThan(0)
  })

  if (targetCompiledFiles.length > 0) {
    it.each(targetCompiledFiles)('%s compiles with no manual memoization', async (file) => {
      const source = readFileSync(path.join(root, file), 'utf8')
      const { compiled, skipped } = await compile(path.join(root, file), options)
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

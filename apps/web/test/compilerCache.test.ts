import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cacheCompiled } from '../compilerCache'

const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-compiler-cache-'))
afterEach(() => { for (const name of readdirSync(dir)) rmSync(path.join(dir, name)) })

type Handler = (code: string, id: string) => Promise<{ code: string; map: { sources: string[] } }>

/** The React plugin's Babel step in one checkout, as a stand-in that names the file it compiled. */
function step(checkout: string, seed = 'settings', production = false) {
  const compile = vi.fn(async (code: string, id: string) => ({ code: `compiled(${code}, ${id})`, map: { sources: [id] } }))
  const babel = { name: 'vite:react-babel', transform: { handler: compile } } as unknown as Plugin
  cacheCompiled([babel], { root: `${checkout}/apps/web`, dir, seed, compiles: (id) => id.endsWith('Listed.tsx') })
  ;(babel.configResolved as unknown as (config: unknown) => void)({ command: 'build', mode: 'test', isProduction: production, server: {} })
  const { handler } = babel.transform as unknown as { handler: Handler }
  return { compile, run: (code: string, name = 'Listed.tsx') => handler(code, `${checkout}/apps/web/src/${name}`) }
}

describe('the compiled file cache', () => {
  it('compiles an unchanged file once and answers with the same output', async () => {
    const first = await step('/first/checkout').run('one')
    const again = step('/first/checkout')
    expect(await again.run('one')).toEqual(first)
    expect(again.compile).not.toHaveBeenCalled()
  })

  it('compiles again when the source, the settings or the build mode changed', async () => {
    await step('/first/checkout').run('one')
    for (const [changed, source] of [[step('/first/checkout'), 'two'], [step('/first/checkout', 'other settings'), 'one'], [step('/first/checkout', 'settings', true), 'one']] as const) {
      await changed.run(source)
      expect(changed.compile).toHaveBeenCalledOnce()
    }
  })

  it('hits in another checkout and names the files of that checkout', async () => {
    await step('/first/checkout').run('one')
    const other = step('/somewhere/else')
    expect(await other.run('one')).toEqual({
      code: 'compiled(one, /somewhere/else/apps/web/src/Listed.tsx)',
      map: { sources: ['/somewhere/else/apps/web/src/Listed.tsx'] },
    })
    expect(other.compile).not.toHaveBeenCalled()
  })

  it('compiles a file whose entry is damaged', async () => {
    await step('/first/checkout').run('one')
    for (const name of readdirSync(dir)) writeFileSync(path.join(dir, name), '{"code":')
    const next = step('/first/checkout')
    await next.run('one')
    expect(next.compile).toHaveBeenCalledOnce()
  })

  it('hands on the output when it cannot be kept', async () => {
    const { run } = step('/first/checkout')
    rmSync(dir, { recursive: true })
    try {
      expect((await run('one')).code).toContain('compiled(one')
    } finally {
      mkdirSync(dir)
    }
  })

  it('leaves a file the compiler does not handle to the plugin', async () => {
    const { compile, run } = step('/first/checkout')
    await run('one', 'Plain.tsx')
    await run('one', 'Plain.tsx')
    expect(compile).toHaveBeenCalledTimes(2)
  })
})

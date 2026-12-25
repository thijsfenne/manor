import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as babel from '@babel/core'
import { compile, verdictKey } from './compilerCheck'

vi.mock('@babel/core', async (load) => {
  const real = await load<typeof import('@babel/core')>()
  return { ...real, transformSync: vi.fn(real.transformSync) }
})

const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-compiler-check-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the kept compiler verdicts', () => {
  it('compiles an unchanged file once, and still refuses it once it is broken', async () => {
    // Unique per run, so nothing an earlier run kept answers for it.
    const file = path.join(dir, 'Sample.tsx')
    const good = 'export function Sample({ a }: { a: number }) { return <b>{a}</b> }\n'
    const compiler = vi.mocked(babel.transformSync)
    writeFileSync(file, good)
    const first = await compile(file, { target: '19' })
    expect(first).toEqual({ compiled: ['Sample'], skipped: [] })
    expect(compiler).toHaveBeenCalledOnce()
    expect(await compile(file, { target: '19' })).toEqual(first)
    expect(compiler).toHaveBeenCalledOnce()

    // A hook behind a condition is what the compiler refuses.
    writeFileSync(file, "import { useState } from 'react'\nexport function Sample({ a }: { a: number }) { if (a) useState(0); return <b>{a}</b> }\n")
    expect((await compile(file, { target: '19' })).skipped).not.toEqual([])
    expect(compiler).toHaveBeenCalledTimes(2)
  })

  it('keys a verdict on everything that decides it', () => {
    const keys = [
      verdictKey('installed', { target: '19' }, '/web/A.tsx', 'one'),
      verdictKey('upgraded', { target: '19' }, '/web/A.tsx', 'one'),
      verdictKey('installed', { target: '18' } as never, '/web/A.tsx', 'one'),
      verdictKey('installed', { target: '19', panicThreshold: 'none' } as never, '/web/A.tsx', 'one'),
      verdictKey('installed', { target: '19' }, '/web/B.tsx', 'one'),
      verdictKey('installed', { target: '19' }, '/web/A.tsx', 'two'),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })
})

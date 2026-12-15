import { readFileSync } from 'node:fs'
import type { reactCompilerOptions } from '../reactCompiler'

// In pre-commit only staged files need compiling unless the compiler inputs changed.
// Outside the hook (including pre-push), run the entire list.
export function hookScope(...inputs: string[]): Set<string> | null {
  const raw = process.env.MANOR_HOOK_CHANGED_FILES
  if (!raw?.trim()) return null
  const changed = new Set(raw.split('\n').map((line) => line.trim()).filter(Boolean))
  const fullTriggers = [
    'package.json', 'pnpm-lock.yaml', 'apps/web/package.json',
    'apps/web/test/compilerCheck.ts', ...inputs,
  ]
  return fullTriggers.some((file) => changed.has(file)) ? null : changed
}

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

interface CompilerEvent {
  kind: string
  fnName?: string | null
  fnLoc?: { start: { line: number } } | null
  detail?: { reason?: string; options?: { reason?: string } }
}

export async function compile(filename: string, options: ReturnType<typeof reactCompilerOptions> | { target: '19' }) {
  const { transformSync, reactCompiler } = await loadBabel()
  const compiled: string[] = []
  const skipped: string[] = []
  transformSync(readFileSync(filename, 'utf8'), {
    filename,
    babelrc: false,
    configFile: false,
    code: false,
    ast: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [[reactCompiler, {
      ...options,
      // Collect every reason instead of stopping at the first.
      panicThreshold: 'none',
      logger: {
        logEvent(_filename: string | null, event: CompilerEvent) {
          if (event.kind === 'CompileSuccess') compiled.push(event.fnName ?? 'anonymous')
          if (event.kind === 'CompileError' || event.kind === 'PipelineError') {
            const prefix = options.target === '18' ? `${event.fnName ?? 'function'} at ` : ''
            skipped.push(`${prefix}line ${event.fnLoc?.start.line ?? '?'}: ${event.detail?.options?.reason ?? event.detail?.reason ?? event.kind}`)
          }
        },
      },
    }]],
  })
  return { compiled, skipped }
}

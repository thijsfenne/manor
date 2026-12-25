import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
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

type CompileOptions = ReturnType<typeof reactCompilerOptions> | { target: '19' }
interface Verdict { compiled: string[]; skipped: string[] }

/**
 * What the compiler said about a file, kept for the next run on the same source. The
 * compiler reads that one file and nothing else, so the key is its text and name, and the
 * three files that pin the compiler's version, its settings and what is recorded here.
 * It sits in node_modules: a fresh install, as on CI, compiles everything.
 */
const web = path.resolve(import.meta.dirname, '..')
const verdicts = path.join(web, 'node_modules/.cache/compiler-check')
const MAX_VERDICTS = 500
let pinned: string | undefined

function verdictFile(filename: string, source: string, options: CompileOptions) {
  pinned ??= ['../../pnpm-lock.yaml', 'reactCompiler.ts', 'test/compilerCheck.ts']
    .map((file) => readFileSync(path.join(web, file), 'utf8')).join('\0')
  const key = createHash('sha256').update(JSON.stringify([pinned, options.target, path.relative(web, filename), source])).digest('hex')
  return path.join(verdicts, `${key}.json`)
}

/** Drops the older half once there are too many. Another run may be doing the same. */
function prune() {
  const names = readdirSync(verdicts)
  if (names.length <= MAX_VERDICTS) return
  const age = (name: string) => statSync(path.join(verdicts, name), { throwIfNoEntry: false })?.mtimeMs ?? 0
  const newest = names.map((name) => ({ name, at: age(name) })).sort((a, b) => b.at - a.at)
  for (const { name } of newest.slice(MAX_VERDICTS / 2)) rmSync(path.join(verdicts, name), { force: true })
}

export async function compile(filename: string, options: CompileOptions): Promise<Verdict> {
  const source = readFileSync(filename, 'utf8')
  const file = verdictFile(filename, source, options)
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Verdict
  } catch {
    // Not compiled before.
  }
  const verdict = await runCompiler(filename, source, options)
  mkdirSync(verdicts, { recursive: true })
  // Renamed into place, so a run beside this one never reads half a verdict.
  const staged = `${file}.${process.pid}`
  writeFileSync(staged, JSON.stringify(verdict))
  renameSync(staged, file)
  prune()
  return verdict
}

async function runCompiler(filename: string, source: string, options: CompileOptions): Promise<Verdict> {
  const { transformSync, reactCompiler } = await loadBabel()
  const compiled: string[] = []
  const skipped: string[] = []
  transformSync(source, {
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

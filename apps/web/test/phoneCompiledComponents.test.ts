import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const phone = path.resolve(import.meta.dirname, '../../mobile/src')

/**
 * The phone's hottest components, which render on every keystroke and every streamed
 * frame. Expo runs the React Compiler over the whole app and skips a component without a
 * word when it cannot keep that component's manual memoization, so a `useMemo` whose
 * dependencies name less than its body reads costs the component all of its caching.
 * This test sits with the web tests because the phone package has no Babel of its own.
 */
const HOT: Record<string, readonly string[]> = {
  'app/(tabs)/(agents,sessions,knowledge,search)/chat/[id].tsx': ['ChatContent', 'ChatComposer', 'LiveTranscript', 'useTranscriptRows', 'TranscriptRowBody'],
  'components/SubagentConversation.tsx': ['ChildConversation'],
  'components/Composer.tsx': ['Composer'],
  'components/ArrivalMotion.tsx': ['ArrivalRow'],
  'components/Turn.tsx': ['Turn'],
  'components/Markdown.tsx': ['Markdown', 'Table', 'Inline', 'Mentions'],
  'components/Blobatar.tsx': ['Blobatar'],
  'components/WorkResultBody.tsx': ['WorkResultBody'],
  'providers/WorkspaceProvider.tsx': ['WorkspaceProvider', 'WorkspaceDataBridge', 'useWorkspaceSelector', 'useWorkspaceListed'],
  'app/(tabs)/(sessions)/sessions.tsx': ['ProjectInbox'],
  'app/(tabs)/(agents)/index.tsx': ['DirectList', 'HeadCard', 'ConversationRow'],
}

function hookScope(): Set<string> | null {
  const raw = process.env.MANOR_HOOK_CHANGED_FILES
  if (raw === undefined || raw.trim() === '') return null
  const changed = new Set(raw.split('\n').map((line) => line.trim()).filter(Boolean))
  const fullTriggers = ['apps/web/test/phoneCompiledComponents.test.ts', 'apps/web/package.json', 'apps/mobile/package.json', 'package.json', 'pnpm-lock.yaml']
  if (fullTriggers.some((file) => changed.has(file))) return null
  return changed
}

const changedFiles = hookScope()
const targetHot = changedFiles === null
  ? Object.entries(HOT)
  : Object.entries(HOT).filter(([file]) => changedFiles.has(`apps/mobile/src/${file}`))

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

/** What the compiler said about one phone file, with the options Expo's preset gives it. */
async function compile(file: string) {
  const { transformSync, reactCompiler } = await loadBabel()
  const compiled: string[] = []
  const skipped: string[] = []
  transformSync(readFileSync(path.join(phone, file), 'utf8'), {
    filename: path.join(phone, file),
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['jsx', 'typescript'] },
    plugins: [[reactCompiler, {
      target: '19',
      panicThreshold: 'none',
      logger: {
        logEvent(_filename: string | null, event: { kind: string; fnName?: string | null; fnLoc?: { start: { line: number } } | null; detail?: { reason?: string; options?: { reason?: string } } }) {
          if (event.kind === 'CompileSuccess') compiled.push(event.fnName ?? 'anonymous')
          if (event.kind === 'CompileError' || event.kind === 'PipelineError') {
            skipped.push(`line ${event.fnLoc?.start.line ?? '?'}: ${event.detail?.options?.reason ?? event.detail?.reason ?? event.kind}`)
          }
        },
      },
    }]],
  })
  return { compiled, skipped }
}

describe('the phone components the React Compiler must keep', () => {
  it('lists hot phone components', () => {
    expect(Object.keys(HOT).length).toBeGreaterThan(0)
  })

  if (targetHot.length > 0) {
    it.each(targetHot)('%s compiles its hot components', async (file, components) => {
      const { compiled, skipped } = await compile(file)
      expect(components.filter((name) => !compiled.includes(name)), skipped.join('\n')).toEqual([])
    }, 30_000)
  }
})

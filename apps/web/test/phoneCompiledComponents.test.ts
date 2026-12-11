import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { compile, hookScope } from './compilerCheck'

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

const changedFiles = hookScope('apps/mobile/package.json', 'apps/web/test/phoneCompiledComponents.test.ts')
const targetHot = changedFiles === null
  ? Object.entries(HOT)
  : Object.entries(HOT).filter(([file]) => changedFiles.has(`apps/mobile/src/${file}`))

describe('the phone components the React Compiler must keep', () => {
  it('lists hot phone components', () => {
    expect(Object.keys(HOT).length).toBeGreaterThan(0)
  })

  if (targetHot.length > 0) {
    it.each(targetHot)('%s compiles its hot components', async (file, components) => {
      const { compiled, skipped } = await compile(path.join(phone, file), { target: '19' })
      expect(components.filter((name) => !compiled.includes(name)), skipped.join('\n')).toEqual([])
    }, 30_000)
  }
})

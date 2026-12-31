// @vitest-environment jsdom
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Routine } from '@manor/contracts'
import { ChatRoutines } from '../src/components/routines/ChatRoutines'
import { SkillsView } from '../src/components/skills/SkillsView'
import { SimulatorFloat } from '../src/components/SimulatorPanel'
import { ContextFilesPage } from '../src/components/settings/ContextFilesPage'
import { SuggestionsView } from '../src/components/suggestions/SuggestionsView'
import { ChatStage, type StageKit } from '../src/components/workspace/ChatStage'
import { UsageLimits } from '../src/components/usage/UsageLimits'
import { subscribeSettingsRequests } from '../src/settingsIntent'

vi.mock('../src/components/Modal', () => ({ Modal: ({ title }: { title: string }) => <h2>{title}</h2>, ModalFooter: () => null }))
vi.mock('../src/components/ui/Select', () => ({ Select: () => null }))
vi.mock('../src/components/WorkspaceHeader', () => ({ WorkspaceHeader: () => null }))

let tree: ReactTestRenderer
let opened: string[]
let stop: () => void

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  opened = []
  stop = subscribeSettingsRequests((section) => opened.push(section))
})
afterEach(() => {
  act(() => tree.unmount())
  stop()
  vi.unstubAllGlobals()
})

const press = (view: ReactElement, label: string) => {
  act(() => { tree = create(view) })
  act(() => tree.root.findAllByType('button').find((button) => button.props.children === label)!.props.onClick())
}

const requestEvents = { subscribe: () => () => {} } as never

describe('the button of an empty view opens the Settings page that fills it', () => {
  it.each<[string, string, ReactElement]>([
    ['Open Providers', 'providers', <UsageLimits providerUsage={[]} now={0} settled />],
    ['Open Settings', 'panels', <SimulatorFloat state={{ status: 'off' } as never} selection={{} as never} connected onAction={() => true} onDock={() => {}} onClose={() => {}} />],
    ['Open Memory', 'memory', <SuggestionsView ledger={{ available: false, suggestions: [] }} canDiscuss onRefresh={() => true} onDiscuss={() => undefined} />],
    ['Open Memory', 'memory', <ContextFilesPage files={{ root: null, files: [] } as never} notice={null} requestEvents={requestEvents} onRequest={() => {}} onSave={() => true} onCreate={() => true} onDismissNotice={() => {}} onDirtyChange={() => {}} />],
  ])('%s opens %s', (label, section, view) => {
    press(view, label)
    expect(opened).toEqual([section])
  })
})

describe('the button of an empty list', () => {
  it('brings every skill back after a filter without hits', () => {
    const skill = { id: 'alpha', name: 'Alpha', description: '', botIds: [] }
    const view = <SkillsView bots={[]} skills={[skill] as never} candidates={[]} notice={null} requestEvents={requestEvents} onListCandidates={() => true} onImport={() => true} onDelete={() => true} onDismissNotice={() => {}} onDialogChange={() => {}} />
    act(() => { tree = create(view) })
    act(() => tree.root.findByType('input').props.onChange({ target: { value: 'nothing like this' }, currentTarget: { value: 'nothing like this' } }))
    expect(JSON.stringify(tree.toJSON())).toContain('No matching skills')
    act(() => tree.root.findAllByType('button').find((button) => button.props.children === 'Clear filter')!.props.onClick())
    expect(JSON.stringify(tree.toJSON())).not.toContain('No matching skills')
    expect(tree.root.findByType('input').props.value).toBe('')
  })

  it('starts a new task when only earlier tasks are left', () => {
    const ended = { id: 'call', projectId: null, chatId: 'dm', botId: 'smith', name: 'Call', prompt: '', cron: '', runAt: 1, nextRunAt: null, lastRunAt: 1, enabled: false, endState: 'done', endedAt: 1, action: 'remind' } as unknown as Routine
    press(
      <ChatRoutines chatId="dm" botId="smith" routines={[ended]} loaded histories={{}} projects={[]} chats={[]} bots={[]} notice={null} requestEvents={requestEvents} onRequestHistory={() => {}} onSave={() => true} onDelete={() => true} onSetEnabled={() => true} onRemoveCheck={() => true} onRunNow={() => true} onDismissNotice={() => {}} onDialogChange={() => {}} selectedId={null} onSelect={() => {}} />,
      'New task',
    )
    expect(tree.root.findAllByType('h2').map((title) => title.props.children)).toContain('New task')
  })

  it('starts a session from a workspace without chats', () => {
    const startChat = vi.fn()
    const kit = {
      manor: { workspace: { hasDirectory: true, chats: [], bots: [], projects: [] }, status: 'live', browserUse: {} },
      phone: false, open: null, railItems: [], running: [], activeLayout: [], focusMode: false, sidebarCollapsed: false,
      stage: { visibleSplit: null, roomUp: false, ratio: {} },
      split: { overviewShown: false, sidebarFull: false },
      nav: { activeView: 'chat', startChat },
      dialogs: { newChatDraft: null }, rightPanel: {}, floatingBrowser: {}, floatingSimulator: {},
    } as unknown as StageKit
    press(<ChatStage kit={kit} draftSide={null} railShown={false} browserShown={false} barSlots={{ left: null, right: null }} canStartChat theme={'light' as never} />, 'New session')
    expect(startChat).toHaveBeenCalledOnce()
  })
})

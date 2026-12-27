// @vitest-environment jsdom
import { applyDirectoryPatch, type BotConfig, type Chat, type DirectoryMessage } from '@manor/contracts'
import { createListedState, createWorkspaceStore, emptyWorkspace, reduce, type QuietWorkspace } from '@manor/client-runtime/state'
import FolderOffIcon from '@hugeicons/core-free-icons/FolderOffIcon'
import type { ComponentType } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import BotsScreen from '@/app/(tabs)/(bots)/index'
import SessionsScreen from '@/app/(tabs)/(sessions)/sessions'
import { takeDrawn } from '@/test/nativeViews'

const workspace = vi.hoisted(() => ({ store: undefined as unknown, listed: undefined as unknown, did: [] as string[] }))

vi.mock('@/providers/WorkspaceProvider', async () => {
  const { useSyncExternalStore } = await import('react')
  const store = () => workspace.store as ReturnType<typeof createWorkspaceStore>
  const useRead = <T,>(select: (state: QuietWorkspace) => T) => useSyncExternalStore(store().subscribe, () => select(store().quiet()))
  const did = (what: string) => (chatId: string, more?: boolean) => {
    workspace.did.push([what, chatId, more].filter((part) => part !== undefined).join(' '))
    return true
  }
  const actions = { openChat: did('open'), prefetchChat: did('prefetch'), setChatSettled: did('settle'), createChat: () => true, clearCreatedChat: () => undefined }
  return {
    useWorkspaceSelector: useRead,
    useWorkspaceListed: () => useRead(workspace.listed as (state: QuietWorkspace) => unknown),
    useWorkspaceStatus: () => 'live',
    useWorkspaceSocket: () => 1,
    useWorkspaceCreated: () => ({ createdChat: null }),
    useWorkspaceActions: () => actions,
  }
})
vi.mock('react-native', () => import('@/test/nativeViews'))
vi.mock('@/components/Text', () => import('@/test/nativeViews'))
vi.mock('expo-router', () => ({ router: { push: () => undefined }, Redirect: () => null, useFocusEffect: () => undefined, useIsFocused: () => true }))
vi.mock('react-native-gesture-handler/ReanimatedSwipeable', async () => ({ default: (await import('@/test/nativeViews')).nativeView('swipe') }))
vi.mock('react-native-reanimated', () => ({ default: {}, useAnimatedStyle: () => ({}) }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
vi.mock('react-native-svg', async () => {
  const { nativeView } = await import('@/test/nativeViews')
  return { default: nativeView('svg'), Path: nativeView('path') }
})
vi.mock('@hugeicons/react-native', async () => ({ HugeiconsIcon: (await import('@/test/nativeViews')).nativeView('icon') }))
// The list hands every row a new `renderItem` whenever it renders, as React Native's does.
vi.mock('@/components/EdgeScrim', () => ({
  ScrimFlatList: ({ data, keyExtractor, renderItem, ListFooterComponent, onEndReached }: { data: unknown[]; keyExtractor: (item: unknown) => string; renderItem: (info: { item: unknown; index: number }) => React.ReactNode; ListFooterComponent?: React.ReactNode; onEndReached?: () => void }) => (
    <div>
      {data.map((item, index) => <section key={keyExtractor(item)}>{renderItem({ item, index })}</section>)}
      {ListFooterComponent}
      <button onClick={onEndReached} />
    </div>
  ),
}))
// A native page sheet: its body is there while it is open, and it tells when it is gone.
vi.mock('@/components/Sheet', async () => {
  const { useEffect, useRef } = await import('react')
  return {
    Sheet: ({ open, title, subtitle, onDismiss, children }: { open: boolean; title: string; subtitle: string; onDismiss: () => void; children: React.ReactNode }) => {
      const was = useRef(open)
      useEffect(() => {
        if (was.current && !open) onDismiss()
        was.current = open
      })
      return open ? <aside aria-label={`${title}, ${subtitle}`}>{children}</aside> : null
    },
  }
})
vi.mock('@/components/RowInView', () => ({ ItemInView: ({ children }: { children: React.ReactNode }) => children, ROW_VIEWABILITY: {} }))
vi.mock('@/components/Blobatar', async () => ({ Blobatar: (await import('@/test/nativeViews')).nativeView('face') }))
vi.mock('@/components/SectionScaffold', () => ({ TOOLBAR_SPACE: 84, SectionScaffold: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/ConnectGate', () => ({ ConnectGate: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/SessionMark', () => ({ SessionMark: () => null }))
vi.mock('@/components/ProjectMark', async () => ({ ProjectMark: (await import('@/test/nativeViews')).nativeView('project-mark') }))
vi.mock('@/components/UsageButton', () => ({ UsageButton: () => null }))
vi.mock('@/components/GlassPressable', () => ({ GlassPressable: () => null }))
vi.mock('@/components/KeyboardFooter', () => ({ FOOTER_GAP: 8, KeyboardFooter: () => null }))
vi.mock('@/lib/bench', () => ({ benchMark: () => undefined, useBenchScreen: () => undefined }))

const START = Date.UTC(2026, 0, 5, 12)
const MINUTE = 60_000

const bots = Array.from({ length: 12 }, (_, at) => ({ id: `a${at}`, name: `Bot ${at}`, role: 'Planner', driver: 'codex', color: '#123456', ...(at === 0 ? { isCos: true, pinned: true } : {}) })) as BotConfig[]
const chat = (id: string, more: Partial<Chat>): Chat => ({
  id, projectId: null, kind: 'dm', routineId: null, parentChatId: null, memberIds: [], sideModel: null, sideEffort: null, title: id,
  // Markdown, which the client flattens into a new chat object on every listing.
  lastMessagePreview: '**Said** before', createdAt: 1, lastMessageAt: START - 5 * MINUTE, settledAt: null, archivedAt: null, botIds: [],
  checkout: { mode: 'current', branch: null }, ...more,
})

let store: ReturnType<typeof createWorkspaceStore>
let listing: DirectoryMessage
let host: HTMLElement
let root: Root

const land = () => flushSync(() => store.update((state) => reduce(state, listing)))
/** One chat moved: the server sends that chat, and the client rebuilds the whole listing. */
function touch(id: string, change: Partial<Chat>, runningTurns: Record<string, string[]> = {}) {
  const changed = listing.chats.filter((each) => each.id === id).map((each) => ({ ...each, ...change }))
  listing = applyDirectoryPatch(listing, { type: 'directory_patch', projects: { changed: [] }, chats: { changed }, workHandoffs: { changed: [] }, runningTurns })
  land()
}
function open(Screen: ComponentType, chats: Chat[]) {
  const projects = [{ id: 'p1', name: 'House', color: '#123456', icon: 'folder', repoPaths: [], threadChatId: 'thread' }] as unknown as DirectoryMessage['projects']
  listing = { type: 'directory', projects, chats, workHandoffs: [], runningTurns: {} }
  store = createWorkspaceStore({ ...emptyWorkspace, bots })
  const listed = createListedState()
  workspace.store = store
  workspace.listed = (state: QuietWorkspace) => listed(state)
  land()
  flushSync(() => root.render(<Screen />))
  takeDrawn()
}
const rowOf = (words: string) => [...host.querySelectorAll('section')].find((row) => row.textContent!.includes(words))!
const press = (words: string, type = 'click') => rowOf(words).querySelector(type === 'click' ? 'native-pressable' : 'native-swipe')!.dispatchEvent(new MouseEvent(type, { bubbles: true }))

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  workspace.did = []
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  root.unmount()
  vi.useRealTimers()
})

describe('the Bots list', () => {
  beforeEach(() => open(BotsScreen, bots.map((bot, at) => chat(`dm${at}`, { memberIds: [bot.id], lastMessageAt: START - (5 + at) * MINUTE }))))

  it('draws only the row whose chat changed', () => {
    touch('dm7', { lastMessagePreview: 'Something new' })
    const drawn = takeDrawn()
    expect(drawn).toContain('Something new')
    expect(drawn.filter((words) => words.startsWith('Bot '))).toEqual(['Bot 7'])

    touch('dm0', { lastMessagePreview: 'Something new' })
    expect(takeDrawn()).toEqual(['Bot 0', 'Planner'])
  })

  it('moves a row up without drawing the ones it passes, and each still opens its own chat', () => {
    touch('dm7', { lastMessageAt: START })
    expect(takeDrawn().filter((words) => words.startsWith('Bot '))).toEqual(['Bot 7'])
    expect([...host.querySelectorAll('section')].map((row) => /Bot \d+/.exec(row.textContent!)?.[0]).slice(0, 4)).toEqual(['Bot 0', 'Bot 7', 'Bot 1', 'Bot 2'])
    press('Bot 7')
    press('Bot 2')
    expect(workspace.did).toEqual(['open dm7', 'open dm2'])
  })

  it('ages the time of every row when any chat changes', () => {
    expect(rowOf('Bot 3').textContent).toContain('8m')
    vi.setSystemTime(START + 2 * MINUTE)
    touch('dm7', { lastMessagePreview: 'Something new' })
    expect(rowOf('Bot 3').textContent).toContain('10m')
  })

  it('shows a turn that starts, waits and ends, and the unread dot', () => {
    const face = () => rowOf('Bot 3').querySelector('native-face')!.getAttribute('data-props')
    const resting = face()
    const dots = () => rowOf('Bot 3').querySelectorAll('native-view').length
    touch('dm3', {}, { dm3: ['turn'] })
    flushSync(() => store.update((state) => reduce(state, { type: 'turn_state', chatId: 'dm3', turnId: 'turn', botId: 'a3', state: 'running' })))
    expect(rowOf('Bot 3').textContent).toContain('Working')
    expect(face()).toContain('"working":true')

    const activity = (change: object) => flushSync(() => store.update((state) => ({ ...state, activity: { ...state.activity, dm3: { ...state.activity.dm3!, ...change } } })))
    activity({ awaitingInput: ['ask'] })
    expect(rowOf('Bot 3').textContent).toContain('Waiting')
    activity({ awaitingInput: [], runningTurns: [], unread: false })
    const read = dots()
    expect(face()).toBe(resting)
    activity({ unread: true })
    expect(dots()).toBe(read + 1)
  })
})

describe('the Sessions list', () => {
  const session = (at: number, more: Partial<Chat> = {}) => chat(`s${at}`, { kind: 'project', projectId: 'p1', title: `Session ${at}.`, lastMessageAt: START - (5 + at) * MINUTE, ...more })
  const thread = chat('thread', { kind: 'project', projectId: 'p1', title: 'House', lastMessageAt: START - 30 * MINUTE })
  const line = () => host.querySelector<HTMLElement>('native-pressable[data-props*="Settled, "]')
  const sheet = () => host.querySelector('aside')
  const openSettled = () => flushSync(() => line()!.click())
  beforeEach(() => open(SessionsScreen, [
    thread,
    ...Array.from({ length: 8 }, (_, at) => session(at)),
    ...Array.from({ length: 4 }, (_, at) => session(at + 8, { settledAt: START - MINUTE })),
  ]))

  it('draws only the row whose chat changed, in every section', () => {
    openSettled()
    takeDrawn()
    touch('s2', { title: 'Session two' })
    expect(takeDrawn().filter((words) => words.startsWith('Session ') || words === '30m')).toEqual(['Session two'])
    touch('s9', { title: 'Session nine' })
    expect(takeDrawn().filter((words) => words.startsWith('Session '))).toEqual(['Session nine'])
    touch('thread', { lastMessageAt: START - 20 * MINUTE })
    expect(takeDrawn().filter((words) => /^(Session |House|\d+m)/.test(words))).toEqual(['House', '20m'])
  })

  it('ages the time of open, settled and project rows when any chat changes', () => {
    openSettled()
    vi.setSystemTime(START + 2 * MINUTE)
    touch('s2', { title: 'Session two' })
    expect(rowOf('Session 1.').textContent).toContain('8m')
    expect(rowOf('Session 9.').textContent).toContain('16m')
    expect([...host.querySelectorAll('section')][1]!.textContent).toBe('House32m')
  })

  it('settles and opens the row under the finger after the list moved', () => {
    openSettled()
    touch('s5', { lastMessageAt: START })
    press('Session 5.', 'dblclick')
    press('Session 1.', 'dblclick')
    press('Session 9.', 'dblclick')
    press('Session 1.')
    expect(workspace.did).toEqual(['settle s5 true', 'settle s1 true', 'settle s9 false', 'open s1'])

    touch('s1', { settledAt: START })
    press('Session 1.', 'dblclick')
    expect(workspace.did.at(-1)).toBe('settle s1 false')
  })
  it('keeps settled Sessions behind one line, which goes with the last of them', () => {
    expect(host.textContent).not.toContain('Session 9.')
    expect(line()!.textContent).toContain('Settled4')
    openSettled()
    expect(sheet()!.getAttribute('aria-label')).toBe('Settled, 4 Sessions')
    for (const at of [8, 9, 10]) touch(`s${at}`, { settledAt: null })
    expect(line()!.textContent).toContain('Settled1')
    expect(sheet()!.getAttribute('aria-label')).toBe('Settled, 1 Session')
    touch('s11', { settledAt: null })
    expect(line()).toBeNull()
    expect(sheet()).toBeNull()
    // A Session settled later brings the line back, not the sheet.
    touch('s11', { settledAt: START })
    expect(line()).not.toBeNull()
    expect(sheet()).toBeNull()
  })

  it('opens a settled Session once the sheet is gone', () => {
    openSettled()
    press('Session 9.')
    flushSync(() => undefined)
    expect(sheet()).toBeNull()
    expect(workspace.did).toEqual(['open s9'])
  })

  it('loads twenty more settled rows at the end of the scroll', () => {
    open(SessionsScreen, [thread, ...Array.from({ length: 45 }, (_, at) => session(at, { settledAt: START }))])
    openSettled()
    const rows = () => sheet()!.querySelectorAll('section').length
    const reachEnd = () => flushSync(() => sheet()!.querySelector('button')!.click())
    expect(rows()).toBe(20)
    reachEnd()
    expect(rows()).toBe(40)
    reachEnd()
    expect(rows()).toBe(45)
  })

  it('marks a Session without a project with the crossed-out folder, open or settled', () => {
    open(SessionsScreen, [thread, session(1), session(2, { projectId: 'home' }), session(3, { settledAt: START }), session(4, { projectId: 'home', settledAt: START })])
    openSettled()
    const crossed = (words: string) => {
      const row = rowOf(words)
      const icons = [...row.querySelectorAll('native-icon')].map((icon) => (JSON.parse(icon.getAttribute('data-props')!) as { icon: unknown }).icon)
      return { crossed: icons.some((icon) => JSON.stringify(icon) === JSON.stringify(FolderOffIcon)), project: row.querySelector('native-project-mark') !== null }
    }
    expect(crossed('Session 1.')).toEqual({ crossed: false, project: true })
    expect(crossed('Session 3.')).toEqual({ crossed: false, project: true })
    expect(crossed('Session 2.')).toEqual({ crossed: true, project: false })
    expect(crossed('Session 4.')).toEqual({ crossed: true, project: false })
  })
  it('hangs a work thread under its project, with its count and a dot when it asks something', () => {
    open(SessionsScreen, [thread, chat('work', { kind: 'project', projectId: 'p1', title: 'Performance' }), session(1)])
    const held = { id: 'wt', projectId: 'p1', chatId: 'work', sourceChatId: 'thread', title: 'Performance', icon: 'rocket', state: 'active', createdAt: 1, items: [], extrasSinceUser: 0 }
    const list = (workThread: object) => {
      listing = { ...listing, workThreads: [workThread] } as DirectoryMessage
      land()
    }
    list(held)
    expect([...host.querySelectorAll('section')].findIndex((row) => row.textContent!.includes('Performance'))).toBe(2)
    expect(rowOf('Performance').textContent).toContain('0/0')
    const label = () => rowOf('Performance').querySelector('native-pressable')!.getAttribute('data-props')
    expect(label()).not.toContain('needs you')
    list({ ...held, stuckAt: START })
    expect(label()).toContain('needs you')
    press('Performance')
    expect(workspace.did).toEqual(['open work'])
    list({ ...held, state: 'settled', settledAt: START })
    expect(host.textContent).not.toContain('0/0')
  })
})

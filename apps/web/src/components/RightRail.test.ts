import { describe, expect, it } from 'vitest'
import { Files01Icon, Folder01Icon, PaintBoardIcon } from '@hugeicons/core-free-icons'
import { HOME_PROJECT_ID, type Chat } from '@manor/contracts'
import { chatRailItems, offersDesignPanel, offersSideChat } from './RightRail'

const options = { phone: false, singleChat: true, hasProject: true, canBrowseFiles: true, hasVault: true, hasBrowser: true, hasRoster: true, hasRepo: true }
const chat = { kind: 'group' } as Chat
const ids = (projectThread: boolean) => chatRailItems(chat, { ...options, projectThread }).map((item) => item.id)

describe('chatRailItems', () => {
  it('keeps no Session, Side chat or Knowledge door in a project thread', () => {
    expect(ids(true)).toEqual(['files', 'browser', 'memory'])
  })
  it('leaves Context to the project sidebar where it fits', () => {
    expect(chatRailItems(chat, { ...options, projectThread: true, sidebar: true }).map((item) => item.id)).toEqual(['files', 'browser'])
  })
  it('keeps every door in a plain Single chat', () => {
    expect(ids(false)).toEqual(['agents', 'side', 'files', 'knowledge', 'browser'])
  })
  it('draws Files as a folder and Context as pages', () => {
    const icon = (kind: Chat['kind'], id: string) => chatRailItems({ kind } as Chat, { ...options, projectThread: true }).find((item) => item.id === id)?.icon
    expect(icon('group', 'files')).toBe(Folder01Icon)
    expect(icon('group', 'memory')).toBe(Files01Icon)
  })
  describe('the Session panel door for subagents', () => {
    const bare = { ...options, hasProject: false, canBrowseFiles: false, hasVault: false, hasBrowser: false, hasRoster: false, hasRepo: false }
    const doors = (extra: Partial<Parameters<typeof chatRailItems>[1]>) => chatRailItems(chat, { ...bare, ...extra })
    it('is absent from a No project Single Session without subagents', () => {
      expect(doors({}).map((item) => item.id)).not.toContain('agents')
    })
    it('opens a panel of only Agents for a No project Single Session with subagents', () => {
      const agents = doors({ hasHelpers: true }).filter((item) => item.id === 'agents')
      expect(agents).toHaveLength(1)
      expect(agents[0]?.busy).toBeUndefined()
    })
    it('dots the door while a subagent runs', () => {
      expect(doors({ hasHelpers: true, helpersRunning: true }).find((item) => item.id === 'agents')?.busy).toBe(true)
    })
    it('keeps the one Session door in a room Session with a repo, dotted while one runs', () => {
      const items = doors({ roomSession: true, hasRepo: true, hasHelpers: true, helpersRunning: true })
      expect(items).toEqual([expect.objectContaining({ id: 'agents', label: 'Session', busy: true })])
    })
  })
  describe('the Simulator door', () => {
    const has = (kind: Chat['kind'], extra: Partial<Parameters<typeof chatRailItems>[1]> = {}) =>
      chatRailItems({ kind } as Chat, { ...options, hasSimulator: true, ...extra }).some((item) => item.id === 'simulator')
    it('sits in a standalone Session and in a Session its project thread started', () => {
      expect(has('project')).toBe(true)
      expect(has('project', { roomSession: true, hasRepo: false })).toBe(true)
    })
    it('is absent from the project thread, a DM, the phone and other chat kinds', () => {
      expect(has('project', { projectThread: true })).toBe(false)
      expect(has('dm')).toBe(false)
      expect(has('project', { phone: true })).toBe(false)
      expect(has('group')).toBe(false)
    })
    it('is absent everywhere while the Settings toggle is off', () => {
      expect(has('project', { hasSimulator: false })).toBe(false)
      expect(has('project', { roomSession: true, hasSimulator: false })).toBe(false)
    })
  })
  describe('the Design door', () => {
    const doors = (kind: Chat['kind'], extra: Partial<Parameters<typeof chatRailItems>[1]> = {}, routineId: string | null = null, projectId: string | null = 'p1') =>
      chatRailItems({ kind, routineId, projectId } as Chat, { ...options, hasSimulator: true, ...extra }).map((item) => item.id)
    it('is always in a direct message, before any frame is drawn', () => {
      expect(doors('dm')).toContain('canvas')
    })
    it('sits between Browser and Simulator in a standalone Session with No project', () => {
      expect(doors('project', { hasProject: false }, null, null)).toEqual(['agents', 'side', 'files', 'knowledge', 'browser', 'canvas', 'simulator'])
      expect(doors('project', {}, null, HOME_PROJECT_ID)).toContain('canvas')
    })
    it('sits in a standalone Session that carries a project chip', () => {
      expect(doors('project', { hasProject: true })).toContain('canvas')
    })
    it('is absent only from a Session its project thread started', () => {
      expect(doors('project', { hasProject: true, roomSession: true })).toEqual(['agents', 'simulator'])
    })
    it('is the same question where the panel opens on its own', () => {
      const session = { kind: 'project', routineId: null, projectId: 'p1' } as Chat
      expect(offersDesignPanel(session, false)).toBe(true)
      expect(offersDesignPanel(session, true)).toBe(false)
    })
    it('sits after Browser in a project thread', () => {
      expect(doors('project', { projectThread: true, hasProject: true })).toEqual(['files', 'browser', 'canvas', 'memory'])
    })
    it('is labelled Design and drawn as a paint board', () => {
      const door = chatRailItems({ kind: 'dm', routineId: null } as Chat, options).find((item) => item.id === 'canvas')
      expect(door).toEqual(expect.objectContaining({ label: 'Design', icon: PaintBoardIcon }))
    })
    it('is never in a routine run, a group or on the phone', () => {
      expect(doors('project', {}, 'routine')).not.toContain('canvas')
      expect(doors('group')).not.toContain('canvas')
      expect(doors('dm', { phone: true })).not.toContain('canvas')
      expect(doors('project', { phone: true })).not.toContain('canvas')
    })
  })
  describe('offersSideChat', () => {
    const offers = (kind: Chat['kind'], extra: Partial<Parameters<typeof chatRailItems>[1]> = {}) =>
      offersSideChat(chatRailItems({ kind } as Chat, { ...options, ...extra }))
    it('is true for a group and a No project Session', () => {
      expect(offers('group')).toBe(true)
      expect(offers('group', { hasProject: false, canBrowseFiles: false, hasRepo: false })).toBe(true)
    })
    it('is false in a DM, whatever else its rail offers', () => {
      expect(offers('dm')).toBe(false)
      expect(offers('dm', { hasProject: false, hasVault: false, hasBrowser: false })).toBe(false)
      expect(chatRailItems({ kind: 'dm' } as Chat, options).map((item) => item.id)).toEqual(['files', 'knowledge', 'browser', 'canvas', 'agent'])
    })
    it('gives a DM one door for its agent: memory and scheduled tasks are pages of Agent settings', () => {
      const dm = chatRailItems({ kind: 'dm' } as Chat, options).map((item) => item.label)
      expect(dm).toContain('Agent settings')
      expect(dm).not.toContain('Agent memory')
      expect(dm).not.toContain('Scheduled tasks')
      expect(chatRailItems({ kind: 'dm' } as Chat, { ...options, phone: true }).map((item) => item.id)).toEqual(['agent'])
    })
    it('is false in a project thread, a project Session, a pair chat and on the phone', () => {
      expect(offers('group', { projectThread: true })).toBe(false)
      expect(offers('group', { roomSession: true })).toBe(false)
      expect(offers('pair')).toBe(false)
      expect(offers('group', { phone: true })).toBe(false)
    })
  })
})

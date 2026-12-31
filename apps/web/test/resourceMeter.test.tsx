// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DEFAULT_HOUSE_SETTINGS, type BotConfig, type Chat, type ClientMessage, type HouseSettings, type MachineLoad, type MachineUser, type Project } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMark } from '../src/components/ChatMark'
import { ranked } from '../src/components/MachineBreakdownDialog'
import { ResourceMeter } from '../src/components/ResourceMeter'
import { AppearancePage } from '../src/components/settings/PersonalPages'
import { BREAKDOWN_MS, loadLevel, machineLoad } from '../src/machineLoad'
import { subscribeSettingsRequests } from '../src/settingsIntent'

const share = (percent: number, total: number) => ({ used: (total * percent) / 100, total, percent })
const load = (memory: number, cpu: number | null, high: boolean): MachineLoad => ({
  memory: share(memory, 16 * 2 ** 30), cpu, disk: share(50, 494e9), high,
})

describe('the resource meter', () => {
  let host: HTMLDivElement
  let root: Root
  const asked: ClientMessage[] = []
  const opened: string[] = []

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    asked.length = 0
    opened.length = 0
    machineLoad.setSender((message) => { asked.push(message); return true })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    machineLoad.setSender(null)
    vi.unstubAllGlobals()
  })

  const show = (always = false) => act(() => root.render(<ResourceMeter always={always} onOpenChat={(chatId) => opened.push(chatId)} chatMark={(chatId) => <i data-chat={chatId} />} />))
  const read = (next: MachineLoad) => act(() => machineLoad.receive(next))
  const meter = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
  const click = (target: Element) => act(() => (target as HTMLElement).click())
  const strokes = () => [...host.querySelectorAll('circle[stroke-dasharray]')].map((ring) => /stroke-\S+/.exec(ring.getAttribute('class') ?? '')?.[0])

  it('stays hidden until memory or CPU is high', () => {
    show()
    read(load(89, 40, false))
    expect(meter()).toBeNull()
    read(load(92, 40, true))
    expect(meter()?.getAttribute('aria-label')).toBe('Computer load, memory 92%, CPU 40%')
    read(load(80, 40, false))
    expect(meter()).toBeNull()
  })

  it('always shows when the setting says so', () => {
    read(load(40, null, false))
    show(true)
    expect(meter()?.getAttribute('aria-label')).toBe('Computer load, memory 40%, CPU not measured yet')
  })

  it('warns from 75 and is danger from 90', () => {
    expect([74, 75, 89, 90].map(loadLevel)).toEqual(['normal', 'warn', 'warn', 'high'])
    show(true)
    read(load(74, 75, false))
    expect(strokes()).toEqual(['stroke-muted', 'stroke-warn-fill'])
    read(load(90, 89, true))
    expect(strokes()).toEqual(['stroke-danger', 'stroke-warn-fill'])
  })

  it('opens the details, keeps them while the load drops, and leads to Storage', () => {
    const sections: string[] = []
    const stop = subscribeSettingsRequests((section) => sections.push(section))
    show()
    read(load(92, 40, true))
    click(meter()!)
    read(load(60, 40, false))
    const sheet = host.querySelector('[role="dialog"]')!
    expect(sheet.textContent).toContain('9.6 of 16 GB')
    expect(sheet.textContent).toContain('247 of 494 GB')
    click([...sheet.querySelectorAll('button')].find((row) => row.textContent?.startsWith('Disk') === true)!)
    expect(sections).toEqual(['storage'])
    stop()
  })

  it('shows what uses the computer while its details are open, and opens a Session from there', () => {
    vi.useFakeTimers()
    const breakdowns = () => asked.filter((message) => message.type === 'get_machine_breakdown').length
    const button = (text: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.startsWith(text) === true)!
    const names = () => [...document.querySelectorAll('section[aria-label="Sessions and chats"] button[title^="Open"]')].map((row) => row.textContent)
    show()
    read(load(92, 40, true))
    click(meter()!)
    expect(breakdowns()).toBe(0)
    click(button('Memory and CPU details'))
    expect(breakdowns()).toBe(1)
    // The meter goes away with the load, the open details do not.
    read(load(60, 40, false))
    act(() => machineLoad.receiveBreakdown({ users: [
      { chatId: 'b', name: 'Write the plan', memory: 200 * 2 ** 20, cpu: 12 },
      { chatId: 'a', name: 'Fix the login', memory: 3 * 2 ** 30, cpu: 0.4 },
      { chatId: null, name: 'Figma', iconSrc: '/media/app-icon/1', memory: 2 ** 30, cpu: 0 },
      { chatId: null, name: 'macOS', memory: 1, cpu: 0 },
    ] }))
    expect(document.querySelectorAll('button[title="Open Fix the login"] [data-chat="a"]')).toHaveLength(1)
    // An app wears its own icon, and a glyph once that does not load.
    const icons = () => [...document.querySelectorAll('section[aria-label="Apps"] img')].map((image) => image.getAttribute('src'))
    expect(icons()).toEqual(['/media/app-icon/1'])
    const glyphs = () => document.querySelectorAll('section[aria-label="Apps"] svg').length
    expect(glyphs()).toBe(1)
    act(() => { document.querySelector('section[aria-label="Apps"] img')!.dispatchEvent(new Event('error')) })
    expect([icons().length, glyphs()]).toEqual([0, 2])
    expect(names()).toEqual(['Fix the login3.0 GB<1%', 'Write the plan200 MB12%'])
    click(button('CPU'))
    expect(names()[0]).toBe('Write the plan200 MB12%')
    act(() => { vi.advanceTimersByTime(BREAKDOWN_MS) })
    expect(breakdowns()).toBe(2)
    // Refresh asks at once, and not again before that reading is in.
    const refresh = document.querySelector('button[aria-label="Refresh"]')!
    click(refresh)
    click(refresh)
    expect([breakdowns(), refresh.getAttribute('aria-disabled')]).toEqual([3, 'true'])
    act(() => machineLoad.receiveBreakdown({ users: null }))
    expect(refresh.getAttribute('aria-disabled')).toBe('false')
    act(() => machineLoad.receiveBreakdown({ users: [{ chatId: 'b', name: 'Write the plan', memory: 1, cpu: 12 }] }))
    click(button('Write the plan'))
    expect(opened).toEqual(['b'])
    expect(document.querySelector('section[aria-label="Apps"]')).toBeNull()
    act(() => { vi.advanceTimersByTime(3 * BREAKDOWN_MS) })
    expect(breakdowns()).toBe(3)
    vi.useRealTimers()
  })

  it('marks a chat with its project icon, else with the faces in it', () => {
    const project = { id: 'p', name: 'Site', icon: 'folder', color: '#8a8f98', repoIconSrc: '/media/project-icon/1' } as unknown as Project
    const bot = { id: 'b', name: 'Marlow', color: '#8a8f98', avatar: 'data:image/png;base64,AA==' } as unknown as BotConfig
    const mark = (chat: object | undefined) => {
      act(() => root.render(<ChatMark chat={chat as Chat | undefined} projects={[project]} bots={[bot]} />))
      return host.querySelector('img')?.getAttribute('src') ?? (host.querySelector('svg') === null ? 'nothing' : 'glyph')
    }
    expect(mark({ kind: 'project', projectId: 'p', memberIds: [] })).toBe('/media/project-icon/1')
    expect(mark({ kind: 'dm', projectId: null, memberIds: ['b'] })).toBe('data:image/png;base64,AA==')
    expect(mark({ kind: 'project', projectId: null, memberIds: [] })).toBe('glyph')
    expect(mark(undefined)).toBe('glyph')
  })

  it('adds the small apps up in one line', () => {
    const app = (name: string, memory: number): MachineUser => ({ chatId: null, name, memory, cpu: 1 })
    const apps = [app('a', 1), app('b', 4), app('c', 3), app('d', 2)]
    expect(ranked(apps, 'memory', 2)).toEqual([app('b', 4), app('c', 3), { ...app('2 others', 3), cpu: 2, others: true }])
    expect(ranked(apps, 'memory', 3).map((user) => user.name)).toEqual(['b', 'c', 'd', 'a'])
  })

  it('asks the server only while it is mounted, and again on a new socket', () => {
    show()
    machineLoad.setSender((message) => { asked.push(message); return true })
    act(() => root.render(null))
    expect(asked).toEqual([true, true, false].map((on) => ({ type: 'watch_machine_load', on })))
  })

  it('has its switch in Appearance, off by default', () => {
    const saved: HouseSettings[] = []
    act(() => root.render(<AppearancePage choice="dark" onChange={() => {}} settings={DEFAULT_HOUSE_SETTINGS} onSaveSettings={(next) => saved.push(next)} />))
    const toggle = host.querySelector('[role="switch"][aria-label="Always show memory and CPU"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    click(toggle)
    expect(saved).toEqual([{ ...DEFAULT_HOUSE_SETTINGS, resourceMeterAlways: true }])
  })
})

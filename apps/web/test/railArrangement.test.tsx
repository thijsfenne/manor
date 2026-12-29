// @vitest-environment jsdom
import { act, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { BotConfig, RailSettings } from '@manor/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavRail, type RailPin } from '../src/components/NavRail'
import { SplitDragContext } from '../src/components/SplitDrag'
import { inSavedOrder, movedTo, visibleDoors } from '../src/railLayout'

const shipped: RailSettings = { doors: [], hidden: [], pins: [] }

describe('rail layout', () => {
  it('keeps the shipped order until something is saved, and puts new ids after a saved order', () => {
    expect(inSavedOrder([], ['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(inSavedOrder(['c', 'gone', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b'])
  })

  it('moves past the target downward and before it upward', () => {
    expect(movedTo([], ['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(movedTo([], ['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
    expect(movedTo(['x', 'b'], ['a', 'b'], 'a', 'gone')).toEqual(['x', 'b', 'a'])
  })

  it('gives a destination the host stopped offering its place back', () => {
    const doors = movedTo([], ['chats', 'work', 'mail', 'design'], 'design', 'chats')
    const rail = { ...shipped, doors }
    expect(visibleDoors(rail, ['chats', 'work', 'design'])).toEqual(['design', 'chats', 'work'])
    expect(visibleDoors(rail, ['chats', 'work', 'mail', 'design'])).toEqual(['design', 'chats', 'work', 'mail'])
  })

  it('always leaves one destination', () => {
    expect(visibleDoors({ ...shipped, hidden: ['a', 'b'] }, ['a', 'b'])).toEqual(['a'])
  })
})

describe('the rail', () => {
  let host: HTMLDivElement
  let root: Root
  let saved: RailSettings
  const onSelect = vi.fn()
  const onOpenPin = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onSelect.mockClear()
    onOpenPin.mockClear()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const pin = (id: string): RailPin => ({
    bot: { id, name: id, color: '#888888' } as unknown as BotConfig,
    unread: false, running: false, waiting: false, preview: '', fromUser: undefined, lastMessageAt: null,
  })

  function Rail({ initial, ids, ...extra }: { initial: RailSettings; ids: string[] } & Partial<ComponentProps<typeof NavRail>>) {
    const [rail, setRail] = useState(initial)
    saved = rail
    return (
      <NavRail
        destination="chats" hasVault={false} hasReminders={false} hasArtifacts={false} hasBrowser={false}
        botsAttention={null} routineAttention={false} sessionsAttention={null}
        pins={inSavedOrder(rail.pins, ids).map(pin)} stageBotId={null}
        providerUsage={[]} providerConnections={[]} usageActive={false}
        theme={{ choice: 'dark', set: () => {} }} profile={{ name: 'Sam', photo: '' }}
        rail={rail} onArrange={setRail}
        onSelect={onSelect} onOpenUsage={() => {}} onUsageOpened={() => {}} onOpenSettings={() => {}} onOpenPin={onOpenPin}
        {...extra}
      />
    )
  }
  const show = (initial = shipped, ids: string[] = [], extra: Partial<ComponentProps<typeof NavRail>> & { key?: string } = {}) =>
    act(() => root.render(<Rail initial={initial} ids={ids} {...extra} />))

  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('nav button')]
  const button = (name: string) => buttons().find((each) => each.getAttribute('aria-label') === name)!
  const doors = () => buttons().map((each) => each.title).filter((title) => title.includes('(⌘'))
  const item = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((each) => each.textContent === name)!
  const menuOn = (target: Element) => act(() => void target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const press = (key: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, cancelable: true })))
  const pointer = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
  const drag = (target: Element, dx: number, dy: number, release = true) => {
    act(() => void target.dispatchEvent(pointer('pointerdown', 20, 100)))
    act(() => void window.dispatchEvent(pointer('pointermove', 20 + dx, 100 + dy)))
    if (release) act(() => {
      window.dispatchEvent(pointer('pointerup', 20 + dx, 100 + dy))
      target.dispatchEvent(pointer('click', 20 + dx, 100 + dy))
    })
  }

  it('numbers the visible destinations only, on screen and on the keyboard', () => {
    show({ ...shipped, doors: ['plugins', 'design', 'chats', 'work', 'routines'], hidden: ['chats'] })
    expect(doors()).toEqual(['Plugins (⌘1)', 'Design (⌘2)', 'Sessions (⌘3)', 'Scheduled tasks (⌘4)'])
    press('3')
    expect(onSelect).toHaveBeenCalledWith('work')
    onSelect.mockClear()
    press('5')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('leaves the phone drawer in the shipped order', () => {
    show({ ...shipped, doors: ['plugins'], hidden: ['chats'] }, [], { mobile: true })
    expect(doors()[0]).toBe('Bots (⌘1)')
    expect(doors().at(-1)).toBe('Plugins (⌘4)')
  })

  it('hides from an icon and brings back from the list, never the last one', () => {
    show()
    menuOn(button('Design'))
    act(() => item('Hide Design').click())
    expect(doors()).toEqual(['Bots (⌘1)', 'Sessions (⌘2)', 'Scheduled tasks (⌘3)', 'Plugins (⌘4)'])

    menuOn(button('Bots'))
    act(() => item('Show or hide destinations…').click())
    expect(item('Design').getAttribute('aria-checked')).toBe('false')
    act(() => item('Design').click())
    expect(doors()[2]).toBe('Design (⌘3)')

    show(shipped)
    menuOn(host.querySelector('nav')!)
    for (const label of ['Bots', 'Sessions', 'Design', 'Scheduled tasks']) {
      if (item(label).getAttribute('aria-checked') === 'true') act(() => item(label).click())
    }
    expect(item('Plugins').disabled).toBe(true)
  })

  it('has three dots while something is hidden, whose menu stays open and closes on a second press', () => {
    const dots = () => buttons().find((each) => each.title === 'Show or hide destinations')
    show()
    expect(dots()).toBeUndefined()
    show({ ...shipped, hidden: ['design'] }, [], { key: 'hidden' })
    const pressDots = () => act(() => {
      dots()!.dispatchEvent(pointer('pointerdown', 20, 100))
      dots()!.click()
    })
    pressDots()
    expect(dots()!.getAttribute('aria-expanded')).toBe('true')
    pressDots()
    expect(document.querySelector('[role="menu"]')).toBeNull()

    pressDots()
    act(() => item('Plugins').click())
    act(() => item('Plugins').click())
    act(() => item('Design').click())
    expect(dots()).toBeUndefined()
    expect(item('Design').getAttribute('aria-checked')).toBe('true')
    expect(saved.hidden).toEqual([])
    // The phone drawer shows every door, so it has nothing to bring back.
    show({ ...shipped, hidden: ['design'] }, [], { key: 'phone', mobile: true })
    expect(dots()).toBeUndefined()
  })

  it('puts the loudest dot of what is hidden on the three dots, and each its own in the menu', () => {
    const dots = () => buttons().find((each) => each.title === 'Show or hide destinations')!
    const calls = { hasMail: true, mailAttention: true, sessionsAttention: 'waiting', routineAttention: true } as const
    show({ ...shipped, hidden: ['mail', 'design'] }, [], calls)
    expect(dots().getAttribute('aria-label')).toBe('Show or hide destinations. Mail, unread mail')
    expect(dots().querySelector('.bg-primary')).not.toBeNull()
    act(() => dots().click())
    expect(item('Mail').getAttribute('aria-label')).toBe('Mail, unread mail')
    expect(item('Sessions').querySelector('.bg-warn-fill')).not.toBeNull()
    expect(item('Design').getAttribute('aria-label')).toBeNull()

    act(() => item('Sessions').click())
    expect(dots().querySelector('.bg-warn-fill')).not.toBeNull()
    act(() => item('Sessions').click())
    act(() => item('Mail').click())
    expect(dots().getAttribute('aria-label')).toBe('Show or hide destinations')
  })

  it('moves from the keyboard and keeps the focus on the moved icon', () => {
    show()
    const sessions = button('Sessions')
    act(() => void sessions.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
    act(() => item('Move up').click())
    expect(doors().slice(0, 2)).toEqual(['Sessions (⌘1)', 'Bots (⌘2)'])
    expect(document.activeElement).toBe(button('Sessions'))
    // Now the first icon, whose Move up is off: the menu still takes the focus.
    act(() => void sessions.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
    expect(document.activeElement).toBe(item('Move down'))
  })

  it('reorders by drag without opening what was dragged, and a plain click still opens', () => {
    show()
    drag(button('Bots'), 0, 82)
    expect(doors().slice(0, 3)).toEqual(['Sessions (⌘1)', 'Design (⌘2)', 'Bots (⌘3)'])
    expect(onSelect).not.toHaveBeenCalled()
    expect(button('Bots').style.transform).toBe('')
    drag(button('Design'), 1, 1)
    expect(onSelect).toHaveBeenCalledWith('design')
  })

  it('leaves the order alone when Escape ends the drag', () => {
    show()
    drag(button('Bots'), 0, 82, false)
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    act(() => void window.dispatchEvent(pointer('pointerup', 20, 182)))
    expect(saved).toEqual(shipped)
  })

  it('reorders pinned bots on the rail and leaves a drop off the rail to the split', () => {
    const grab = vi.fn()
    act(() => root.render(<SplitDragContext.Provider value={grab}><Rail initial={shipped} ids={['iris', 'sage', 'wren']} /></SplitDragContext.Provider>))
    host.querySelector('nav')!.getBoundingClientRect = () => ({ left: 0, right: 46 }) as DOMRect
    drag(button('wren'), 300, -80)
    expect(saved.pins).toEqual([])
    expect(grab).toHaveBeenCalledTimes(1)
    drag(button('wren'), 0, -80)
    expect(saved.pins).toEqual(['wren', 'iris', 'sage'])
    expect(saved.doors).toEqual([])
    expect(onOpenPin).not.toHaveBeenCalled()
  })
})

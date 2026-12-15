import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { AnimatePresence } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from '../src/components/ui/Dialog'
import { Popover } from '../src/components/ui/Popover'
import { Select } from '../src/components/ui/Select'

vi.mock('react-dom', async (original) => ({ ...await original<typeof import('react-dom')>(), createPortal: (child: unknown) => child }))
vi.mock('../src/components/ui/usePopupPlacement', () => ({
  usePopupPlacement: (args?: { open?: boolean }) => (args?.open === false ? null : { left: 0, top: 40, width: 200, maxHeight: 288 }),
}))
let tree: ReactTestRenderer | undefined
beforeEach(() => {
  vi.stubGlobal('document', { body: {}, activeElement: null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('HTMLElement', class {})
})
afterEach(() => { act(() => tree?.unmount()); tree = undefined; vi.unstubAllGlobals() })
const visible = () => !!tree!.root.findByType(AnimatePresence).props.children

describe('DOM popup presentation', () => {
  it('opens immediately and focuses once, without refocusing on new callback identities', () => {
    const first = vi.fn(), next = vi.fn()
    act(() => { tree = create(<Popover open onReady={first}>Menu</Popover>) })
    expect(visible()).toBe(true)
    expect(first).toHaveBeenCalledOnce()
    act(() => tree!.update(<Popover open onReady={next}>Updated menu</Popover>))
    expect(next).not.toHaveBeenCalled()
    act(() => tree!.update(<Popover open={false}>Menu</Popover>))
    expect(visible()).toBe(false)
  })
  it('opens presets immediately and retains keyboard selection and focus return', () => {
    const onChange = vi.fn(), focus = vi.fn()
    act(() => { tree = create(<Select label="Preset" value="desktop" options={[{ value: 'desktop', label: 'Desktop' }, { value: 'mobile', label: 'Mobile' }]} onChange={onChange} />, {
      createNodeMock: (element) => element.props.role === 'combobox' ? { focus } : null,
    }) })
    const trigger = () => tree!.root.findByProps({ role: 'combobox' })
    act(() => trigger().props.onClick())
    expect(visible()).toBe(true)
    act(() => trigger().props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() }))
    act(() => trigger().props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() }))
    expect(onChange).toHaveBeenCalledWith('mobile')
    expect(focus).toHaveBeenCalled()
    expect(visible()).toBe(false)
  })

  it('closes an open Select inside a Dialog on Escape before closing the Dialog', () => {
    const press = (target: ReactTestInstance, key: string) => {
      let stopped = false
      const event = { key, preventDefault: () => {}, stopPropagation: () => { stopped = true } }
      for (let node: ReactTestInstance | null = target; node !== null && !stopped; node = node.parent) {
        const handler: unknown = node.props.onKeyDown
        if (typeof handler === 'function') act(() => handler(event))
      }
    }
    const onClose = vi.fn()
    act(() => {
      tree = create(
        <Dialog label="New task" onClose={onClose}>
          <Select label="Repeat" value="daily" options={[{ value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }]} onChange={() => {}} />
        </Dialog>,
      )
    })
    const trigger = tree!.root.findByProps({ role: 'combobox' })
    press(trigger, 'ArrowDown')
    expect(trigger.props['aria-expanded']).toBe(true)

    press(trigger, 'Escape')
    expect(trigger.props['aria-expanded']).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    press(trigger, 'Escape')
    expect(onClose).toHaveBeenCalledOnce()
  })
})

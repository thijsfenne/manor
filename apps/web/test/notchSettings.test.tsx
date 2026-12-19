import { DEFAULT_HOUSE_SETTINGS } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { NotchGroup } from '../src/components/settings/NotchSettings'

const host = vi.hoisted(() => ({ bridge: undefined as { available: () => Promise<boolean> } | undefined }))
vi.mock('../src/desktopBrowser', () => ({ desktopNotch: () => host.bridge }))

async function render(props: Partial<Parameters<typeof NotchGroup>[0]> = {}) {
  const onSaveSettings = vi.fn()
  let page!: ReactTestRenderer
  await act(async () => {
    page = create(<NotchGroup settings={DEFAULT_HOUSE_SETTINGS} onSaveSettings={onSaveSettings} {...props} />)
  })
  return { page, onSaveSettings }
}

beforeEach(() => { host.bridge = { available: async () => true } })

it('is off by default, saves the switch at once and restores it to off', async () => {
  const { page, onSaveSettings } = await render()
  const toggle = page.root.findByProps({ role: 'switch' })
  expect(toggle.props['aria-checked']).toBe(false)
  expect(toggle.props['aria-label']).toBe('Status in the notch')
  act(() => toggle.props.onClick())
  expect(onSaveSettings).toHaveBeenCalledWith({ ...DEFAULT_HOUSE_SETTINGS, notchStatus: true })

  await act(async () => page.update(<NotchGroup settings={{ ...DEFAULT_HOUSE_SETTINGS, notchStatus: true }} onSaveSettings={onSaveSettings} />))
  const restore = page.root.findAllByType('button').find((node) => node.children.includes('Restore defaults'))!
  act(() => restore.props.onClick())
  expect(onSaveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_HOUSE_SETTINGS, notchStatus: false })
})

it('shows nothing without a shell that carries the surface, or before the settings arrive', async () => {
  expect((await render({ settings: null })).page.toJSON()).toBeNull()
  host.bridge = { available: async () => false }
  expect((await render()).page.toJSON()).toBeNull()
  host.bridge = undefined
  expect((await render()).page.toJSON()).toBeNull()
})

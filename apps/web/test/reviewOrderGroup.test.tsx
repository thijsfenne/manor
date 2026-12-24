import { DEFAULT_SUBAGENT_POLICY, setAntigravityModels, type Reviewer } from '@manor/contracts'
import { setOffModels } from '@manor/client-runtime/runtime-choices'
import type { ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MenuRow } from '../src/components/RuntimeMenu'
import { ReviewOrderGroup } from '../src/components/settings/ReviewOrderGroup'

vi.mock('../src/components/ui/Popover', () => ({
  Popover: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div>{children}</div> : null,
}))
vi.mock('../src/components/ui/useDismiss', () => ({ useDismiss: () => {} }))

const NEON = 'antigravity:gemini-4-neon'
const OFF = 'antigravity:gemini-4-hydrogen'

beforeEach(() => {
  setAntigravityModels([
    { value: NEON, label: 'Gemini Neon', efforts: ['low', 'high'] },
    { value: OFF, label: 'Gemini Hydrogen', efforts: ['low', 'medium', 'high'] },
  ])
  setOffModels([OFF])
})
afterEach(() => {
  setAntigravityModels([])
  setOffModels([])
})

const render = (reviewers: Reviewer[], onChange = vi.fn()) => {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(
      <ReviewOrderGroup policy={{ ...DEFAULT_SUBAGENT_POLICY, models: [...DEFAULT_SUBAGENT_POLICY.models, NEON], reviewers }} off={[OFF]} onChange={onChange} />,
    )
  })
  act(() => tree.root.find((node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu').props.onClick())
  return { tree, onChange }
}
// Blank rows only hold the menu's height.
const rows = (tree: ReactTestRenderer) => tree.root.findAllByType(MenuRow).map((row) => row.props.label).filter((label: string) => label.trim() !== '')

it('offers the Antigravity models the account lists and that are on', () => {
  const { tree, onChange } = render([{ model: 'claude-opus-5-5', effort: 'medium' }])
  act(() => tree.root.findByProps({ role: 'radio', 'aria-label': 'Antigravity' }).props.onClick())
  expect(rows(tree)).toEqual(['Gemini Neon'])
  act(() => tree.root.findAllByType(MenuRow)[0]!.props.onSelect())
  // Medium is no level of this model.
  const [[picked]] = onChange.mock.calls as [[Reviewer[]]]
  expect(picked).toHaveLength(1)
  expect(picked[0]!.model).toBe(NEON)
  expect(['low', 'high']).toContain(picked[0]!.effort)
  act(() => tree.unmount())
})

it('offers a chosen Antigravity reviewer only the levels its model takes', () => {
  const { tree, onChange } = render([{ model: NEON, effort: 'high' }])
  const slider = tree.root.findByProps({ type: 'range' })
  expect(Number(slider.props.max) - Number(slider.props.min)).toBe(1)
  act(() => slider.props.onChange({ currentTarget: { value: String(slider.props.min) } }))
  expect(onChange).toHaveBeenCalledWith([{ model: NEON, effort: 'low' }])
  act(() => tree.unmount())
})

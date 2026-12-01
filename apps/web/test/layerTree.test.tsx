// @vitest-environment jsdom
import { importHtml } from '@manor/canvas'
import type { ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { LayerTree } from '../src/canvas/editor/LayerTree'

let view: ReactTestRenderer | undefined
afterEach(() => {
  act(() => view?.unmount())
  view = undefined
})

let next = 0
const load = (html: string) => importHtml(html, { newId: () => `l${next++}` }).tree
const cv = load('<div data-name="Page"><h1>Heading</h1><div><span>Role</span><img src="data:image/png;base64,AA=="></div></div>')
const other = load('<p>Second</p>')
const frames = [{ id: 'f1', title: 'First frame', tree: cv }, { id: 'f2', title: 'Second frame', tree: other }]

function render(extra: Partial<ComponentProps<typeof LayerTree>> = {}) {
  const props = {
    frames, activeId: 'f1', selection: [], frameSelected: false, hovered: null,
    onSelect: vi.fn(), onSelectFrame: vi.fn(), onHover: vi.fn(), onRenameFrame: vi.fn(), onRenameLayer: vi.fn(), onToggle: vi.fn(), onDrop: vi.fn(),
    ...extra,
  }
  act(() => {
    view = create(<LayerTree {...props} />)
  })
  return props
}
const rows = () => view!.root.findAll((node) => node.props.role === 'treeitem')
const titles = () => rows().map((row) => `${row.props['aria-level']}:${row.props['aria-label']}`)
const row = (label: string) => rows().find((each) => each.props['aria-label'] === label)!

it('puts every frame on top with its layers inside, and shows an element of words as one text row', () => {
  render()
  // The heading holds only words, so its text layer gets no row of its own.
  expect(titles()).toEqual(['1:First frame', '2:Page', '3:Heading', '3:Box', '1:Second frame', '2:Second'])
})

it('selects a frame from its row, and a layer of another frame together with that frame', () => {
  const props = render()
  act(() => row('Second frame').props.onClick({ shiftKey: false, metaKey: false, ctrlKey: false }))
  expect(props.onSelectFrame).toHaveBeenCalledWith('f2')
  act(() => row('Second').props.onClick({ shiftKey: false, metaKey: false, ctrlKey: false }))
  expect(props.onSelect).toHaveBeenCalledWith('f2', [other.roots[0]])
})

it('marks the selected frame row', () => {
  render({ frameSelected: true })
  expect(row('First frame').props['aria-selected']).toBe(true)
  expect(row('Second frame').props['aria-selected']).toBe(false)
})

it('renames a layer or a frame on a double click, and keeps the old name on Escape', () => {
  const props = render()
  act(() => row('Page').props.onDoubleClick())
  const field = () => view!.root.find((node) => node.type === 'input')
  act(() => field().props.onKeyDown({ key: 'Enter', stopPropagation: () => {}, currentTarget: { value: 'Header' } }))
  expect(props.onRenameLayer).toHaveBeenCalledWith('f1', cv.roots[0], 'Header')

  act(() => row('First frame').props.onDoubleClick())
  act(() => field().props.onKeyDown({ key: 'Escape', stopPropagation: () => {}, currentTarget: { value: 'Ignored' } }))
  expect(props.onRenameFrame).not.toHaveBeenCalled()
  expect(view!.root.findAll((node) => node.type === 'input')).toHaveLength(0)
})

it('leaves a layer unnamed when its field is left untouched, and starts a frame field at the stored limit', () => {
  const props = render()
  act(() => row('Heading').props.onDoubleClick())
  const field = () => view!.root.find((node) => node.type === 'input')
  expect(field().props.defaultValue).toBe('Heading')
  act(() => field().props.onBlur({ currentTarget: { value: 'Heading' } }))
  expect(props.onRenameLayer).not.toHaveBeenCalled()

  act(() => row('First frame').props.onDoubleClick())
  expect(field().props.maxLength).toBe(80)
})

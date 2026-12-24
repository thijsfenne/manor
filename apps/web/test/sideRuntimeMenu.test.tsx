import { SIDE_CHAT_DEFAULTS, setAntigravityModels, type Effort } from '@manor/contracts'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MenuRow } from '../src/components/RuntimeMenu'
import { SideRuntimeMenu } from '../src/components/SideRuntimeMenu'

vi.mock('../src/components/ui/Popover', () => ({
  Popover: ({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) =>
    open ? <div className={className}>{children}</div> : null,
}))
vi.mock('../src/components/ui/useDismiss', () => ({ useDismiss: () => {} }))

const pickRow = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAllByType(MenuRow).find((row) => row.props.label === label)!.props.onSelect()

describe('the menu in the composer', () => {
  const render = (disabled: boolean) =>
    renderToStaticMarkup(
      <SideRuntimeMenu
        model={SIDE_CHAT_DEFAULTS.model}
        effort={SIDE_CHAT_DEFAULTS.effort}
        disabled={disabled}
        onChange={() => {}}
      />,
    )

  it('says what the panel runs on without being opened', () => {
    const html = render(false)

    // Two spans, not one string: the model reads in text colour, the level muted.
    expect(html).toContain('>Sonnet 5.5<')
    expect(html).toContain('>Medium<')
    expect(html).not.toContain('Sonnet 5.5, Medium')
    expect(html).toContain('aria-haspopup="menu"')
    // Closed: the rows themselves need a press, which this suite has no DOM for.
    expect(html).not.toContain('Reasoning')
  })

  it('cannot be used while there is nothing to write a pick to', () => {
    expect(render(true)).toContain('disabled=""')
    expect(render(false)).not.toContain('disabled=""')
  })

  it('uses the shared split picker without speed, an explanatory footer or Antigravity', () => {
    setAntigravityModels([{ value: 'antigravity:pro', label: 'Gemini Pro', efforts: ['high'] }])
    onTestFinished(() => setAntigravityModels([]))
    const onChange = vi.fn()
    let tree!: ReactTestRenderer
    act(() => {
      tree = create(
        <SideRuntimeMenu
          model={SIDE_CHAT_DEFAULTS.model}
          effort={SIDE_CHAT_DEFAULTS.effort}
          disabled={false}
          onChange={onChange}
        />,
      )
    })
    const trigger = tree.root.find((node) =>
      node.type === 'button' && node.props.title === 'Provider, model and reasoning for this side chat',
    )
    act(() => trigger.props.onClick())

    expect(tree.root.findAllByProps({ role: 'radio' }).map((row) => row.props['aria-label'])).toEqual([
      'Claude Code, Default',
      'Codex',
      'Grok Build',
    ])
    expect(tree.root.find((node) => typeof node.props.className === 'string' && node.props.className.includes('w-[min(360px,calc(var(--side-width,396px)-36px),calc(100vw-48px))]'))).toBeDefined()
    expect(tree.root.findByProps({ type: 'range' }).props['aria-label']).toBe('Reasoning effort')
    expect(tree.root.findAllByProps({ 'aria-label': 'Fast mode' })).toHaveLength(0)
    expect(tree.root.findAll((node) => node.type === 'p' && node.children.some((child) => typeof child === 'string' && child.includes('This panel only')))).toHaveLength(0)
    act(() => tree.root.findByProps({ 'aria-label': 'Codex' }).props.onClick())
    expect(onChange).not.toHaveBeenCalled()
    act(() => pickRow(tree, 'GPT-6 Luna'))
    expect(onChange).toHaveBeenCalledWith('gpt-6-luna', 'medium')
    act(() => tree.unmount())
  })

  it('returns to the effort it had on a provider', () => {
    const runtime = { model: 'claude-opus-5-5', effort: 'low' as Effort }
    const render = () => <SideRuntimeMenu {...runtime} disabled={false} onChange={(model, effort) => { Object.assign(runtime, { model, effort }) }} />
    let tree!: ReactTestRenderer
    act(() => { tree = create(render()) })
    const trigger = () => act(() => tree.root.find((node) => node.type === 'button' && node.props['aria-haspopup'] === 'menu').props.onClick())
    trigger()
    act(() => tree.root.findByProps({ 'aria-label': 'Codex' }).props.onClick())
    act(() => pickRow(tree, 'GPT-6 Luna'))
    act(() => tree.update(render()))
    act(() => tree.root.findByProps({ type: 'range' }).props.onChange({ currentTarget: { value: '4' } }))
    act(() => tree.update(render()))
    expect(runtime).toEqual({ model: 'gpt-6-luna', effort: 'max' })
    trigger()
    trigger()
    act(() => tree.root.findByProps({ 'aria-label': 'Claude Code, Default' }).props.onClick())
    act(() => pickRow(tree, 'Sonnet 5.5'))
    expect(runtime).toEqual({ model: 'claude-sonnet-5-5', effort: 'low' })
    act(() => tree.unmount())
  })

  it('keeps an unknown saved model readable', () => {
    const html = renderToStaticMarkup(
      <SideRuntimeMenu model="future-model" effort="high" disabled={false} onChange={() => {}} />,
    )
    expect(html).toContain('>future-model<')
    expect(html).toContain('>High<')
  })
})

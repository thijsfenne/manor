// @vitest-environment jsdom
import { StrictMode, type FunctionComponent } from 'react'
import { createRoot } from 'react-dom/client'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DialogBoundary, ShellBoundary, ViewBoundary, retryableLazy } from '../src/components/RecoveryBoundary'

let tree: ReactTestRenderer
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  if (tree) act(() => tree.unmount())
  vi.restoreAllMocks()
})

const buttonNamed = (text: string) =>
  tree.root.find((node: ReactTestInstance) => node.type === 'button' && node.children.includes(text))
const text = () => JSON.stringify(tree.toJSON())

const Loaded: FunctionComponent<{ label: string }> = ({ label }) => <p>{label}</p>

describe('view boundary', () => {
  it('shows a retry for a rejected lazy chunk and imports again on retry', async () => {
    const load = vi.fn<() => Promise<FunctionComponent<{ label: string }>>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValueOnce(Loaded)
    const View = retryableLazy(load)
    await act(async () => {
      tree = create(<ViewBoundary resetKey="usage" loading="Loading"><View label="Usage view" /></ViewBoundary>)
    })
    expect(text()).toContain('This view did not load.')

    await act(async () => buttonNamed('Try again').props.onClick())
    expect(load).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Usage view')
  })

  it('shows a retry for a render exception, recovers on retry, and resets when the view changes', () => {
    let broken = true
    const Flaky = () => {
      if (broken) throw new Error('render failed')
      return <p>Rendered</p>
    }
    act(() => { tree = create(<ViewBoundary resetKey="chat:a" loading={null}><Flaky /></ViewBoundary>) })
    expect(text()).toContain('This view did not load.')

    broken = false
    act(() => buttonNamed('Try again').props.onClick())
    expect(text()).toContain('Rendered')

    broken = true
    act(() => tree.update(<ViewBoundary resetKey="chat:a" loading={null}><Flaky key="again" /></ViewBoundary>))
    expect(text()).toContain('This view did not load.')
    broken = false
    act(() => tree.update(<ViewBoundary resetKey="chat:b" loading={null}><Flaky key="again" /></ViewBoundary>))
    expect(text()).toContain('Rendered')
  })

  it('does not loop under react-dom createRoot when a delayed lazy chunk rejects, and retries cleanly on click or reopen', async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const load = vi.fn<() => Promise<FunctionComponent<{ label: string }>>>()
      .mockImplementationOnce(async () => { await sleep(10); throw new Error('chunk failed') })
      .mockImplementationOnce(async () => { await sleep(5); return Loaded })
    const View = retryableLazy(load)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <StrictMode>
            <ViewBoundary resetKey="diff:a" loading="Loading"><View label="Diff panel" /></ViewBoundary>
          </StrictMode>,
        )
      })
      await act(async () => { await sleep(40) })
      expect(load).toHaveBeenCalledTimes(1)
      expect(host.textContent).toContain('This view did not load.')
      const retryButton = host.querySelector('button')
      expect(retryButton?.textContent).toBe('Try again')

      await act(async () => { retryButton?.click() })
      await act(async () => { await sleep(30) })
      expect(load).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('Diff panel')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('shows retry on two concurrent boundaries sharing a failing chunk and retries on dialog reopen', async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const sharedLoad = vi.fn<() => Promise<FunctionComponent<{ label: string }>>>()
      .mockImplementationOnce(async () => { await sleep(10); throw new Error('offline') })
      .mockResolvedValueOnce(Loaded)
    const Shared = retryableLazy(sharedLoad)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <>
            <ViewBoundary resetKey="left" loading="Loading"><Shared label="Left" /></ViewBoundary>
            <ViewBoundary resetKey="right" loading="Loading"><Shared label="Right" /></ViewBoundary>
          </>,
        )
      })
      await act(async () => { await sleep(40) })
      expect(sharedLoad).toHaveBeenCalledTimes(1)
      expect(host.querySelectorAll('button')).toHaveLength(2)

      // Closing and remounting a DialogBoundary starts a fresh attempt without clicking Try again.
      await act(async () => { root.render(null) })
      await act(async () => {
        root.render(<DialogBoundary onClose={() => {}}><Shared label="Reopened" /></DialogBoundary>)
      })
      await act(async () => { await sleep(20) })
      expect(sharedLoad).toHaveBeenCalledTimes(2)
      expect(host.textContent).toContain('Reopened')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})

describe('shell boundary', () => {
  it('replaces a crashed app with a reload action', () => {
    const reload = vi.fn()
    vi.stubGlobal('window', { location: { reload } })
    const Crash = () => { throw new Error('boom') }
    act(() => { tree = create(<ShellBoundary><Crash /></ShellBoundary>) })
    expect(text()).toContain('Manor ran into a problem.')
    buttonNamed('Reload').props.onClick()
    expect(reload).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })
})

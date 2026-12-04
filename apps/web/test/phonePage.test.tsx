import type { AgentConfig, PhoneAccess } from '@manor/contracts'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { PhonePage } from '../src/components/settings/PhonePage'

// The real Select portals its menu into document.body; this stand-in picks the last option.
vi.mock('../src/components/ui/Select', () => ({
  Select: ({ label, options, onChange }: { label: string; options: { value: string }[]; onChange: (value: string) => void }) => (
    <button aria-label={label} onClick={() => onChange(options.at(-1)!.value)} />
  ),
}))

// The page asks again whenever the window comes back to the front.
vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined })

const ACCESS: PhoneAccess = { tailscale: { state: 'checking' }, devices: [] }

function render(access: PhoneAccess | null, account?: { onForget: () => void }, more: { agents?: AgentConfig[]; onCreateLink?: () => boolean } = {}) {
  let page!: ReactTestRenderer
  act(() => {
    page = create(
      <PhonePage
        access={access}
        pairingLink={null}
        agents={more.agents ?? []}
        {...(account === undefined ? {} : { account })}
        notice={null}
        requestEvents={{ subscribe: () => () => {} }}
        onRequest={() => undefined}
        onSetServing={() => true}
        onCreateLink={more.onCreateLink ?? (() => true)}
        onRevoke={() => true}
        onDismissNotice={() => undefined}
      />,
    )
  })
  return page
}

const forgetButton = (page: ReactTestRenderer) =>
  page.root.findAllByType('button').find((node) => node.children.includes('Forget this Mac'))

it('offers Forget this Mac in a paired browser, before and after the Mac answers', () => {
  const onForget = vi.fn()
  expect(forgetButton(render(null, { onForget }))).toBeDefined()
  const page = render(ACCESS, { onForget })
  act(() => forgetButton(page)!.props.onClick())
  expect(onForget).toHaveBeenCalledTimes(1)
})

it('has no Forget this Mac where nobody signs in', () => {
  expect(forgetButton(render(null))).toBeUndefined()
  expect(forgetButton(render(ACCESS))).toBeUndefined()
})

it('makes a link limited to one agent, with who uses it, and names the limit on the paired device', () => {
  const agent = { id: 'agent-1', name: 'Juniper', placement: 'dm' } as unknown as AgentConfig
  const onCreateLink = vi.fn(() => true)
  const device = { id: 'device-1', name: 'Test phone', pairedAt: 0, lastSeenAt: null, connected: true, agentId: 'agent-1', personName: 'Guest Person' }
  const page = render({ tailscale: { state: 'ready', address: 'mac.example.ts.net', serving: true }, devices: [device] } as PhoneAccess, undefined, { agents: [agent], onCreateLink })
  act(() => page.root.findByProps({ 'aria-label': 'Limit to' }).props.onClick())
  act(() => page.root.findByProps({ 'aria-label': 'Who uses it' }).props.onChange({ target: { value: '  Guest Person ' } }))
  act(() => page.root.findAllByType('button').find((node) => node.children.includes('Make link'))!.props.onClick())
  expect(onCreateLink).toHaveBeenCalledWith(expect.any(String), { agentId: 'agent-1', personName: 'Guest Person' })
  expect(JSON.stringify(page.toJSON())).toContain('Guest Person, only with Juniper')
})

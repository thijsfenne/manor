import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  CheckoutRow,
  checkoutView,
  pickBranch,
  type CheckoutStatus,
} from '../src/components/CheckoutRow'
import { MenuRow } from '../src/components/RuntimeMenu'

const status = (partial: Partial<CheckoutStatus>): CheckoutStatus => ({
  type: 'checkout_status',
  chatId: 'chat',
  mode: 'current',
  branch: 'main',
  dirty: false,
  gitRoots: ['/Users/sam/Manor'],
  branches: [],
  ...partial,
})

describe('what the row reads', () => {
  it('names the shared checkout and its branch', () => {
    const planned = checkoutView({ mode: 'current', branch: 'main' }, null)

    expect(planned.label).toBe('Current checkout')
    expect(planned.branch).toBe('main')
  })

  it('names the branch a leftover still holds on the option that would resume it', () => {
    const view = checkoutView(
      { mode: 'current', branch: 'main' },
      status({ leftover: { branch: 'manor/ab12cd34', dirty: false } }),
    )

    expect(view.worktreeOption).toBe('New worktree, manor/ab12cd34')
  })

  it('keeps a null live branch, rather than filling it from the stored mapping', () => {
    const view = checkoutView(
      { mode: 'worktree', branch: 'manor/ab12cd34' },
      status({ mode: 'worktree', branch: null }),
    )

    expect(view.branch).toBeNull()
  })

  it('drops a status from before the switch whole, rather than merging half of it', () => {
    // The directory lands first and the fresh status a round trip later. Merging the
    // two would pair the new mode with the old branch for a frame, which is the one
    // thing this row may never do.
    const view = checkoutView(
      { mode: 'worktree', branch: 'manor/ab12cd34' },
      status({ mode: 'current', branch: 'main', leftover: { branch: 'old', dirty: true } }),
    )

    expect(view.branch).toBe('manor/ab12cd34')
  })

  it('offers a branch list only where a name cannot simply be typed', () => {
    const branches = [
      { name: 'main', available: false, reason: 'already checked out in Manor' },
      { name: 'manor/ab12cd34', available: true },
    ]
    const isolated = checkoutView(
      { mode: 'worktree', branch: 'manor/ab12cd34' },
      status({ mode: 'worktree', branch: 'manor/ab12cd34', branches }),
    )
    // The new-chat stage may name anything, so worktree-intent gets the field.
    expect(isolated.branchRows).toBeNull()
    expect(checkoutView({ mode: 'worktree', branch: null }, null).branchRows).toBeNull()
    expect(checkoutView({ mode: 'current', branch: 'main' }, status({ branches })).branchRows).toEqual(
      branches,
    )
  })

  it('falls back to the typed field rather than an empty menu', () => {
    // An older server sends no list at all. A menu with no rows is a dead end; the
    // field still works, and the server refuses a name it cannot honour.
    const view = checkoutView(
      { mode: 'current', branch: 'main' },
      status({ branches: [] }),
    )

    expect(view.branchRows).toBeNull()
  })

  it('reads as intent on the new-chat stage, where nothing is on disk to discard', () => {
    const view = checkoutView({ mode: 'worktree', branch: null }, null)

    expect(view.label).toBe('New worktree')
    expect(view.worktreeOption).toBe('New worktree')
    expect(view.branch).toBeNull()
  })
})

describe('the row on screen', () => {
  const render = (props: Partial<Parameters<typeof CheckoutRow>[0]>) =>
    renderToStaticMarkup(
      <CheckoutRow
        base={{ mode: 'current', branch: 'main' }}
        status={null}
        disabled={false}
        onChoose={() => {}}
        {...props}
      />,
    )

  it('gives current checkout a branch menu, not a dim label', () => {
    const html = render({
      status: status({
        branches: [
          { name: 'main', available: false, reason: 'already checked out in Manor' },
          { name: 'topic', available: true },
        ],
      }),
    })

    expect(html).toContain('Current checkout')
    expect(html).toContain('bg-composer-tray')
    expect(html).toContain('main')
    expect(html.match(/aria-haspopup/g)).toHaveLength(2)
  })

  it('says what the branch will be called before there is a worktree to name', () => {
    const html = render({ base: { mode: 'worktree', branch: null } })

    expect(html).toContain('New worktree')
    expect(html).toContain('New branch')
  })
})

describe('picking a branch', () => {
  it('returns to current checkout when the name is the linked folders’ own', () => {
    const home = { name: 'main', available: false, home: true, reason: 'already checked out in Manor' }
    const topic = { name: 'topic', available: true }
    const occupied = { name: 'other', available: false, reason: 'already checked out in another-app' }

    expect(pickBranch(home, { branch: 'topic' })).toEqual({ mode: 'current' })
    expect(pickBranch(home, { branch: 'main' })).toBe('stay')
    expect(pickBranch(topic, { branch: 'main' })).toEqual({ mode: 'worktree', branch: 'topic' })
    expect(pickBranch(occupied, { branch: 'topic' })).toBe('blocked')
  })
})

describe('a branch the menu may not offer', () => {
  it('is greyed with the reason next to it, rather than silently dropped', () => {
    // The branch list is inside a menu that opens on a press, so this is where the
    // greyed state can be read: same row component, one prop for why it is off.
    const html = renderToStaticMarkup(
      <MenuRow
        label="main"
        selected={false}
        isDefault={false}
        unavailable="already checked out in Manor"
        onSelect={() => {}}
      />,
    )

    expect(html).toContain('main')
    expect(html).toContain('already checked out in Manor')
    expect(html).toContain('aria-disabled="true"')
    expect(html).toContain('title="already checked out in Manor"')
  })
})

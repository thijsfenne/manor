// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ColorField } from '../src/canvas/editor/fields'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('shows each step of a picker drag at once and commits the colour the picker closes on', () => {
  const committed: string[] = []
  /** The inspector's loop: a preview shows as the field's value until a commit replaces it. */
  function Field() {
    const [stored, setStored] = useState('#dcdcdc')
    const [preview, setPreview] = useState<string | null>(null)
    return (
      <ColorField
        label="Fill"
        value={preview ?? stored}
        onPreview={setPreview}
        onCommit={(hex) => { committed.push(hex); setStored(hex); setPreview(null) }}
      />
    )
  }
  act(() => root.render(<Field />))
  const picker = host.querySelector<HTMLInputElement>('input[type="color"]')
  const swatch = picker?.parentElement
  if (!picker || !swatch) throw new Error('no picker')
  const send = (hex: string, type: 'input' | 'change') => act(() => {
    picker.value = hex
    picker.dispatchEvent(new Event(type, { bubbles: true }))
  })
  send('#e0a458', 'input')
  send('#d9534f', 'input')
  expect(swatch.style.background).toBe('rgb(217, 83, 79)')
  // The re-render during the drag left the picker where the user had it.
  expect(picker.value).toBe('#d9534f')
  expect(committed).toEqual([])
  send('#d9534f', 'change')
  expect(committed).toEqual(['#d9534f'])
})

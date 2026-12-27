// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRequest } from '../src/useRequest'
import { useWorkspace, type Manor } from '../src/useWorkspace'

/** A socket the test opens and drops by hand. */
class Socket {
  static OPEN = 1
  static all: Socket[] = []
  readyState = 0
  sent: { type: string; requestId?: string }[] = []
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  constructor() { Socket.all.push(this) }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.readyState = 3 }
  open() { this.readyState = 1; this.onopen?.() }
  drop() { this.readyState = 3; this.onclose?.() }
  hear(message: object) { this.onmessage?.({ data: JSON.stringify(message) }) }
}

let root: Root
let manor: Manor
let request: ReturnType<typeof useRequest>

function Probe() {
  manor = useWorkspace('ws://test')
  request = useRequest(manor.requestEvents)
  return null
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('WebSocket', Socket)
  Socket.all = []
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => Socket.all[0]!.open())
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('refuses a request whose connection dropped, instead of leaving it pending', async () => {
  const onNotice = vi.fn()
  await act(async () => { request.start(() => true, { onNotice }) })
  expect(request.pending).toBe(true)

  await act(async () => Socket.all[0]!.drop())

  expect(request.pending).toBe(false)
  expect(onNotice).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', text: expect.stringContaining('connection dropped') }))
})

it('lets go of a note save and a file save that were still out', async () => {
  await act(async () => {
    expect(manor.writeVaultFile('a.md', 'text', 'r1')).toBe(true)
    expect(manor.writeRepoFile('p1', 'a.ts', 'text', 'r1')).toBe(true)
    manor.createVaultFolder('new')
  })
  expect(manor.workspace.vault.write).toEqual({ path: 'a.md', result: null })
  expect(manor.workspace.repoFileWrites.p1).toEqual({ path: 'a.ts', result: null })

  await act(async () => Socket.all[0]!.drop())

  expect(manor.workspace.vault.write).toBeNull()
  expect(manor.workspace.repoFileWrites.p1).toBeUndefined()
  expect(manor.workspace.vault.folderWrite?.result?.status).toBe('rejected')
})

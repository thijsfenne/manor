import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localAccessFile, readLocalAccess, registerLocalAccessIpc } from './localAccess'

const host = vi.hoisted(() => ({ handler: (_event: unknown): unknown => undefined }))
vi.mock('electron', () => ({ ipcMain: { handle: (_channel: string, handler: typeof host.handler) => { host.handler = handler } } }))

const dirs: string[] = []
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('local access for the desktop shell', () => {
  it('looks in the data directory the server uses', () => {
    expect(localAccessFile({}, '/Users/someone')).toBe('/Users/someone/.manor/local-access-token')
    expect(localAccessFile({ MANOR_DATA_DIR: '/tmp/spike' }, '/Users/someone')).toBe('/tmp/spike/local-access-token')
  })

  it('returns the key, and null when the server wrote none', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-access-'))
    dirs.push(dir)
    const file = path.join(dir, 'local-access-token')

    await expect(readLocalAccess(file)).resolves.toBeNull()
    writeFileSync(file, 'the-key\n')
    await expect(readLocalAccess(file)).resolves.toBe('the-key')
    writeFileSync(file, '\n')
    await expect(readLocalAccess(file)).resolves.toBeNull()
  })

  it('hands the key to Manor\'s own windows only', async () => {
    vi.stubEnv('MANOR_DATA_DIR', path.join(os.tmpdir(), 'manor-access-none'))
    const window = (id: number, gone = false) => ({ isDestroyed: () => gone, webContents: { id } }) as never
    registerLocalAccessIpc(() => [window(1), null, window(2), window(3, true)])
    expect(host.handler({ sender: { id: 1 } })).toBeInstanceOf(Promise)
    expect(host.handler({ sender: { id: 2 } })).toBeInstanceOf(Promise)
    for (const id of [3, 4]) expect(() => host.handler({ sender: { id } })).toThrow('outside the Manor windows')
  })
})

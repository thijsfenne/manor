import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HouseSettings, ServerMessage, SystemInfo } from '@manor/contracts'
import { describe, expect, it, vi } from 'vitest'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { resolveVaultDir } from '../src/config.js'
import { memoryRoot, resolveMemoryTarget } from '../src/memoryTarget.js'
import type { Store } from '../src/store.js'
import { createSystemInfo, folderStates, pinState } from '../src/systemInfo.js'
import { roster, scratchFor } from './helpers.js'

describe('system info logs', () => {
  it('lists only the logs on disk and reveals nothing outside that list', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'manor-home-'))
    mkdirSync(path.join(home, 'Library', 'Logs'), { recursive: true })
    const serverLog = path.join(home, 'Library', 'Logs', 'manor.log')
    writeFileSync(serverLog, 'started\n', 'utf8')
    const open = vi.fn(async () => undefined)
    const manor = new ManorService({
      store: createMemoryStore({ agents: roster }), agents: () => roster, setAgents: () => {},
      mcpServers: () => [], setMcpServers: () => {}, resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }),
      ensureScratchDir: scratchFor, broadcast: () => {},
      externalFiles: { apps: ['finder'], open },
      systemInfo: createSystemInfo({ memoryDir: null, vaultDir: null, drivers: {}, home, envFile: '/Users/someone/.manor/.env' }),
    })
    const replies: ServerMessage[] = []
    const reply = (message: ServerMessage) => replies.push(message)

    await manor.handle({ type: 'get_system_info', requestId: 'info' }, reply)
    expect(replies.at(-1)).toMatchObject({
      type: 'system_info',
      info: { memory: { path: null }, logs: [{ label: 'Server log', path: serverLog }], envFile: '/Users/someone/.manor/.env' },
    })

    await manor.handle({ type: 'reveal_log', path: serverLog, requestId: 'listed' }, reply)
    expect(open).toHaveBeenCalledWith('finder', serverLog)
    expect(replies.at(-1)).toEqual({ type: 'ack', requestId: 'listed' })

    await manor.handle({ type: 'reveal_log', path: path.join(home, '.ssh', 'id_rsa'), requestId: 'other' }, reply)
    expect(open).toHaveBeenCalledTimes(1)
    expect(replies.at(-1)).toMatchObject({ type: 'notice', kind: 'error', text: 'That log is not one Manor lists.' })
  })

  it('refuses a folder path that is not absolute and shows a folder in Finder', async () => {
    const store = createMemoryStore({ agents: roster })
    const { manor, open } = await start(store, {})
    const replies: ServerMessage[] = []
    const reply = (message: ServerMessage) => replies.push(message)

    await manor.handle({ type: 'save_house_settings', settings: { ...await store.getHouseSettings(), memoryDir: 'Notes' }, requestId: 'bad' }, reply)
    expect(replies.at(-1)).toMatchObject({ type: 'notice', kind: 'error', text: 'Give the full path of a folder.' })
    expect((await store.getHouseSettings()).memoryDir).toBeNull()

    await manor.handle({ type: 'reveal_folder', folder: 'memory', requestId: 'shown' }, reply)
    expect(open).toHaveBeenCalledWith('finder', '/data/memory')
  })
})

const HOME = '/Users/someone'
const FILES = { checkout: '/repo/apps/server/.env', data: '/Users/someone/.manor/.env' }

/**
 * One start of the server as `main.ts` does it: the folders are resolved once from the
 * settings on disk, and Settings is told how they relate to the settings from then on.
 */
async function start(store: Store, variables: NodeJS.ProcessEnv) {
  const env = { MANOR_DATA_DIR: '/data', ...variables }
  const started = await store.getHouseSettings()
  const memory = memoryRoot(resolveMemoryTarget(env, HOME, started.memoryDir, started.memoryDirChosen)) ?? null
  const vault = resolveVaultDir(env, HOME, started.knowledgeDir, started.knowledgeDirChosen)
  const knowledge = vault.ok ? vault.dir : null
  const open = vi.fn(async () => undefined)
  const manor = new ManorService({
    store, agents: () => roster, setAgents: () => {},
    mcpServers: () => [], setMcpServers: () => {}, resolveDriver: () => createMockDriver({ deltaDelayMs: 0 }),
    ensureScratchDir: scratchFor, broadcast: () => {},
    externalFiles: { apps: ['finder'], open },
    systemInfo: createSystemInfo({
      memoryDir: memory, vaultDir: knowledge, drivers: {}, home: HOME,
      folders: async () => folderStates({
        env, home: HOME, started, saved: await store.getHouseSettings(),
        inUse: { memory, knowledge }, origin: () => undefined, files: FILES,
      }),
    }),
  })
  const folders = async () => {
    let info: SystemInfo | undefined
    await manor.handle({ type: 'get_system_info' }, (message) => { if (message.type === 'system_info') info = message.info })
    if (info === undefined) throw new Error('no system info')
    return { memory: info.memory, knowledge: info.vault }
  }
  const save = async (settings: Partial<HouseSettings>) =>
    manor.handle({ type: 'save_house_settings', settings: { ...await store.getHouseSettings(), ...settings } }, () => {})
  return { manor, open, folders, save }
}

describe('folder settings across starts', () => {
  it('lets a pick in Settings outrank the variable from the next start, for both folders', async () => {
    const store = createMemoryStore({ agents: roster })
    const variables = { MANOR_MEMORY_DIR: '/env/memory', MANOR_VAULT_DIR: '~/env-notes' }
    const first = await start(store, variables)
    expect(await first.folders()).toMatchObject({
      memory: { path: '/env/memory', pinned: true, pinnedIn: FILES.data, pending: null },
      knowledge: { path: '/Users/someone/env-notes', pinned: true, pending: null },
    })

    await first.save({ memoryDir: '/picked/memory', memoryDirChosen: true, knowledgeDir: '~/Picked', knowledgeDirChosen: true })
    // The running server keeps its folders; the pick waits for a start.
    expect(await first.folders()).toMatchObject({
      memory: { path: '/env/memory', pinned: true, pending: '/picked/memory' },
      knowledge: { path: '/Users/someone/env-notes', pinned: true, pending: '/Users/someone/Picked' },
    })

    const second = await start(store, variables)
    expect(await second.folders()).toMatchObject({
      memory: { path: '/picked/memory', pinned: false, pending: null },
      knowledge: { path: '/Users/someone/Picked', pinned: false, pending: null },
    })
    expect((await second.folders()).memory.pinnedIn).toBeUndefined()
  })

  it('moves nothing on an update: a path the variable shadowed stays shadowed', async () => {
    const store = createMemoryStore({ agents: roster })
    // Saved by a server from before a pick could win, so it carries no mark.
    await store.saveHouseSettings({ ...await store.getHouseSettings(), memoryDir: '/stale/memory', knowledgeDir: '/stale/notes' })
    const variables = { MANOR_MEMORY_DIR: '/env/memory', MANOR_VAULT_DIR: '/env/notes' }

    const { folders } = await start(store, variables)
    expect(await folders()).toMatchObject({
      memory: { path: '/env/memory', pinned: true, pending: null, startedWith: { dir: '/stale/memory', chosen: false } },
      knowledge: { path: '/env/notes', pinned: true, pending: null, startedWith: { dir: '/stale/notes', chosen: false } },
    })
    // Without a variable the same record keeps applying, as it did before the update.
    expect((await (await start(store, {})).folders()).memory).toMatchObject({ path: '/stale/memory', pinned: false, pending: null })
  })

  it('takes a pending move back to exactly what this start read, the variable included', async () => {
    const store = createMemoryStore({ agents: roster })
    await store.saveHouseSettings({ ...await store.getHouseSettings(), memoryDir: '/stale/memory' })
    const variables = { MANOR_MEMORY_DIR: '/env/memory' }
    const before = await store.getHouseSettings()
    const first = await start(store, variables)

    await first.save({ memoryDir: '/picked/memory', memoryDirChosen: true })
    const moving = (await first.folders()).memory
    expect(moving.pending).toBe('/picked/memory')

    // What "Keep the current folder" sends: the setting this start read, mark and all.
    await first.save({ memoryDir: moving.startedWith.dir, memoryDirChosen: moving.startedWith.chosen })
    expect(await store.getHouseSettings()).toEqual(before)
    expect((await first.folders()).memory).toMatchObject({ path: '/env/memory', pinned: true, pending: null })
    // The variable decides again at the next start, and still would if its value changed.
    expect((await (await start(store, variables)).folders()).memory).toMatchObject({ path: '/env/memory', pinned: true })
    expect((await (await start(store, { MANOR_MEMORY_DIR: '/env/other' })).folders()).memory.path).toBe('/env/other')
  })

  it('takes a move back to the default folder where nothing was set', async () => {
    const store = createMemoryStore({ agents: roster })
    const { folders, save } = await start(store, {})
    await save({ memoryDir: '/picked/memory', memoryDirChosen: true })
    const moving = (await folders()).memory
    expect(moving).toMatchObject({ path: '/data/memory', pending: '/picked/memory', startedWith: { dir: null, chosen: false } })
    await save({ memoryDir: moving.startedWith.dir, memoryDirChosen: moving.startedWith.chosen })
    expect((await folders()).memory).toMatchObject({ path: '/data/memory', pending: null })
    expect((await store.getHouseSettings()).memoryDir).toBeNull()
  })
})

describe('pinState', () => {
  const files = { checkout: '/repo/apps/server/.env', data: '/Users/someone/.manor/.env' }

  it('names the file that set the variable, and none for the launch environment or an unpinned folder', () => {
    expect(pinState(true, 'checkout', files)).toEqual({ pinned: true, pinnedIn: files.checkout })
    expect(pinState(true, undefined, files)).toEqual({ pinned: true, pinnedIn: files.data })
    expect(pinState(true, 'environment', files)).toEqual({ pinned: true })
    expect(pinState(false, 'checkout', files)).toEqual({ pinned: false })
  })
})

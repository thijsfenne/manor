import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DEFAULT_HOUSE_SETTINGS, type BotConfig, type ServerMessage } from '@manor/contracts'
import { describe, expect, it } from 'vitest'
import { interviewInstruction } from '../src/botInterview.js'
import { createMockDriver } from '../src/drivers/mockDriver.js'
import { ensureMemoryFolder } from '../src/memoryScaffold.js'
import { ManorService } from '../src/service.js'
import { createMemoryStore } from '../src/stores/memoryStore.js'
import { cosRoster, scratchFor } from './helpers.js'

/** A house on the first step, or one that had its bot from before the onboarding. */
async function harness(root?: string, onboarding = true) {
  const store = createMemoryStore({ bots: cosRoster })
  if (onboarding) await store.saveHouseSettings({ ...DEFAULT_HOUSE_SETTINGS, onboarding: { step: 'you', work: '', language: '' } })
  let bots: readonly BotConfig[] = await store.loadRoster()
  const sent: ServerMessage[] = []
  const start = async () => {
    const service = new ManorService({
      store,
      bots: () => bots,
      setBots: (next) => { bots = next },
      mcpServers: () => [],
      setMcpServers: () => undefined,
      resolveDriver: () => createMockDriver({ deltaDelayMs: 0, bots: () => bots }),
      ensureScratchDir: scratchFor,
      broadcast: (message) => { sent.push(message) },
      ...(root === undefined ? {} : { memoryTarget: { dailyDir: path.join(root, 'memory', 'daily') } }),
    })
    await service.recoverSubagents()
    return service
  }
  const ask = async (service: ManorService, message: Parameters<ManorService['handle']>[0]) => {
    const replies: ServerMessage[] = []
    await service.handle(message, (reply) => { replies.push(reply) })
    return replies
  }
  return { store, start, ask, sent, bots: () => bots }
}

const newFolder = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'manor-about-'))
  await ensureMemoryFolder(root)
  return root
}
const aboutMe = (root: string) => readFile(path.join(root, 'user-core.md'), 'utf8')

describe('About you', () => {
  it('fills in the starter file, and again when the user comes back to the step', async () => {
    const root = await newFolder()
    const h = await harness(root)
    const service = await h.start()
    expect(await h.ask(service, { type: 'get_about_you' })).toMatchObject([{ type: 'about_you', memory: 'new' }])
    await h.ask(service, { type: 'save_about_you', name: 'Sam', work: 'I run a studio\nand teach.', language: '' })
    expect(await aboutMe(root)).toContain('- Name: Sam\n- Work: I run a studio and teach.\n- Languages: Answer in the language I write in.\n- Preferences:\n')
    expect(service.profile()).toMatchObject({ profile: { name: 'Sam' } })
    await h.ask(service, { type: 'save_about_you', name: 'Sam', work: '', language: 'Dutch' })
    const text = await aboutMe(root)
    expect(text).toContain('- Work:\n- Languages: Answer in Dutch.\n')
    expect(text).not.toContain('studio')
  })

  it.each([
    ['a file the user wrote', async (root: string) => { await writeFile(path.join(root, 'user-core.md'), '# Me\n\nMine.\n') }],
    ['one line added to the starter', async (root: string) => { await writeFile(path.join(root, 'user-core.md'), `${await aboutMe(root)}- Tea, not coffee\n`) }],
  ])('never writes over %s', async (_name, prepare) => {
    const root = await newFolder()
    await prepare(root)
    const before = await aboutMe(root)
    const h = await harness(root)
    const service = await h.start()
    expect(await h.ask(service, { type: 'get_about_you' })).toMatchObject([{ memory: 'yours', files: expect.arrayContaining(['user-core.md', 'soul.md']) }])
    await h.ask(service, { type: 'save_about_you', name: 'Sam', work: 'Studio', language: 'Dutch' })
    expect(await aboutMe(root)).toBe(before)
    expect(service.profile()).toMatchObject({ profile: { name: 'Sam' } })
  })

  it('creates no file in a folder that already holds somebody’s notes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'manor-about-'))
    await mkdir(path.join(root, 'memory', 'daily'), { recursive: true })
    await writeFile(path.join(root, 'soul.md'), 'Mine.')
    const h = await harness(root)
    const service = await h.start()
    expect(await h.ask(service, { type: 'get_about_you' })).toMatchObject([{ memory: 'yours', files: ['soul.md'] }])
    await h.ask(service, { type: 'save_about_you', name: 'Sam', work: 'Studio', language: '' })
    await expect(aboutMe(root)).rejects.toThrow()
  })

  it('works without a memory folder', async () => {
    const h = await harness()
    const service = await h.start()
    expect(await h.ask(service, { type: 'get_about_you' })).toMatchObject([{ memory: 'off' }])
    await h.ask(service, { type: 'save_about_you', name: 'Sam', work: '', language: '' })
    expect(service.houseSettings()).toMatchObject({ settings: { onboarding: { step: 'subscriptions' } } })
  })
})

describe('the onboarding’s place', () => {
  it('survives a restart and ends when the first chat begins, once', async () => {
    const h = await harness(await newFolder())
    const first = await h.start()
    await h.ask(first, { type: 'save_about_you', name: 'Sam', work: 'Studio', language: '' })
    const settings = first.currentSettings()
    const botId = h.bots()[0]!.id
    await h.ask(first, { type: 'save_house_settings', settings: { ...settings, onboarding: { ...settings.onboarding!, step: 'permissions', job: 'week' } } })

    const second = await h.start()
    expect(second.houseSettings()).toMatchObject({ settings: { onboarding: { step: 'permissions', work: 'Studio', job: 'week' } } })
    await Promise.all([
      h.ask(second, { type: 'begin_first_chat', botId, requestId: 'a' }),
      h.ask(second, { type: 'begin_first_chat', botId, requestId: 'b' }),
    ])
    expect(second.houseSettings()).toMatchObject({ settings: { onboarding: null, onboarded: true } })
    const dm = (await h.store.listChats()).filter((chat) => chat.kind === 'dm' && chat.memberIds[0] === botId)
    expect(dm).toHaveLength(1)
    const kickoffs = (await h.store.loadEvents(dm[0]!.id)).filter((event) => event.type === 'user_message')
    expect(kickoffs).toHaveLength(1)

    // A second window that was still on the first step does not bring the onboarding back.
    await h.ask(second, { type: 'save_about_you', name: 'Sam', work: 'Studio', language: '' })
    expect(second.houseSettings()).toMatchObject({ settings: { onboarding: null, onboarded: true } })
  })

  it('never shows in a house that already had a bot', async () => {
    const service = await (await harness(undefined, false)).start()
    expect(service.houseSettings()).toMatchObject({ settings: { onboarding: null, onboarded: true } })
  })
})

describe('the first next step', () => {
  const bot = { name: 'Juno', description: 'Plan my week.' }
  it('uses a connected app instead of asking for it', () => {
    const text = interviewInstruction(bot, 'Sam', ['Apple Calendar', 'Notion'])
    expect(text).toContain('already connected these apps to you: Apple Calendar, Notion.')
    expect(text).toContain('Never ask them to connect an app from this list')
  })
  it('may offer to connect one when there is none', () => {
    expect(interviewInstruction(bot, 'Sam')).toContain('No app is connected to you yet')
  })
})

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COMPOSER_SUGGESTION_CHANNEL, ComposerSuggester, composerSuggestionHelper, parseSuggestionInput, registerComposerSuggestionIpc,
} from './composerSuggestion'

const electron = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, value: unknown) => unknown>() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, value: unknown) => unknown) => electron.handlers.set(channel, handler) },
}))

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function scratch(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'manor-suggest-'))
  dirs.push(dir)
  return dir
}

/** A stand-in helper: a Node script with access to `input`, everything it got on stdin. */
function fakeHelper(body: string): string {
  const file = path.join(scratch(), 'helper')
  writeFileSync(file, `#!${process.execPath}\nconst input = require('node:fs').readFileSync(0, 'utf8')\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

const input = { messages: [{ role: 'assistant' as const, text: 'Tea or coffee?' }], draft: 'Wat is "het' }

describe('parseSuggestionInput', () => {
  const message = (length: number) => ({ role: 'user', text: 'x'.repeat(length) })

  it('accepts the limits and drops unknown fields', () => {
    const messages = Array.from({ length: 6 }, () => message(600))
    const draft = 'd'.repeat(200)
    expect(parseSuggestionInput({ messages: messages.map((m) => ({ ...m, id: 1 })), draft, extra: true })).toEqual({ messages, draft })
    expect(parseSuggestionInput({ messages: [], draft: '' })).toEqual({ messages: [], draft: '' })
  })

  it.each([
    ['nothing', undefined],
    ['seven messages', { messages: Array.from({ length: 7 }, () => message(1)), draft: '' }],
    ['a long message', { messages: [message(601)], draft: '' }],
    ['a long draft', { messages: [], draft: 'd'.repeat(201) }],
    ['another role', { messages: [{ role: 'system', text: 'x' }], draft: '' }],
    ['a message without text', { messages: [{ role: 'user' }], draft: '' }],
    ['an empty message slot', { messages: [null], draft: '' }],
    ['no draft', { messages: [] }],
    ['messages that only look like a list', { messages: { length: 0 }, draft: '' }],
  ])('refuses %s', (_name, value) => {
    expect(parseSuggestionInput(value)).toBeNull()
  })
})

describe('composerSuggestionHelper', () => {
  it('finds the dev and packaged helper, only on macOS 26 or later', () => {
    const resourcesPath = scratch()
    const distPath = scratch()
    const host = { platform: 'darwin' as const, systemVersion: '26.0', packaged: false, resourcesPath, distPath }
    expect(composerSuggestionHelper(host)).toBeNull()
    for (const root of [resourcesPath, distPath]) {
      mkdirSync(path.join(root, 'native'))
      writeFileSync(path.join(root, 'native', 'composer-suggestion'), '')
    }
    expect(composerSuggestionHelper(host)).toBe(path.join(distPath, 'native', 'composer-suggestion'))
    expect(composerSuggestionHelper({ ...host, packaged: true })).toBe(path.join(resourcesPath, 'native', 'composer-suggestion'))
    expect(composerSuggestionHelper({ ...host, systemVersion: '15.7.1' })).toBeNull()
    expect(composerSuggestionHelper({ ...host, platform: 'linux' })).toBeNull()
  })
})

describe('ComposerSuggester', () => {
  it('sends the input as JSON on stdin and returns trimmed UTF-8', async () => {
    const helper = fakeHelper('process.stdout.write(`  ${JSON.parse(input).draft} café ☕️  \\n`)')
    await expect(new ComposerSuggester(helper).suggest(input)).resolves.toBe('Wat is "het café ☕️')
  })

  it('returns null for no helper, empty output, a failed exit, a missing file and too much output', async () => {
    await expect(new ComposerSuggester(null).suggest(input)).resolves.toBeNull()
    await expect(new ComposerSuggester(fakeHelper('console.log(" ")')).suggest(input)).resolves.toBeNull()
    await expect(new ComposerSuggester(fakeHelper('console.log("half"); process.exitCode = 1')).suggest(input)).resolves.toBeNull()
    await expect(new ComposerSuggester(path.join(scratch(), 'gone')).suggest(input)).resolves.toBeNull()
    await expect(new ComposerSuggester(fakeHelper('console.log("x".repeat(20000))')).suggest(input)).resolves.toBeNull()
  })

  it('kills a helper that takes too long', async () => {
    const helper = fakeHelper('setInterval(() => undefined, 1000)')
    await expect(new ComposerSuggester(helper, 200).suggest(input)).resolves.toBeNull()
  })

  it('kills the previous helper when a new request arrives', async () => {
    const pidFile = path.join(scratch(), 'pid')
    const helper = fakeHelper(`
      const { draft } = JSON.parse(input)
      if (draft === 'slow') {
        require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
        setInterval(() => undefined, 1000)
      } else console.log(draft + ' done')`)
    const suggester = new ComposerSuggester(helper)
    const slow = suggester.suggest({ messages: [], draft: 'slow' })
    const pid = await vi.waitFor(() => {
      const value = Number(readFileSync(pidFile, 'utf8'))
      expect(value).toBeGreaterThan(0)
      return value
    }, 5000)
    const fast = suggester.suggest({ messages: [], draft: 'fast' })
    await expect(slow).resolves.toBeNull()
    await expect(fast).resolves.toBe('fast done')
    expect(() => process.kill(pid, 0)).toThrow()
  })
})

describe('registerComposerSuggestionIpc', () => {
  it('answers only the main frame of the Manor window, and only valid input', async () => {
    const mainFrame = {}
    const webContents = { id: 7, mainFrame }
    let owner: unknown = { isDestroyed: () => false, webContents }
    const suggest = vi.fn(async () => 'proposal')
    registerComposerSuggestionIpc(() => owner as BrowserWindow | null, { suggest })
    const call = (event: unknown, value: unknown = input) => electron.handlers.get(COMPOSER_SUGGESTION_CHANNEL)!(event, value)

    await expect(call({ sender: webContents, senderFrame: mainFrame })).resolves.toBe('proposal')
    expect(suggest).toHaveBeenCalledExactlyOnceWith(input)

    expect(call({ sender: webContents, senderFrame: mainFrame }, { ...input, draft: 'd'.repeat(201) })).toBeNull()
    expect(() => call({ sender: webContents, senderFrame: {} })).toThrow('outside the Manor window')
    expect(() => call({ sender: webContents, senderFrame: null })).toThrow('outside the Manor window')
    expect(() => call({ sender: { id: 8 }, senderFrame: mainFrame })).toThrow('outside the Manor window')
    owner = null
    expect(() => call({ sender: webContents, senderFrame: mainFrame })).toThrow('outside the Manor window')
    expect(suggest).toHaveBeenCalledTimes(1)
  })
})

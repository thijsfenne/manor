import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { openChatRequest } from '@manor/client-runtime/connection'
import { emptyWorkspace, reduce } from '@manor/client-runtime/state'
import { decodeCachedThread, encodeCachedThread } from '@manor/client-runtime/thread-disk-cache'
import { hasUnlinkedMedia } from '@manor/client-runtime/unlinked-media'
import type { ClientMessage, ServerMessage, ThreadEvent } from '@manor/contracts'
import { createChatMedia } from '../src/chatMedia.js'
import { ChatModule } from '../src/chatModule.js'
import { createSqliteStore } from '../src/stores/sqliteStore.js'
import { roster } from './helpers.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const linksOf = (event: ThreadEvent): (string | undefined)[] =>
  event.type === 'file_delivery' ? [event.file.src]
  : event.type === 'user_message' || event.type === 'tool_use' ? (event.images ?? []).map((image) => image.src)
  : []

it('draws a stored chat without its links, and fills them in with the server\'s next answer', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'manor-stored-copy-'))
  const shot = path.join(folder, 'shot.png')
  writeFileSync(shot, PNG)
  const store = createSqliteStore({ agents: roster, filename: path.join(folder, 'manor.sqlite') })
  const { id: chatId } = await store.createChat({ kind: 'dm', memberIds: ['sage'] })
  await store.appendEvent(chatId, { type: 'user_message', text: 'Hello', mentions: [] })
  await store.appendEvent(chatId, { type: 'user_message', text: 'Look at this', mentions: [], images: [{ name: 'photo.png', dataUrl: `data:image/png;base64,${PNG.toString('base64')}` }] })
  await store.appendEvent(chatId, { type: 'tool_use', agentId: 'sage', turnId: 't1', tool: 'Read', targets: [shot] })
  await store.appendEvent(chatId, { type: 'file_delivery', agentId: 'sage', turnId: 't1', file: { id: 'file_page', name: 'report.html', mime: 'text/html', size: 6 } }, [{ id: 'file_page', bytes: Buffer.from('<p>ok') }])
  await store.appendEvent(chatId, { type: 'agent_message', agentId: 'sage', turnId: 't1', text: 'Done.' })

  // A server signs with its own key, so a link from an earlier run would not work either.
  const running = () => {
    const media = createChatMedia({ loadEvents: (id) => store.loadEvents(id), loadDocument: (id, documentId) => store.loadDocument(id, documentId) })
    const chats = new ChatModule({
      store, agents: () => roster, orchestrator: { overrides: async () => ({}), activeTurn: () => undefined } as never,
      broadcast: () => undefined, broadcastDirectory: async () => undefined, noteThread: media.noteThread, noteUserImageRefs: media.noteUserImageRefs,
    })
    const ask = async (request: ClientMessage) => {
      if (request.type !== 'open_chat') throw new Error('expected an open')
      const replies: ServerMessage[] = []
      await chats.handle(request, (message) => replies.push(media.forClient(message)), () => undefined)
      const [answer] = replies
      if (answer?.type !== 'snapshot') throw new Error('expected a snapshot')
      return answer
    }
    return { media, ask }
  }

  const first = await running().ask(openChatRequest(chatId, undefined, false))
  expect(first.events.flatMap(linksOf)).toHaveLength(3)

  // The app leaves, and only the text of the stored copy is there at the next start.
  const stored = encodeCachedThread(chatId, { events: first.events, usage: {}, overrides: {} }, first.sync)!
  expect(stored).not.toContain('/media/')
  const copy = decodeCachedThread(stored, chatId)!
  const drawn = reduce(emptyWorkspace, copy.snapshot)
  expect(drawn.threads[chatId]?.events.map((event) => event.id)).toEqual(first.events.map((event) => event.id))
  expect(drawn.threads[chatId]?.events.filter(hasUnlinkedMedia)).toHaveLength(3)

  const missed = await store.appendEvent(chatId, { type: 'user_message', text: 'Said while the app was away', mentions: [] })
  const { media, ask } = running()
  const request = openChatRequest(chatId, drawn.threads[chatId], false, copy.sync)
  expect(request).toMatchObject({ after: first.events[0]!.id, count: 1 })
  const answer = await ask(request)
  expect(answer.after).toBe(first.events[0]!.id)
  const filled = reduce(drawn, answer).threads[chatId]!.events
  expect(filled.map((event) => event.id)).toEqual([...first.events.map((event) => event.id), missed.id])
  expect(filled.some(hasUnlinkedMedia)).toBe(false)

  const server = createServer((incoming, response) => void media.handle(incoming, response))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const links = filled.flatMap(linksOf)
    expect(links).toHaveLength(3)
    for (const link of links) expect((await fetch(`${origin}${link}`)).status).toBe(200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await store.close?.()
    rmSync(folder, { recursive: true, force: true })
  }
})

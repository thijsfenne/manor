import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { isModelOnlyMessage, modelTextOf, splitUserMessage } from './userMessage.js'
import { isReactionEmoji } from './reactions.js'
import { DriverSchema, EffortSchema, EventImageSchema, GoalClaimsSchema, GoalReportSchema, GOAL_CHOICE_QUESTION_MAX, GOAL_POINT_MAX, SystemNoteEventSchema, placeQuotesAfterText, ImageAttachmentSchema, McpServerDraftSchema, SKIPPED_ANSWER, SingleRuntimeSchema, defaultSingleRuntime, isOpenRoom, isSkippedAnswer, isSoloRoom } from './index.js'

test('single mode preserves the wire choice and closes household routing', () => {
  const runtime = { driver: 'codex', model: 'gpt-5.6-sol', effort: 'medium' }
  const command = ClientMessageSchema.parse({ type: 'create_chat', projectId: 'project', mode: 'single', overrides: { __single__: runtime } })
  assert.equal(command.type === 'create_chat' && command.mode, 'single')
  assert.deepEqual(SingleRuntimeSchema.parse(runtime), runtime)
  assert.equal(SingleRuntimeSchema.safeParse({}).success, false)
  for (const driver of ['claude', 'codex', 'grok']) {
    assert.equal(SingleRuntimeSchema.safeParse({ ...runtime, driver }).success, true)
  }
  assert.equal(SingleRuntimeSchema.safeParse({ ...runtime, driver: 'mock' }).success, false)
  assert.equal(SingleRuntimeSchema.safeParse({ ...runtime, driver: 'cursor' }).success, false)
  assert.equal(isOpenRoom({ kind: 'project' }), true)
  assert.equal(isOpenRoom({ kind: 'project', mode: 'single' }), false)
  assert.equal(isSoloRoom({ kind: 'project', mode: 'single' }), true)
})

test('a bare Single session follows the chief of staff when that provider supports it', () => {
  const cos = {
    id: 'cos',
    name: 'Jeeves',
    color: '#000',
    character: '',
    driver: 'grok' as const,
    model: 'grok-4.6',
    effort: 'high' as const,
    allowedTools: [],
    mcpServers: [],
    memoryScope: false,
    description: '',
    role: '',
    isCos: true,
  }
  const other = { ...cos, id: 'first', name: 'Sage', isCos: false, driver: 'claude' as const, model: 'claude-sonnet-5' }
  assert.deepEqual(defaultSingleRuntime([other, cos]), { driver: 'grok', model: 'grok-4.6', effort: 'high' })
  assert.deepEqual(defaultSingleRuntime([]), { driver: 'claude', model: 'claude-fable-5-2', effort: 'high' })
})

test('Work acceptance retains its mode and complete runtime across the wire', () => {
  const runtime = { driver: 'codex', model: 'gpt-5.6-sol', effort: 'medium' }
  const base = { type: 'accept_work_handoff', handoffId: 'handoff', requestId: 'accept_1' }
  assert.deepEqual(ClientMessageSchema.parse({ ...base, mode: 'single', runtime }), { ...base, mode: 'single', runtime })
  assert.deepEqual(ClientMessageSchema.parse(base), base)
  assert.equal(ClientMessageSchema.safeParse({ ...base, mode: 'invalid' }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ ...base, mode: 'single', runtime: { driver: 'codex' } }).success, false)
})

test('effort stays a closed enum, and claude stays a driver', () => {
  assert.equal(EffortSchema.parse('high'), 'high')
  assert.equal(DriverSchema.parse('claude'), 'claude')
  assert.equal(EffortSchema.safeParse('ludicrous').success, false)
})

test('Auto survives runtime draft and pin commands without becoming a chat provider', () => {
  const override = { driver: 'codex', model: 'gpt-5.6-sol', effort: 'medium', auto: true, autoResolved: true }
  const command = ClientMessageSchema.parse({ type: 'set_chat_override', chatId: 'chat', agentId: 'sage', override })
  assert.deepEqual(command.type === 'set_chat_override' && command.override, override)
  const draft = ClientMessageSchema.parse({ type: 'create_chat', projectId: 'project', overrides: { sage: { auto: true } } })
  assert.deepEqual(draft.type === 'create_chat' && draft.overrides, { sage: { auto: true } })
  assert.equal(DriverSchema.safeParse('jev').success, false)
})

test('an MCP draft refuses mixed stdio and HTTP transport', () => {
  const draft = {
    name: 'mail',
    command: 'node',
    args: [],
    envKeys: ['MANOR_MAIL_IMAP_PASSWORD'],
    description: 'draft',
    writes: true,
    effectPolicy: 'confirm_writes',
  }
  assert.equal(McpServerDraftSchema.safeParse(draft).success, true)
  assert.equal(McpServerDraftSchema.safeParse({ ...draft, url: 'https://example/mcp' }).success, false)
})


import { ClientMessageSchema, OutboundDraftContentSchema, SlackRichTextSchema, slackRichTextFallback, ThreadEventSchema, compactSessionRefs, sessionRefSpans, withSessionTitles, SessionMentionsSchema, MAX_MESSAGE_SESSIONS, type SlackRichText } from './index.js'

const richText: SlackRichText = {
  type: 'rich_text',
  elements: [
    { type: 'rich_text_section', elements: [{ type: 'text', text: 'Styled', style: { bold: true, italic: true, strike: true, code: true } }, { type: 'link', url: 'https://example.com', text: 'Example' }] },
    { type: 'rich_text_list', style: 'ordered', offset: 3, elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Fourth' }] }] },
    { type: 'rich_text_list', style: 'bullet', indent: 1, elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Nested' }] }] },
    { type: 'rich_text_quote', elements: [{ type: 'text', text: 'Quote' }] },
    { type: 'rich_text_preformatted', elements: [{ type: 'text', text: 'const n = 1\nprint(n)' }] },
  ],
}

test('Slack formatting survives the draft and Submit wire contracts', () => {
  const draft = { channel: 'slack', to: 'Self', slackChannelId: 'D12345678', body: 'fallback', slackRichText: richText }
  assert.deepEqual(OutboundDraftContentSchema.parse(draft), draft)
  const message = { type: 'submit_outbound_draft', chatId: 'chat', draftId: 'draft', body: 'fallback', slackRichText: richText }
  assert.deepEqual(ClientMessageSchema.parse(message), message)
  assert.equal(slackRichTextFallback(richText), 'StyledExample (https://example.com)\n4. Fourth\n  • Nested\n> Quote\nconst n = 1\nprint(n)')
  assert.equal(OutboundDraftContentSchema.safeParse({ channel: 'gmail', to: 'a@example.com', body: 'Hi', slackRichText: richText }).success, false)
})

test('Slack formatting refuses unsupported nodes, empty content and oversized documents', () => {
  const document = (elements: unknown[]) => ({ type: 'rich_text', elements })
  const section = (elements: unknown[]) => ({ type: 'rich_text_section', elements })
  assert.equal(SlackRichTextSchema.safeParse(document([{ type: 'actions', elements: [] }])).success, false)
  assert.equal(SlackRichTextSchema.safeParse(document([{ type: 'rich_text_quote', elements: [{ type: 'text', text: ' ' }] }])).success, false)
  assert.equal(SlackRichTextSchema.safeParse(document([section([{ type: 'link', url: 'javascript:alert(1)' }])])).success, false)
  // A link is checked and kept as written: a leading space fails the scheme check, and an accepted address is not rewritten.
  assert.equal(SlackRichTextSchema.safeParse(document([section([{ type: 'link', url: ' https://a.test' }])])).success, false)
  const kept = SlackRichTextSchema.parse(document([section([{ type: 'link', url: 'HTTPS://A.test/x y' }])]))
  assert.equal(JSON.stringify(kept).includes('HTTPS://A.test/x y'), true)
  assert.equal(SlackRichTextSchema.safeParse(document([section([{ type: 'text', text: 'a'.repeat(10_001) }, { type: 'text', text: 'b'.repeat(10_001) }])])).success, false)
  assert.equal(SlackRichTextSchema.safeParse(document([{ type: 'rich_text_list', style: 'ordered', offset: -1, elements: [section([{ type: 'text', text: 'Hi' }])] }])).success, false)
})

test('an event image is bytes or a link, and an attachment a client sends is only ever bytes', () => {
  const dataUrl = 'data:image/png;base64,AAAA'
  assert.equal(EventImageSchema.safeParse({ name: 'a.png', dataUrl }).success, true)
  assert.equal(EventImageSchema.safeParse({ name: 'a.png', src: '/media/c/e/0/sig', width: 2, height: 1 }).success, true)
  assert.equal(EventImageSchema.safeParse({ name: 'a.png' }).success, false)
  assert.equal(EventImageSchema.safeParse({ name: 'a.png', dataUrl, src: '/media/c/e/0/sig' }).success, false)
  assert.equal(ImageAttachmentSchema.safeParse({ name: 'a.png', src: '/media/c/e/0/sig' }).success, false)
})

import { addsAgentMention } from './index.js'

test('addsAgentMention fires on a fresh persona tag, not on edits around an old one', () => {
  const agents = [{ id: 'smith', name: 'Smith' }, { id: 'nova', name: 'Nova' }]
  assert.equal(addsAgentMention('ask ', 'ask @Smith ', agents), true)
  assert.equal(addsAgentMention('ask @Smith ', 'ask @Smith about this', agents), false)
  assert.equal(addsAgentMention('ask @Smith ', 'ask @Smith and @nova', agents), true)
  assert.equal(addsAgentMention('ask ', 'ask @browser and mail me@smith.nl', agents), false)
})

test('goal claims need a ref above stated, and an old goal note without claims still parses', () => {
  assert.equal(GoalClaimsSchema.safeParse([{ claim: 'Tests pass.', level: 'stated' }]).success, true)
  assert.equal(GoalClaimsSchema.safeParse([{ claim: 'Tests pass.', level: 'ran' }]).success, false)
  assert.equal(GoalClaimsSchema.safeParse([{ claim: 'Tests pass.', level: 'ran', ref: '  ' }]).success, false)
  assert.equal(GoalClaimsSchema.safeParse([]).success, false)
  const note = { id: 'evt_000001', ts: 1, type: 'system_note', kind: 'info', text: 'Sage marked the goal reached.', workGoalHandoffId: 'h' }
  assert.equal(SystemNoteEventSchema.safeParse(note).success, true)
})

test('a session answer stored under an older word for the user reads as the user', () => {
  const note = (by: string) => ({ id: 'evt_000002', ts: 1, type: 'system_note', kind: 'info', text: 'Answered.',
    sessionAnswer: { sessionChatId: 's', requestId: 'r', answers: {}, by } })
  for (const [stored, read] of [['user', 'user'], ['thread', 'thread'], ['owner', 'user']] as const) {
    assert.equal(SystemNoteEventSchema.parse(note(stored)).sessionAnswer?.by, read)
  }
})

import { applyDirectoryPatch, directoryPatch, type Chat, type DirectoryMessage, type Project, type SubagentSummary, type WorkHandoff } from './index.js'

const listedProject: Project = { id: 'p1', name: 'Manor', icon: 'home', color: '#8A8F98', repoPaths: [], memoryScope: 'project' }
const listedChat = (id: string, extra: Partial<Chat> = {}): Chat => ({
  id, projectId: listedProject.id, kind: 'project', routineId: null, parentChatId: null, sideModel: null, sideEffort: null,
  memberIds: [], agentIds: [], title: id, createdAt: 1, lastMessageAt: 1, lastMessagePreview: null,
  settledAt: null, archivedAt: null, checkout: { mode: 'current', branch: null }, ...extra,
})
const listedHandoff = (id: string, extra: Partial<WorkHandoff> = {}): WorkHandoff => ({
  id, sourceChatId: 'a', sourceTurnId: 't', workChatId: null, projectId: listedProject.id, projectName: listedProject.name,
  title: id, leadAgentId: 'wren', leadAgentName: 'Wren', supportingAgentIds: [], supportingAgentNames: [],
  acceptedAt: 1, state: 'active', result: null, resultAt: null, version: 1, createdAt: 1, ...extra,
})
const listedChild: SubagentSummary = {
  id: 'child', parentChatId: 'a', title: 'Check', agentId: 'sage', turnId: 't', toolCallId: 'call',
  driver: 'claude', model: 'claude-sonnet-5', effort: 'high', state: 'running', startedAt: 1, depth: 1,
}
const [chatA, chatB, chatC] = [listedChat('a'), listedChat('b'), listedChat('c')]
const listing: DirectoryMessage = {
  type: 'directory',
  projects: [listedProject],
  chats: [chatA, chatB, chatC],
  workHandoffs: [listedHandoff('h1'), listedHandoff('h2')],
  subagents: [listedChild],
  runningTurns: { a: ['t'] },
}
const rebuilt = (base: DirectoryMessage, next: DirectoryMessage) => {
  const patch = directoryPatch(next, {
    item: (list, id) => !isDeepStrictEqual(next[list]!.find((item) => item.id === id), base[list]?.find((item) => item.id === id)),
    order: (list) => !isDeepStrictEqual(next[list]!.map((item) => item.id), (base[list] ?? []).map((item) => item.id)),
  })
  const whole = applyDirectoryPatch(base, patch)
  assert.deepEqual(whole, next)
  return { patch, whole }
}

test('a directory patch carries only changed items and keeps every unchanged one', () => {
  const { patch, whole } = rebuilt(listing, { ...listing, chats: [{ ...chatA }, { ...chatB, title: 'Renamed' }, { ...chatC }] })
  assert.deepEqual(patch.chats, { changed: [{ ...chatB, title: 'Renamed' }] })
  assert.equal(whole.chats[0], chatA)
  assert.equal(whole.chats[2], chatC)
  assert.equal(whole.projects, listing.projects)

  const settled = rebuilt(listing, { ...listing, workHandoffs: [listing.workHandoffs[0]!, listedHandoff('h2', { state: 'settled' })] })
  assert.equal(settled.patch.workHandoffs.changed.length, 1)
  assert.equal(settled.whole.chats, listing.chats)
})

test('a directory patch adds, removes and reorders by id', () => {
  const added = rebuilt(listing, { ...listing, chats: [chatA, chatB, chatC, listedChat('d')] })
  assert.deepEqual(added.patch.chats.order, ['a', 'b', 'c', 'd'])
  assert.equal(added.patch.chats.changed.length, 1)
  assert.deepEqual(rebuilt(listing, { ...listing, chats: [chatA, chatC] }).patch.chats, { changed: [], order: ['a', 'c'] })
  const moved = rebuilt(listing, { ...listing, chats: [chatC, chatA, chatB] })
  assert.equal(moved.whole.chats[0], chatC)
  assert.deepEqual(applyDirectoryPatch(listing, { ...moved.patch, chats: { changed: [], order: ['c', 'gone', 'a'] } }).chats, [chatC, chatA])
})

test('a directory patch follows subagents appearing and disappearing, and an unchanged listing keeps its lists', () => {
  const { subagents: _, ...bare } = listing
  assert.equal('subagents' in rebuilt(listing, bare).whole, false)
  assert.deepEqual(rebuilt(bare, listing).patch.subagents, { changed: [listedChild], order: ['child'] })
  const same = rebuilt(listing, JSON.parse(JSON.stringify(listing)) as DirectoryMessage)
  assert.deepEqual(same.patch, { type: 'directory_patch', projects: { changed: [] }, chats: { changed: [] }, workHandoffs: { changed: [] }, subagents: { changed: [] }, runningTurns: { a: ['t'] } })
  for (const key of ['projects', 'chats', 'workHandoffs', 'subagents'] as const) assert.equal(same.whole[key], listing[key])
})

test('a directory patch carries background work whole, and its end clears it', () => {
  const waiting = { ...listing, backgroundChatIds: ['b'], backgroundWork: { b: [{ title: 'Retry the launch', kind: 'command' as const }] } }
  assert.deepEqual(rebuilt(listing, waiting).patch.backgroundWork, waiting.backgroundWork)
  assert.deepEqual(rebuilt(waiting, { ...listing, backgroundChatIds: [], backgroundWork: {} }).whole.backgroundWork, {})
})

test('only links to the public web read as sources', async () => {
  const { faviconSource, webLinkOrigin, REMOTE_FAVICON_PATH } = await import('./webLinks.js')
  assert.equal(webLinkOrigin('https://www.healio.com/news/gastroenterology/x?y=1'), 'https://www.healio.com')
  assert.equal(webLinkOrigin(' http://pubmed.ncbi.nlm.nih.gov/123/ '), 'http://pubmed.ncbi.nlm.nih.gov')
  for (const href of [
    undefined, '', 'mailto:a@b.nl', 'file:///Users/x/a.md', 'apps/web/src/App.tsx', '/media/remote', '#top',
    'http://localhost:43179/chat', 'http://manor.localhost/', 'http://mac.local/x', 'http://127.0.0.1:8080/',
    'http://[::1]/', 'https://intranet/', 'javascript:alert(1)',
  ]) assert.equal(webLinkOrigin(href), undefined, String(href))
  assert.equal(faviconSource('https://healio.com/a'), `${REMOTE_FAVICON_PATH}?site=${encodeURIComponent('https://healio.com')}`)
  assert.equal(faviconSource('mailto:a@b.nl'), undefined)
})

test('a bare link reads as its host and path until its page title arrives', async () => {
  const { isBareLink, shortUrl } = await import('./webLinks.js')
  assert.equal(shortUrl('https://www.uwv.nl/particulieren/?x=1#top'), 'uwv.nl/particulieren')
  assert.equal(shortUrl('https://example.com/'), 'example.com')
  assert.equal(shortUrl('https://docs.example.com/guides/getting-started/chapter-two', 40), 'docs.example.com/…/chapter-two')
  assert.ok(shortUrl('https://docs.example.com/guides/getting-started/a-very-long-chapter-name-that-goes-on', 40).length <= 40)
  assert.equal(shortUrl('not a url'), 'not a url')
  assert.equal(isBareLink('https://uwv.nl/a', 'https://uwv.nl/a'), true)
  assert.equal(isBareLink('http://www.uwv.nl', 'www.uwv.nl'), true)
  assert.equal(isBareLink('https://uwv.nl/a', 'Mijn UWV'), false)
})

test('a user message keeps Manor\'s wording for the model apart from what the user reads', () => {
  const opening = '[Manor] Session accepted as Single with claude-opus-5-5. Complete the task below in this session.\n\n'
  const task = '## Problem\nThe kickoff is a wall.\n\n[Manor] stays when it is not the opening.'
  const kickoff = { source: 'work_handoff' as const }
  // New rows: the field says which part is which, and the model reads both, in order.
  assert.deepEqual(splitUserMessage({ ...kickoff, text: task, instruction: opening }), { visible: task, instruction: opening })
  assert.equal(modelTextOf({ text: task, instruction: opening }), `${opening}${task}`)
  assert.equal(isModelOnlyMessage({ text: '', instruction: '[Manor] The user confirmed the ready result.' }), true)
  assert.equal(isModelOnlyMessage({ text: task, instruction: opening }), false)
  // Rows from before the field hold it inside the text; the same split finds it.
  assert.deepEqual(splitUserMessage({ ...kickoff, text: `${opening}${task}` }), { visible: task, instruction: opening })
  assert.deepEqual(splitUserMessage({ ...kickoff, text: `[Manor] First line.\n[Manor] Second line.\n${task}` }).visible, task)
  const brief = { source: 'project_thread' as const, threadReason: 'brief' }
  const briefTask = '## Outcome\nOne card.\nTask:\nstays in the brief.'
  assert.equal(splitUserMessage({ ...brief, text: `[Manor] Smith handed this brief over.\nTitle: Card\nTask:\n${briefTask}` }).visible, briefTask)
  assert.equal(splitUserMessage({ source: 'project_thread', threadReason: 'report', text: '[Manor] Queued for this thread.' }).visible, '')
  assert.equal(splitUserMessage({ text: '[Manor] The user confirmed the ready result, and that is their approval to commit.' }).visible, '')
  assert.equal(splitUserMessage({ text: '[Manor] Manor could not merge this Session.', mergeTrouble: { kind: 'conflict' } }).visible, '')
  // Nothing else is hidden: a message the user typed may open with "[Manor]", and a plain one is untouched.
  assert.equal(splitUserMessage({ text: '[Manor] is what I call it' }).visible, '[Manor] is what I call it')
  assert.deepEqual(splitUserMessage({ text: 'Hi' }), { visible: 'Hi', instruction: '' })
  assert.equal(modelTextOf({ text: 'Hi' }), 'Hi')
})

test('quotes held beside the words are placed after them', () => {
  const quote = { eventId: 'evt_1', text: 'Chosen' }
  const noteQuote = { path: 'inbox/a.md', text: 'Noted' }
  assert.deepEqual(placeQuotesAfterText({ text: 'Why?', quote, noteQuote }), {
    text: 'Why? [Quote #1] [Quote #2]',
    quotes: [{ kind: 'message', ...quote }, { kind: 'note', ...noteQuote }],
  })
  assert.deepEqual(placeQuotesAfterText({ text: '', quote }), { text: '[Quote #1]', quotes: [{ kind: 'message', ...quote }] })
  assert.deepEqual(placeQuotesAfterText({ text: 'Plain' }), { text: 'Plain', quotes: [] })
})

test('a goal report carries up to three short points, and older reports parse without them', () => {
  assert.deepEqual(GoalReportSchema.parse({ result: 'Done.' }), { result: 'Done.' })
  const points = ['Helpers are cards', 'A Finished card per helper', 'DMs show none']
  assert.deepEqual(GoalReportSchema.parse({ result: 'Done.', points }).points, points)
  assert.equal(GoalReportSchema.safeParse({ result: 'Done.', points: [...points, 'One more'] }).success, false)
  assert.equal(GoalReportSchema.safeParse({ result: 'Done.', points: [] }).success, false)
  assert.equal(GoalReportSchema.safeParse({ result: 'Done.', points: ['x'.repeat(GOAL_POINT_MAX + 1)] }).success, false)
})

test('a choice may carry a plain question, and a choice without one parses as before', () => {
  const choice = { title: 'Stale phone checks', options: ['Clean up on its own', 'Leave them'] }
  assert.deepEqual(GoalReportSchema.parse({ result: 'Done.', choices: [choice] }).choices, [choice])
  const question = 'A phone check whose folder was deleted keeps its ports for a day. Should Manor clean those up on its own?'
  assert.equal(GoalReportSchema.parse({ result: 'Done.', choices: [{ ...choice, question }] }).choices?.[0]?.question, question)
  assert.equal(GoalReportSchema.safeParse({ result: 'Done.', choices: [{ ...choice, question: 'x'.repeat(GOAL_CHOICE_QUESTION_MAX + 1) }] }).success, false)
  assert.equal(GoalReportSchema.parse({ result: 'Done.', choices: [{ ...choice, noChange: 'Leave them' }] }).choices?.[0]?.noChange, 'Leave them')
})

test('a question counts as skipped only when every line of its answer is the skip line', () => {
  assert.equal(isSkippedAnswer(SKIPPED_ANSWER), true)
  assert.equal(isSkippedAnswer([SKIPPED_ANSWER]), true)
  assert.equal(isSkippedAnswer('Skipped'), false)
  assert.equal(isSkippedAnswer(['Left', SKIPPED_ANSWER]), false)
})

import { appPairingLink, pairingLink, parsePairingLink } from './index.js'

test('a pairing link reads the same as a browser link and as an app link', () => {
  const code = 'a'.repeat(43)
  const origin = 'https://mac.example.ts.net'
  assert.deepEqual(parsePairingLink(pairingLink(origin, code)), { origin, code })
  assert.deepEqual(parsePairingLink(` ${appPairingLink(origin, code)}\n`), { origin, code })
  assert.deepEqual(parsePairingLink(appPairingLink('http://192.168.1.4:43179', code)), { origin: 'http://192.168.1.4:43179', code })
  assert.match(appPairingLink(origin, code), /^manor:\/\/pair#server=https%3A%2F%2Fmac\.example\.ts\.net&code=a{43}$/)
  for (const wrong of [
    `manor://pair#server=javascript%3Aalert(1)&code=${code}`,
    `manor://pair#server=${encodeURIComponent('https://user:pw@mac.example.ts.net')}&code=${code}`,
    `manor://pair#server=${encodeURIComponent(`${origin}/path`)}&code=${code}`,
    `manor://pair#server=https%3Amac.example.ts.net&code=${code}`,
    `https://user:pw@mac.example.ts.net/pair#code=${code}`,
    `manor://pair#code=${code}`,
    `manor://other#server=${encodeURIComponent(origin)}&code=${code}`,
    `${origin}/elsewhere#code=${code}`,
    `${origin}/pair#code=short`,
    `${origin}/pair`,
  ]) assert.equal(parsePairingLink(wrong), null, wrong)
})

test('a lead hands work to its own provider only: a search, a light and a strong model from what Settings allow', async () => {
  const { DEFAULT_SUBAGENT_POLICY, subagentChoices, workModelsFor } = await import('./index.js')
  const all = subagentChoices(DEFAULT_SUBAGENT_POLICY, 'wren')
  assert.deepEqual(workModelsFor('claude', all), {
    search: { model: 'claude-haiku-5-5', effort: 'high' },
    light: { model: 'claude-sonnet-5-6', effort: 'high' },
    strong: { model: 'claude-opus-5-6', effort: 'high' },
  })
  // The newest of a family, and no search tier of its own: the light model searches too.
  assert.deepEqual(workModelsFor('codex', all), {
    search: { model: 'gpt-6-luna', effort: 'high' },
    light: { model: 'gpt-6-luna', effort: 'high' },
    strong: { model: 'gpt-6.2-sol', effort: 'high' },
  })
  // A weight whose family is not allowed takes the next heavier one, never another provider's model.
  const noHaiku = subagentChoices(DEFAULT_SUBAGENT_POLICY, 'wren', ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6'])
  assert.deepEqual(workModelsFor('claude', noHaiku), {
    search: { model: 'claude-opus-5-6', effort: 'high' },
    light: { model: 'claude-opus-5-6', effort: 'high' },
    strong: { model: 'claude-opus-5-6', effort: 'high' },
  })
  // A line-up without families runs everything on its default model, at the highest level left.
  const lowOnly = subagentChoices({ ...DEFAULT_SUBAGENT_POLICY, efforts: ['low', 'medium'] }, 'wren')
  const grok = workModelsFor('grok', lowOnly)
  assert.deepEqual(grok, { search: grok?.strong, light: grok?.strong, strong: { model: 'grok-4.7', effort: 'medium' } })
  // No model of its own provider allowed: nothing to hand work to.
  assert.equal(workModelsFor('claude', all.filter((choice) => choice.driver !== 'claude')), undefined)
  assert.equal(workModelsFor('antigravity', all), undefined)
})

test('a model turned off in Settings, Models is refused by the subagent policy and left out of its choices', async () => {
  const { DEFAULT_SUBAGENT_POLICY, checkSubagentChoice, subagentChoices } = await import('./index.js')
  const off = ['claude-haiku-5-5']
  assert.deepEqual(checkSubagentChoice(DEFAULT_SUBAGENT_POLICY, 'wren', 'claude-haiku-5-5', 'high', off), {
    ok: false, reason: 'claude-haiku-5-5 is turned off in Settings, Models.',
  })
  assert.equal(checkSubagentChoice(DEFAULT_SUBAGENT_POLICY, 'wren', 'claude-sonnet-5-5', 'high', off).ok, true)
  const models = subagentChoices(DEFAULT_SUBAGENT_POLICY, 'wren', off).map((choice) => choice.model)
  assert.equal(models.includes('claude-haiku-5-5'), false)
  assert.equal(models.includes('claude-sonnet-5-5'), true)
})

test('the reviewers save any model that reviews, each once at an effort it runs, and an old record reads the defaults', async () => {
  const { DEFAULT_SUBAGENT_POLICY, SubagentPolicySchema, normalizeReviewers } = await import('./index.js')
  const valid = (reviewers: unknown) => SubagentPolicySchema.safeParse({ ...DEFAULT_SUBAGENT_POLICY, reviewers }).success
  assert.deepEqual(DEFAULT_SUBAGENT_POLICY.reviewers, [
    { model: 'gpt-6.2-sol', effort: 'high' }, { model: 'grok-4.7', effort: 'high' },
  ])
  // Any provider that reviews, Claude included, at a level the model runs.
  assert.equal(valid([{ model: 'claude-opus-5-5', effort: 'max' }, { model: 'gpt-6.1-terra', effort: 'xhigh' }]), true)
  assert.equal(valid([{ model: 'grok-4.7', effort: 'high' }]), true)
  assert.equal(valid([]), false)
  assert.equal(valid([{ model: 'grok-4.7', effort: 'high' }, { model: 'grok-4.7', effort: 'low' }]), false)
  assert.equal(valid([{ model: 'grok-4.7', effort: 'max' }]), false)
  // An account's own model stands without its list, as after a restart, and never becomes a default.
  const neon = { model: 'antigravity:gemini-4-neon', effort: 'xhigh' }
  assert.equal(valid([neon]), true)
  assert.deepEqual(normalizeReviewers([neon]), [neon])
  assert.equal(valid([{ model: 'gpt-9-imaginary', effort: 'high' }]), false)
  assert.deepEqual(normalizeReviewers(undefined), DEFAULT_SUBAGENT_POLICY.reviewers)
  // A family saved before 2026-12-10 reads as its newest model; a dropped model leaves.
  assert.deepEqual(normalizeReviewers([
    { family: 'cursor-grok', effort: 'medium' }, { family: 'astra', effort: 'high' }, { family: 'muse', effort: 'high' },
    { family: 'sol', effort: 'low' }, { family: 'grok', effort: 'max' }, { model: 'gpt-9-imaginary', effort: 'high' }, { model: 'claude-opus-5-5', effort: 'xhigh' },
  ]), [
    { model: 'grok-4.7', effort: 'medium' }, { model: 'gpt-6.2-sol', effort: 'low' }, { model: 'claude-opus-5-5', effort: 'xhigh' },
  ])
  assert.deepEqual(normalizeReviewers([{ model: 'gpt-9-imaginary', effort: 'high' }]), DEFAULT_SUBAGENT_POLICY.reviewers)
})

test('a reviewer is unavailable with the Settings reason when its model or effort cannot run', async () => {
  const { DEFAULT_SUBAGENT_POLICY, reviewerAvailability } = await import('./index.js')
  const sol = { model: 'gpt-6.2-sol', effort: 'high' } as const
  assert.deepEqual(reviewerAvailability(DEFAULT_SUBAGENT_POLICY, sol), { available: true })
  assert.deepEqual(reviewerAvailability(DEFAULT_SUBAGENT_POLICY, sol, ['gpt-6.2-sol']), {
    available: false, reason: 'Turned off in Settings, Models.',
  })
  assert.deepEqual(reviewerAvailability({ ...DEFAULT_SUBAGENT_POLICY, models: ['grok-4.7'] }, sol), {
    available: false, reason: 'Not allowed for subagents above.',
  })
  assert.deepEqual(reviewerAvailability({ ...DEFAULT_SUBAGENT_POLICY, efforts: ['low', 'medium'] }, sol), {
    available: false, reason: 'High effort is not allowed above.',
  })
})

test('Settings keeps one model on, and a provider switch lands on a model still on', async () => {
  const { CATALOG_DRIVERS, HouseSettingsSchema, MODELS, everyModelOff, landingModel } = await import('./index.js')
  const all = CATALOG_DRIVERS.flatMap((driver) => MODELS[driver].map((option) => option.value))
  assert.equal(everyModelOff(all), true)
  assert.equal(everyModelOff(all.slice(1)), false)
  assert.deepEqual(HouseSettingsSchema.parse({}).disabledModels, [])
  assert.equal(landingModel('grok'), 'grok-4.7')
  assert.equal(landingModel('grok', ['grok-4.7']), 'grok-4.5')
  assert.equal(landingModel('grok', ['grok-4.5', 'grok-4.6', 'grok-4.7']), 'grok-4.7')
})

test('settings saved before keep awake existed read it as off, and only a known mode saves', async () => {
  const { HouseSettingsSchema } = await import('./index.js')
  const saved = { autoSettleDays: 2, archiveRetentionDays: 10, attachmentRetentionDays: 7, backupRetentionDays: 14, disabledModels: [] }
  assert.equal(HouseSettingsSchema.parse(saved).keepAwake, 'off')
  assert.equal(HouseSettingsSchema.parse({ ...saved, keepAwake: 'working' }).keepAwake, 'working')
  assert.equal(HouseSettingsSchema.safeParse({ ...saved, keepAwake: 'sometimes' }).success, false)
})

test('settings saved before the notch status surface existed read it as off', async () => {
  const { HouseSettingsSchema } = await import('./index.js')
  const saved = { autoSettleDays: 2, archiveRetentionDays: 10, attachmentRetentionDays: 7, backupRetentionDays: 14, disabledModels: [] }
  assert.equal(HouseSettingsSchema.parse(saved).notchStatus, false)
  assert.equal(HouseSettingsSchema.parse({ ...saved, notchStatus: true }).notchStatus, true)
})

test('a new conversation whose default model is off starts on a model that is on', async () => {
  const { MODELS, NEW_SINGLE_CHAT_DEFAULT, runtimeOn, workSingleDefault } = await import('./index.js')
  assert.equal(runtimeOn(NEW_SINGLE_CHAT_DEFAULT, []), NEW_SINGLE_CHAT_DEFAULT)
  const sameProvider = workSingleDefault([], ['claude-opus-5-5'])
  assert.equal(sameProvider.driver, 'claude')
  assert.notEqual(sameProvider.model, 'claude-opus-5-5')
  assert.equal(sameProvider.effort, 'high')
  const nextProvider = runtimeOn({ ...NEW_SINGLE_CHAT_DEFAULT, speed: 'fast' }, MODELS.claude.map((option) => option.value))
  assert.equal(nextProvider.driver, 'codex')
  assert.equal(nextProvider.speed, undefined)
})

test('a house settings record saved before the search engine existed reads google, and an unknown engine is refused', async () => {
  const { HouseSettingsSchema } = await import('./index.js')
  const saved = { autoSettleDays: 3, archiveRetentionDays: 10, attachmentRetentionDays: 7, backupRetentionDays: 14, memoryDir: null, knowledgeDir: null, disabledModels: [] }
  assert.equal(HouseSettingsSchema.parse(saved).browserSearchEngine, 'google')
  assert.equal(HouseSettingsSchema.parse({ ...saved, browserSearchEngine: 'kagi' }).browserSearchEngine, 'kagi')
  assert.equal(HouseSettingsSchema.safeParse({ ...saved, browserSearchEngine: 'unknown-engine' }).success, false)
})

test('a house settings record saved before dictation existed reads its defaults, and an unknown model or language is refused', async () => {
  const { HouseSettingsSchema } = await import('./index.js')
  const saved = { autoSettleDays: 2, archiveRetentionDays: 10, attachmentRetentionDays: 7, backupRetentionDays: 14, memoryDir: null, knowledgeDir: null, disabledModels: [], keepAwake: 'off', browserSearchEngine: 'google' }
  const old = HouseSettingsSchema.parse(saved)
  assert.equal(old.dictationModel, 'whisper-turbo')
  assert.equal(old.dictationLanguage, 'auto')
  assert.equal(old.dictationMicrophone, '')
  const chosen = HouseSettingsSchema.parse({ ...saved, dictationModel: 'parakeet-tdt-v3', dictationLanguage: 'nl', dictationMicrophone: 'usb-mic-1' })
  assert.equal(chosen.dictationModel, 'parakeet-tdt-v3')
  assert.equal(chosen.dictationLanguage, 'nl')
  assert.equal(chosen.dictationMicrophone, 'usb-mic-1')
  assert.equal(HouseSettingsSchema.safeParse({ ...saved, dictationModel: 'nope' }).success, false)
  assert.equal(HouseSettingsSchema.safeParse({ ...saved, dictationLanguage: 'fr' }).success, false)
})

test('a reaction is exactly one emoji, joined, toned and flagged ones included', () => {
  for (const emoji of ['👍', '❤️', '👍🏽', '👨‍👩‍👧', '🇳🇱', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '❤️‍🔥', '🧑🏽‍💻']) assert.equal(isReactionEmoji(emoji), true, emoji)
  for (const value of ['👍🎉', '1👍', 'yes', '1', '', '👍 ', '🇳', '#', '😀🏽', Array(12).fill('👍').join('\u200D')]) assert.equal(isReactionEmoji(value), false, value)
})

test('the canvas messages carry design summaries with their frames and one body, and refuse a revision that is not a positive integer', async () => {
  const { ClientMessageSchema, ServerMessageSchema } = await import('./index.js')
  const place = { id: 'frame1', title: 'Card', x: 0, y: 0, width: 400, height: 300 }
  const summary = { id: 'design1', title: 'Cards', revision: 3, undo: true, redo: false, frames: [place, { ...place, id: 'frame2', x: 480 }] }
  assert.equal(ClientMessageSchema.safeParse({ type: 'get_canvas_designs', chatId: 'chat', requestId: 'r1' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'get_canvas_design', designId: '' }).success, false)
  const pushed = { type: 'canvas_designs', chatId: 'chat', designs: [summary], first: true }
  assert.deepEqual(ServerMessageSchema.parse(pushed), pushed)
  assert.equal(ServerMessageSchema.safeParse({ ...pushed, first: false }).success, false)
  assert.equal(ServerMessageSchema.safeParse({ ...pushed, designs: [{ ...summary, revision: 0 }] }).success, false)
  assert.equal(ServerMessageSchema.safeParse({ ...pushed, designs: [{ ...summary, frames: [{ ...place, x: 0.5 }] }] }).success, false)
  const body = { type: 'canvas_design', designId: 'design1', design: { id: 'design1', title: 'Cards', revision: 3, frames: [{ ...place, style: '', tree: { roots: [] } }] } }
  assert.deepEqual(ServerMessageSchema.parse(body), body)
  assert.equal(ServerMessageSchema.safeParse({ ...body, design: null }).success, true)
})

test('a canvas step names one design and undo or redo', async () => {
  const { ClientMessageSchema } = await import('./index.js')
  const step = { type: 'step_canvas_design', designId: 'design1', direction: 'undo', requestId: 'r1' }
  assert.deepEqual(ClientMessageSchema.parse(step), step)
  assert.equal(ClientMessageSchema.safeParse({ ...step, direction: 'redo' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ ...step, direction: 'back' }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ ...step, designId: '' }).success, false)
})

test('designs are made, saved, moved and listed with their folders', async () => {
  const { ClientMessageSchema, ServerMessageSchema } = await import('./index.js')
  assert.equal(ClientMessageSchema.safeParse({ type: 'create_canvas_design', chatId: null, requestId: 'r1' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'create_canvas_design', chatId: null, folderId: 'folder1' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'create_canvas_design', requestId: 'r1' }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ type: 'remove_canvas_design', designId: 'design1' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'move_canvas_design', designId: 'design1', folderId: null }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'rename_canvas_design', designId: 'design1', title: '   ' }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ type: 'create_canvas_folder', name: 'Clients' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'rename_canvas_folder', folderId: 'folder1', name: 'x'.repeat(81) }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ type: 'remove_canvas_folder', folderId: 'folder1' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ type: 'get_canvas_overview' }).success, true)
  const save = { type: 'save_canvas_design', designId: 'design1', editId: 'e1', baseRevision: 1, frames: [{}] }
  assert.equal(ClientMessageSchema.safeParse(save).success, true)
  assert.equal(ClientMessageSchema.safeParse({ ...save, frames: [] }).success, false)
  const summary = { id: 'design1', title: 'Cards', revision: 3, undo: false, redo: false, frames: [] }
  const overview = { type: 'canvas_overview', designs: [{ ...summary, chatId: null, folderId: null, savedAt: 'now' }, { ...summary, chatId: 'chat', folderId: 'folder1', savedAt: 'now' }], folders: [{ id: 'folder1', name: 'Manor', projectId: 'p1' }] }
  assert.equal(ServerMessageSchema.safeParse(overview).success, true)
  assert.equal(ServerMessageSchema.safeParse({ ...overview, designs: [summary] }).success, false)
  assert.equal(ServerMessageSchema.safeParse({ type: 'canvas_design_created', designId: 'design1', requestId: 'r1' }).success, true)
})

test('a canvas picture is asked of one window with the frame and answered within its caps', async () => {
  const { CANVAS_PICTURE_MAX_CHARS, ClientMessageSchema, ServerMessageSchema } = await import('./index.js')
  const frame = { id: 'frame1', title: 'Card', width: 400, height: 300, revision: 3, style: '', tree: { roots: [] } }
  const request = { type: 'canvas_picture_request', requestId: 'p1', frame }
  assert.deepEqual(ServerMessageSchema.parse(request), request)
  assert.equal(ServerMessageSchema.safeParse({ ...request, frame: undefined }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ type: 'canvas_host_ready' }).success, true)
  const answer = { type: 'canvas_picture', requestId: 'p1', ok: true, picture: 'data:image/png;base64,AAAA', scale: 0.5 }
  assert.deepEqual(ClientMessageSchema.parse(answer), answer)
  assert.equal(ClientMessageSchema.safeParse({ type: 'canvas_picture', requestId: 'p1', ok: false, error: 'The image did not load' }).success, true)
  assert.equal(ClientMessageSchema.safeParse({ ...answer, picture: 'a'.repeat(CANVAS_PICTURE_MAX_CHARS + 1) }).success, false)
  assert.equal(ClientMessageSchema.safeParse({ type: 'canvas_picture', requestId: 'p1', ok: false, error: 'x'.repeat(501) }).success, false)
})

test('a layer quote points at one layer of a frame, within its bounds, and reads as its words or its kind', async () => {
  const { InlineQuoteSchema, quoteExcerpt, quoteText } = await import('./index.js')
  const layer = { kind: 'layer', frameId: 'frame1', layerId: 'l7', frameTitle: 'Pricing card', label: 'Heading', text: 'Choose a plan that fits' }
  assert.deepEqual(InlineQuoteSchema.parse(layer), layer)
  assert.equal(InlineQuoteSchema.safeParse({ ...layer, frameTitle: '', text: '' }).success, true)
  for (const wrong of [{ layerId: '' }, { frameId: 'x'.repeat(201) }, { frameTitle: 'x'.repeat(201) }, { label: '' }, { label: 'x'.repeat(61) }, { text: 'x'.repeat(1001) }]) {
    assert.equal(InlineQuoteSchema.safeParse({ ...layer, ...wrong }).success, false, JSON.stringify(wrong))
  }
  const parsed = InlineQuoteSchema.parse(layer)
  assert.equal(quoteText(parsed), 'Choose a plan that fits')
  assert.equal(quoteExcerpt(parsed), 'Choose a plan that…')
  const empty = InlineQuoteSchema.parse({ ...layer, label: 'Image', text: '' })
  assert.equal(quoteText(empty), 'Image')
  assert.equal(quoteExcerpt(empty), 'Image')
})

test('a project thread message names Sessions by number, and the id rides in its list', () => {
  const one = { chatId: 'chat-a', title: 'Fix login' }
  const two = { chatId: 'chat-b', title: 'Fix login' }
  // Removed pills drop out, a Session named twice keeps one entry, numbers follow reading order.
  assert.deepEqual(compactSessionRefs('Send to [Session #2] and [Session #3], see [Session #2]', [one, two, one]), {
    text: 'Send to [Session #1] and [Session #2], see [Session #1]',
    sessions: [two, one],
  })
  // A number past the list is prose.
  assert.deepEqual(sessionRefSpans('[Session #1] [Session #4]', 1), [{ start: 0, end: 12, number: 1 }])
  assert.equal(withSessionTitles('Read [Session #1] please', [one]), 'Read @Fix login please')
  const sent = ClientMessageSchema.parse({ type: 'send_message', chatId: 'thread', text: 'Read [Session #1]', sessions: [one] })
  assert.deepEqual(sent.type === 'send_message' && sent.sessions, [one])
  assert.equal(ClientMessageSchema.safeParse({ type: 'send_message', chatId: 'thread', text: 'x', sessions: [{ chatId: '', title: 'x' }] }).success, false)
  assert.equal(SessionMentionsSchema.safeParse(Array.from({ length: MAX_MESSAGE_SESSIONS + 1 }, () => one)).success, false)
  const event = ThreadEventSchema.parse({ id: 'e1', ts: 1, type: 'user_message', text: 'Read [Session #1]', mentions: [], sessions: [one] })
  assert.deepEqual(event.type === 'user_message' && event.sessions, [one])
})

test('another brand under Grok Build is the user\'s own choice, never one Manor makes', async () => {
  const { AutoRuleSchema, DEFAULT_SUBAGENT_POLICY, SubagentPolicySchema, checkSubagentChoice, contextWindowFor, driverForModel, effortsFor, landingModel, modelLabel, normalizeReviewers, reviewerAvailability, runtimeOn, setGrokModels, subagentChoices } = await import('./index.js')
  const muse = 'grok:muse-wonder-1.0'
  const policy = { ...DEFAULT_SUBAGENT_POLICY, models: [...DEFAULT_SUBAGENT_POLICY.models, muse], reviewers: [{ model: muse, effort: 'high' as const }] }
  setGrokModels([{ value: muse, label: 'Muse Wonder', efforts: ['high'], contextTokens: 400_000 }])
  try {
    assert.equal(driverForModel(muse), 'grok')
    assert.equal(modelLabel('grok', muse), 'Muse Wonder')
    assert.deepEqual(effortsFor('grok', muse).map((option) => option.value), ['high'])
    assert.equal(contextWindowFor('grok', muse), 400_000)
    assert.equal(AutoRuleSchema.safeParse({ description: 'Work', driver: 'grok', model: muse, effort: 'high' }).success, false)
    assert.equal(normalizeReviewers([{ family: 'grok', effort: 'high' }])[0]?.model, 'grok-4.7')
    assert.equal(subagentChoices(DEFAULT_SUBAGENT_POLICY, 'sage').some((choice) => choice.model === muse), false)
    assert.equal(checkSubagentChoice(policy, 'sage', muse, 'high').ok, true)
    // Every Grok model turned off: a new conversation goes to another provider, not to Muse.
    const off = ['grok-4.5', 'grok-4.6', 'grok-4.7']
    assert.equal(landingModel('grok', off), 'grok-4.7')
    assert.equal(runtimeOn({ driver: 'grok', model: 'grok-4.7', effort: 'high' }, off).driver, 'claude')
    assert.equal(runtimeOn({ driver: 'grok', model: muse, effort: 'high' }, off).model, muse)
  } finally {
    setGrokModels([])
  }
  // Gone from the account: the saved settings still load, and the model is refused where it would run.
  assert.equal(SubagentPolicySchema.safeParse(policy).success, true)
  assert.deepEqual(normalizeReviewers(policy.reviewers), policy.reviewers)
  assert.equal(reviewerAvailability(policy, policy.reviewers[0]!).available, false)
  assert.equal(checkSubagentChoice(policy, 'sage', muse, 'high').ok, false)
  assert.equal(modelLabel('grok', muse), 'muse-wonder-1.0')
})

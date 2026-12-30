import { option, type McpToolServer } from './stdio.js'
import { DROP_TOOL_NAME, ORDER_TOOL_NAME, PLAN_TOOL_NAME, WORK_TOOL_INPUTS, WORK_TOOL_NAME, isWorkToolName, type WorkToolRoom } from '../workTool.js'
import { isRecord } from '../isRecord.js'
import { BRIEF_TEST_RULE } from '../trackTestBudget.js'
import { PROJECT_ICONS } from '@manor/contracts'
import { z } from 'zod/v4'

/** A Track may first finish starting a Session, worktree included. */
const WORK_BROKER_TIMEOUT_MS = 45_000

const startWork = {
  name: WORK_TOOL_NAME,
  description:
    'Propose one project Session assignment; Accept creates its thread in the mode the user chooses. Call once per separate assignment when the user requests a split or forwards work with @work. ' +
    'Use this instead of an in-Chat @mention when they name another persona as implementer. ' +
    'Write a short title, a one-sentence summary of the goal, and a mode-neutral task written as a brief (outcome, done, constraints, stop points). For an explicit handoff, do not research the codebase first; for a code change the Chat surfaced, investigate only enough to brief it. ' +
    'Put persona assignments only in firstExecutor and supportingPersonas, never in task. Single uses the chosen model; Multiple starts the proposed executor. Do not put Accept, navigation or persona-start instructions in task. You remain the author. ' +
    'Supporting personas are a starting team, not automatic participants. ' +
    'When screenshots or a mockup from this conversation carry the design, attach them with attachments; the Session sees only the task and what you attach. ' +
    'To revise a proposal, call again with the same assignmentKey: while the earlier one still awaits Accept, the new call replaces it as the next version (v2, v3) and the user sees only the newest card, so never ask them to reject the old one. After they accepted or rejected it, the same key starts a new proposal. ' +
    'A change to work a Session of that project is already doing, such as a correction or an addition to its result, is a follow-up: set session to that Session\'s title and write task as the message it gets. Accept then sends it into that Session with its attachments, through the project thread, and starts no new Session. New or unrelated work leaves session out. ' +
    'From a running Session, propose only separate work outside its own goal: the card goes to that project\'s thread, marked as coming from the Session, and the Session carries on without waiting for Accept. At most 3 per Session turn.',
  inputSchema: {
    type: 'object',
    properties: {
      assignmentKey: { type: 'string', minLength: 1, maxLength: 100, description: 'Stable short key for this assignment, e.g. quote-replies. Use distinct keys for separate assignments from the same source turn; reuse the exact key on every retry and revision, even if title or briefing changes. A revision replaces the pending proposal with that key.' },
      project: { type: 'string', description: 'Stable project id or exact visible project name. Leave it out in a project thread or a Session: the card always lands in that project.' },
      title: { type: 'string', description: 'Short Session title.' },
      task: { type: 'string', minLength: 1, maxLength: 40000, description: 'Self-contained brief independent of executor or mode, scaled to the work: the whole requested outcome with decisions already made and no added scope; done in observable terms (the result and the checks that matter); constraints that change the work, with assumptions marked as assumptions; and stop points only for a blocking decision or an unauthorized irreversible action. A single-pass task stays a few lines. Self-contained means what to do: for background that lives in a memory card or document, name its absolute path with a one-line gist instead of pasting it. No persona assignments, Accept steps or instructions to start/confirm a persona. For handoff tests, verify the accepted session mode. Do not research the repo for an explicit handoff.' },
      summary: { type: 'string', minLength: 1, maxLength: 300, description: 'One plain sentence naming the goal, shown on the proposal card before Accept. No paths, ids or persona names.' },
      firstExecutor: { type: 'string', description: 'Stable persona id or exact visible name of the proposed first executor for Multiple. Must be yourself or a Session persona on your mention allowlist. If you stay in chat, name any Session persona; your own allowlist does not apply. Omit for legacy lead routing.' },
      supportingPersonas: {
        type: 'array', items: { type: 'string' }, maxItems: 8,
        description: 'Optional stable persona ids or exact visible names on the lead\'s current mention allowlist (yours, unless you stay in chat and firstExecutor leads).',
      },
      // No enum: a provider session keeps the definition it loaded first, so a list here goes stale.
      provider: { type: 'string', description: 'The provider of the Single runtime this card opens on, from the current list in your "runtimes" context. An unknown one is refused with the valid list. Give provider, model, effort and runtimeReason together, or none for the workspace default.' },
      model: { type: 'string', description: 'Model id exactly as that list gives it. An unknown id is refused with the valid list.' },
      effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Reasoning effort for that model.' },
      runtimeReason: { type: 'string', minLength: 1, maxLength: 120, description: 'One short clause shown on the card after the runtime, e.g. "small UI change" or "Claude 5h window at 18%".' },
      session: { type: 'string', minLength: 1, maxLength: 200, description: 'Only for a follow-up on work an existing Session of this project is doing: that Session\'s exact title or id. The card shows the user it goes to that Session; Accept sends task and attachments into it as their message, and no new Session starts. An unknown name is refused with the project\'s open Sessions, so you can pick the right one or leave session out. A Session that has already ended turns this into a normal new-Session proposal, which the result says. Leave it out for new or unrelated work, and never use it from a project thread, which has send_to_session.' },
      attachments: {
        type: 'array', items: { type: 'string', minLength: 1, maxLength: 1000 }, maxItems: 8,
        description: 'Images and files from this conversation the Session needs to see, such as the screenshots the user sent and the HTML mockup you delivered when they carry the design. Name an image by the path Manor gave you under attachments/ (e.g. /…/attachments/<id>-0.png), a file the user attached or you delivered with deliver_file by its name or delivered path. The Session receives them as attachments on its kickoff; the card lists them before Accept. At most 8 together; PNG, JPEG or WebP images up to 1.5 MB, and text files (HTML, Markdown, CSV, JSON) up to 200 KB. PDFs, Word files and other binaries cannot go along. Do not attach files the task does not depend on.',
      },
    },
    required: ['assignmentKey', 'title', 'task'],
    additionalProperties: false,
  },
} as const

const shared = startWork.inputSchema.properties
const FILES = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 500 }, maxItems: 50, description: 'Files or folders of the project this Session will change, relative to its folder. Manor runs Sessions that name the same ones one after another, so name them as well as you can.' } as const

/** `start_work` in a Session of a Track: no card, but bound to the approved goal. */
const addFromSession = {
  name: WORK_TOOL_NAME,
  description:
    'Add one Session to this Track, within the goal the user approved. It needs no Accept: Manor puts it on the list and starts it in its own worktree when its dependencies and the limit of its provider allow. ' +
    'Copy into serves the words of the approved goal it serves; a call that quotes nothing from the goal is refused. Work outside the goal is not for this tool. ' +
    'Call it again with the key of a Session that could not start to try that one again.',
  inputSchema: {
    type: 'object',
    properties: {
      assignmentKey: { type: 'string', minLength: 1, maxLength: 100, description: 'Stable short key of the new Session, e.g. scroll-hitch. Reuse it on a retry.' },
      title: shared.title,
      summary: { type: 'string', minLength: 1, maxLength: 300, description: 'One plain sentence saying what the Session does. It shows in the Track. No paths, ids or persona names.' },
      why: { type: 'string', minLength: 1, maxLength: 300, description: 'One plain sentence saying why the goal needs it now. It shows in the Track.' },
      serves: { type: 'string', minLength: 1, maxLength: 1000, description: 'The words of the approved goal this Session serves, copied exactly.' },
      task: shared.task,
      after: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 20, description: 'Keys of Sessions of this Track it builds on. It starts once those are confirmed and in the base, or dropped.' },
      files: FILES,
      provider: { type: 'string', description: 'The provider of its model, from your "runtimes" context. Give provider, model and effort together, or none for the workspace default.' },
      model: shared.model,
      effort: shared.effort,
      attachments: shared.attachments,
    },
    required: ['assignmentKey', 'title', 'summary', 'why', 'serves', 'task'],
    additionalProperties: false,
  },
} as const

const ASKED = { type: 'string', minLength: 1, maxLength: 1000 } as const

/** The same in the Track's own chat, where the user's message approves work as the goal does. */
const addSession = {
  name: WORK_TOOL_NAME,
  description:
    'Add one Session to this Track without a card, for work the user asks for in this turn or the approved goal needs. Manor starts it in its own worktree when its order and the limit of its provider allow. ' +
    'Quote what it is for: in asked the words of the user\'s message, or in serves the words of the approved goal. In a turn Manor started only serves counts. ' +
    'With the key of a Session that is still planned, and asked, it changes that one: task then holds only the change, which Manor puts under its brief, and what you leave out stays. With the key of one that could not start it tries again.',
  inputSchema: {
    ...addFromSession.inputSchema,
    properties: {
      ...addFromSession.inputSchema.properties,
      why: { type: 'string', minLength: 1, maxLength: 300, description: 'One plain sentence saying why it is needed now. It shows in the Track.' },
      asked: { ...ASKED, description: 'The words of the user\'s message in this turn that ask for this work, copied exactly.' },
      after: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 20, description: 'Keys of the Sessions it waits for: it needs their result, or what the user has yet to approve there. A finished one you just sent back to work counts too. Leave it out for work that can run beside the rest.' },
    },
    required: ['assignmentKey', 'title', 'summary', 'why', 'task'],
  },
} as const

const planTrack = {
  name: PLAN_TOOL_NAME,
  description:
    'Propose a Track: a temporary thread for one theme that needs several Sessions, with a goal the user approves once. It opens with a goal card; nothing starts before the user accepts it, and after that the Track starts and follows its own Sessions. ' +
    'Inside a Track the same call makes the next version of its goal card, only for when the intended result becomes materially different or the user asks for a new plan: nothing new starts while it waits for them. Give the whole card each time: Sessions that already started stay as they are, and a planned one you leave out is dropped when the user accepts.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 60, description: 'The theme in one to three words, e.g. Performance.' },
      icon: { type: 'string', enum: [...PROJECT_ICONS], description: 'The icon that fits the theme.' },
      goal: { type: 'string', minLength: 1, maxLength: 1000, description: 'What is true when the theme is done, in one to three plain sentences: a result the Sessions can deliver and check, not a score someone else gives. Name who the result is for. The user approves it and every Session must serve it.' },
      sessions: {
        type: 'array', maxItems: 20,
        description: 'The Sessions planned now, in the order to start them; more can join within the goal later. What only the user can decide comes first, in a small Session that asks it: approval of content or facts, or a quick sketch to pick from when a visible change could look several ways. Work that depends on that look waits for it. Only Sessions that build on the answer wait for it. Small changes to the same files are one Session: two that share files are refused unless one builds on the other through after. In a project with Git, Manor checks everything together at the end, so leave that out, and work that needs the merge to main first, such as a production deploy. ' + BRIEF_TEST_RULE,
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', minLength: 1, maxLength: 100, description: 'Stable short key, e.g. long-chats. Keep it across versions of the card.' },
            title: shared.title,
            summary: shared.summary,
            task: shared.task,
            after: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 }, maxItems: 20, description: 'Keys of Sessions this one builds on. It starts once those are confirmed and in the base.' },
            files: FILES,
            provider: { type: 'string', description: 'The provider of its model, from your "runtimes" context, by the user\'s model rules. Give provider, model and effort together, or none for the workspace default. The user can change it on the card.' },
            model: shared.model,
            effort: shared.effort,
            attachments: shared.attachments,
          },
          required: ['key', 'title', 'summary', 'task'],
          additionalProperties: false,
        },
      },
    },
    required: ['title', 'goal', 'sessions'],
    additionalProperties: false,
  },
} as const

const dropSession = {
  name: DROP_TOOL_NAME,
  description: 'Take a planned Session off the list of this Track, or stop one at work. Stopping needs a message of the user in this turn that asks for it or makes that work pointless, quoted in asked. Its chat, changes and worktree stay.',
  inputSchema: {
    type: 'object',
    properties: {
      session: { type: 'string', minLength: 1, maxLength: 200, description: 'Its key or exact title.' },
      why: { type: 'string', minLength: 1, maxLength: 300, description: 'One plain sentence saying why it is no longer needed.' },
      asked: { ...ASKED, description: 'Only to stop a Session at work: the words of the user\'s message that ask for it or make its work pointless, copied exactly.' },
    },
    required: ['session', 'why'],
    additionalProperties: false,
  },
} as const

const orderSessions = {
  name: ORDER_TOOL_NAME,
  description: 'Change what planned Sessions of this Track wait for, without a card. Name only the Sessions whose place changes, all in one call. A Session at work never waits.',
  inputSchema: {
    type: 'object',
    properties: {
      order: {
        type: 'array', minItems: 1, maxItems: 20,
        items: {
          type: 'object',
          properties: {
            session: { type: 'string', minLength: 1, maxLength: 200, description: 'Key or exact title of a planned Session.' },
            after: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 20, description: 'Every Session it waits for from now on, by key. This replaces what it waited for; empty means none.' },
          },
          required: ['session', 'after'],
          additionalProperties: false,
        },
      },
    },
    required: ['order'],
    additionalProperties: false,
  },
} as const

const TOOLS = {
  'project-thread': [startWork, planTrack],
  'track': [addSession, planTrack, dropSession, orderSessions],
  'work-session': [addFromSession],
} as const satisfies Record<WorkToolRoom, readonly unknown[]>

const TRACK_INSTRUCTIONS = 'This chat belongs to a Track whose goal the user approves once. start_work adds a Session without a card, for that goal or for what the user asks here; plan_track is for a different goal.'

export function workMcpServer(argv: readonly string[]): McpToolServer {
  const brokerUrl = option('--broker-url', argv)
  const room = argv.includes('--room') ? option('--room', argv) as WorkToolRoom : undefined
  const inTrack = room === 'track' || room === 'work-session'
  return {
    name: 'manor-work',
    tools: room === undefined ? [startWork] : TOOLS[room],
    failureMessage: 'The session handoff failed.',
    instructions: inTrack ? TRACK_INSTRUCTIONS : 'For an explicit request to carry work out in a named project, call start_work in this turn with a mode-neutral task brief: the requested outcome, done in observable terms, constraints, and real stop points. When the assignment has dependent steps, several deliverables, or may outlast one session, first confirm your restatement of the user\'s goals and the problem they are solving through ask_user, confirming option first, then call start_work in the same turn with their correction folded in, asking for the correction first when they only say it is not quite right; if they decline, do not call it. Keep persona assignment out of task; use firstExecutor and supportingPersonas. For an explicit handoff, do not research the repo for the kickoff. A bug fix or code change the Chat surfaced is never edited in the Chat; investigate only enough to brief it, then call start_work. Set firstExecutor to the initial implementer; put other team members in supportingPersonas. One source turn may propose several Session assignments: call once per assignment with distinct stable assignmentKey values and self-contained tasks. Retry each assignment with its original key. @work is a destination, never a persona. Forward new or previously discussed assignments using relevant chat context. Infer the project from that context; ask only when ambiguous. Accept composes the kickoff and starts the chosen Single model or Multiple executor. The task runs after Accept; never ask it to accept again or verify a predetermined persona. When the user asks for a change to work a Session is already doing, propose it as a follow-up with session set to that Session, not as a new Session; the follow-up needs no firstExecutor.',
    async callTool(rawName, arguments_, capability) {
      if (typeof rawName !== 'string' || !isWorkToolName(rawName)) throw new Error(`Unknown tool ${rawName}.`)
      const parsed = WORK_TOOL_INPUTS[rawName].safeParse(arguments_)
      // Bots call these tools from memory, so the refusal says which field is wrong.
      if (!parsed.success) throw new Error(`${rawName} received invalid fields. ${z.prettifyError(parsed.error)}`)
      const response = await fetch(rawName === WORK_TOOL_NAME ? brokerUrl : `${brokerUrl}?tool=${rawName}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-manor-work-capability': capability },
        body: JSON.stringify(parsed.data),
        signal: AbortSignal.timeout(WORK_BROKER_TIMEOUT_MS),
      })
      const payload: unknown = await response.json().catch(() => undefined)
      if (!response.ok) throw new Error(isRecord(payload) && typeof payload.error === 'string' ? payload.error : `Session broker returned HTTP ${response.status}.`)
      return [{ type: 'text', text: JSON.stringify(isRecord(payload) ? payload.result : undefined) }]
    },
  }
}

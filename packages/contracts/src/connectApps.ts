import { z } from 'zod/v4'

/**
 * The apps Manor connects itself, without Composio: a sign-in at the app's own MCP
 * server, or one macOS permission for the two Apple apps. The registry row is the
 * record of a connection; this list only says what is offered and how the row reads.
 */
export interface ConnectApp {
  id: string
  name: string
  /** The app's own MCP server. The Apple apps have none: they are read on this Mac. */
  url?: string
  /** The row's description, which bots read as what the connector does. */
  description?: string
}

export const CONNECT_APPS = [
  { id: 'apple-calendar', name: 'Apple Calendar' },
  { id: 'apple-reminders', name: 'Apple Reminders' },
  { id: 'notion', name: 'Notion', url: 'https://mcp.notion.com/mcp', description: 'Search, read and edit the user’s Notion pages and databases.' },
  { id: 'granola', name: 'Granola', url: 'https://mcp.granola.ai/mcp', description: 'Search and read the user’s Granola meeting notes.' },
  { id: 'figma', name: 'Figma', url: 'https://mcp.figma.com/mcp' },
  { id: 'miro', name: 'Miro', url: 'https://mcp.miro.com/', description: 'Read the user’s Miro boards and add to them.' },
  { id: 'linear', name: 'Linear', url: 'https://mcp.linear.app/mcp', description: 'Read and edit the user’s Linear issues, projects and comments.' },
  { id: 'todoist', name: 'Todoist', url: 'https://ai.todoist.net/mcp', description: 'Read and edit the user’s Todoist tasks and projects.' },
  { id: 'canva', name: 'Canva', url: 'https://mcp.canva.com/mcp', description: 'Find, read and create the user’s Canva designs.' },
  { id: 'dropbox', name: 'Dropbox', url: 'https://mcp.dropbox.com/mcp', description: 'Find and read the user’s Dropbox files.' },
  { id: 'airtable', name: 'Airtable', url: 'https://mcp.airtable.com/mcp', description: 'Read and edit the user’s Airtable bases.' },
] as const satisfies readonly ConnectApp[]
export type ConnectAppId = (typeof CONNECT_APPS)[number]['id']

/** `blocked` is a macOS permission the user has to switch on in System Settings. */
export const AppConnectionStateSchema = z.enum(['idle', 'waiting', 'connected', 'failed', 'blocked'])
export type AppConnectionState = z.infer<typeof AppConnectionStateSchema>

/** One app as this Mac has it now. An app added by address has that address as its id. */
export const AppConnectionSchema = z.object({
  id: z.string().min(1).max(2_000),
  name: z.string().min(1).max(300),
  state: AppConnectionStateSchema,
  reason: z.string().max(500).optional(),
  /** The registry row, once connected. */
  serverId: z.string().optional(),
})
export type AppConnection = z.infer<typeof AppConnectionSchema>

const requestId = { requestId: z.string().min(1).max(120).optional() }

export const ConnectAppsClientMessageSchemas = [
  /** Asks for the list, and reads the macOS permissions again. */
  z.object({ type: z.literal('list_app_connections') }),
  /**
   * The user's click on Connect or Allow. `app` is a catalogue id or an MCP address.
   * With `botId` the connected app is attached to that bot. Acknowledged once the
   * attempt runs; how it went follows in `app_connections`.
   */
  z.object({ type: z.literal('connect_app'), app: z.string().trim().min(1).max(2_000), botId: z.string().min(1).optional(), ...requestId }),
  z.object({ type: z.literal('cancel_app'), app: z.string().min(1).max(2_000) }),
] as const

/** Sent on connect and after every change. */
export const AppConnectionsMessageSchema = z.object({ type: z.literal('app_connections'), apps: z.array(AppConnectionSchema) })

export const ONBOARDING_STEPS = ['you', 'subscriptions', 'bot', 'connect', 'permissions'] as const
export const OnboardingStepSchema = z.enum(ONBOARDING_STEPS)
export type OnboardingStep = z.infer<typeof OnboardingStepSchema>

/** How far the onboarding got and what it was told, so a restart comes back to the same place. */
export const OnboardingProgressSchema = z.object({
  step: OnboardingStepSchema,
  /** What the user does, and the language bots answer in; empty is the language they write in. */
  work: z.string().trim().max(300).default(''),
  language: z.string().trim().max(40).default(''),
  /** The starting point picked for the first bot. */
  job: z.string().max(40).optional(),
})
export type OnboardingProgress = z.infer<typeof OnboardingProgressSchema>

export const OnboardingClientMessageSchemas = [
  /** Whether the memory folder is still Manor's own to fill; answered with `about_you`. */
  z.object({ type: z.literal('get_about_you') }),
  /** Saves the name and writes the answers to the memory folder, only while nobody else wrote there. */
  z.object({
    type: z.literal('save_about_you'),
    name: z.string(),
    work: OnboardingProgressSchema.shape.work,
    language: OnboardingProgressSchema.shape.language,
    ...requestId,
  }),
  /** Ends the onboarding: the bot opens its DM and introduces itself. */
  z.object({ type: z.literal('begin_first_chat'), botId: z.string().min(1), ...requestId }),
] as const

/** `yours`: the folder holds the user's own notes, so Manor writes nothing there. `off`: there is no folder. */
export const AboutYouMessageSchema = z.object({
  type: z.literal('about_you'),
  memory: z.enum(['new', 'yours', 'off']),
  /** Which of the standing files are there. */
  files: z.array(z.string()),
})

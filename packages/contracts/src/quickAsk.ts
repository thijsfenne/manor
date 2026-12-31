import { z } from 'zod/v4'

// The quick ask window's own socket. It stays apart from the main message unions: only
// the desktop shell opens this path, so nothing here reaches a phone or an older client.

export const QUICK_ASK_PATH = '/quick-ask'
/** How long the last closed conversation can still be shown. */
export const QUICK_ASK_KEEP_MS = 10 * 60_000
export const QUICK_ASK_TEXT_MAX = 20_000

const Id = z.string().regex(/^[\w-]{8,64}$/)

export const QuickAskOverSchema = z.object({
  kind: z.enum(['window', 'screen', 'area']),
  app: z.string().max(200).optional(),
  title: z.string().max(400).optional(),
})
/** What a picture shows. App and title are what the app reports, so untrusted text. */
export type QuickAskOver = z.infer<typeof QuickAskOverSchema>

export const QuickAskPictureSchema = z.object({
  dataUrl: z.string().max(2_000_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/),
  over: QuickAskOverSchema,
})
export type QuickAskPicture = z.infer<typeof QuickAskPictureSchema>

export const QuickAskClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ask'),
    conversationId: Id,
    askId: Id,
    botId: z.string().min(1).max(200),
    text: z.string().trim().min(1).max(QUICK_ASK_TEXT_MAX),
    picture: QuickAskPictureSchema.optional(),
    /** A follow-up may only join a conversation the server still holds. */
    followUp: z.boolean(),
  }),
  /** The window opens: bots and settings may have changed since the last time. */
  z.object({ type: z.literal('hello') }),
  z.object({ type: z.literal('stop'), askId: Id }),
  /** The window closed: a running turn stops and the conversation starts to expire. */
  z.object({ type: z.literal('close') }),
  /** Show the last conversation again. */
  z.object({ type: z.literal('reopen'), conversationId: Id }),
  /** Continue in Manor, the only step that stores a conversation. */
  z.object({ type: z.literal('continue'), conversationId: Id }),
])
export type QuickAskClientMessage = z.infer<typeof QuickAskClientMessageSchema>

/** The bot fields a face and a name need, never its character. */
export const QuickAskBotSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  color: z.string(),
  avatar: z.string().optional(),
  avatarShape: z.string().optional(),
  avatarTone: z.number().optional(),
  avatarFinish: z.string().optional(),
  isDefault: z.boolean(),
})
export type QuickAskBot = z.infer<typeof QuickAskBotSchema>

export const QuickAskTurnSchema = z.object({
  askId: z.string(),
  text: z.string(),
  answer: z.string(),
  picture: QuickAskPictureSchema.optional(),
})
export type QuickAskTurn = z.infer<typeof QuickAskTurnSchema>

export const QuickAskLastSchema = z.object({
  conversationId: z.string(),
  botId: z.string(),
  question: z.string(),
  closedAt: z.number(),
})
export type QuickAskLast = z.infer<typeof QuickAskLastSchema>

export const QuickAskServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('house'),
    bots: z.array(QuickAskBotSchema),
    dictation: z.object({ model: z.string(), language: z.string(), microphone: z.string() }),
  }),
  /** The conversation "Show answer" would bring back; null once it is gone. */
  z.object({ type: z.literal('last'), last: QuickAskLastSchema.nullable() }),
  z.object({
    type: z.literal('answer'),
    askId: z.string(),
    status: z.enum(['writing', 'done', 'failed']),
    /** The whole answer so far, or why there is none. */
    text: z.string(),
    /** The conversation is no longer held, so asking again starts a new one. */
    gone: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('conversation'), conversationId: z.string(), botId: z.string(), turns: z.array(QuickAskTurnSchema) }),
  z.object({ type: z.literal('saved'), conversationId: z.string(), chatId: z.string() }),
  z.object({ type: z.literal('save_failed'), message: z.string() }),
])
export type QuickAskServerMessage = z.infer<typeof QuickAskServerMessageSchema>

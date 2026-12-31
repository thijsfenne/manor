import { QUICK_ASK_TEXT_MAX, type QuickAskOver } from '@manor/contracts'

/** What a picture shows, beside its thumbnail: "Preview, Freelance agreement.pdf". */
export function pictureLabel(over: QuickAskOver): string {
  if (over.kind === 'screen') return 'Whole screen, Every open window'
  if (over.kind === 'area') return 'Selected area, Drawn by you'
  return [over.app, over.title].filter((part) => part !== undefined && part !== '').join(', ') || 'This window'
}

/** The empty field, which also says what the bot will see. */
export function placeholder({ bot, over, followUp, listening }: {
  bot: string
  /** The picture that goes along; null without one. */
  over: QuickAskOver | null
  followUp: boolean
  listening: boolean
}): string {
  if (listening) return 'Listening…'
  if (followUp) return 'Ask a follow-up'
  if (over === null) return `Ask ${bot} without a picture`
  return `Ask ${bot} about ${over.kind === 'screen' ? 'your screen' : over.kind === 'area' ? 'this area' : 'this window'}`
}

export function agoInWords(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  return minutes === 0 ? 'Just now' : minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`
}

/** Under "didn't get your question": what went wrong, and that nothing was lost. */
export const failureLine = (reason: string, pictured: boolean): string =>
  `${reason} Your question${pictured ? ' and picture are' : ' is'} still here.`

export const OFFLINE = 'Manor is offline.'

export const TOO_LONG = `This question is too long. Keep it under ${QUICK_ASK_TEXT_MAX.toLocaleString('en-US')} characters.`

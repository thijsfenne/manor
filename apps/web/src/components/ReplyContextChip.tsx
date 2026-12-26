import { ReplyIcon } from '@hugeicons/core-free-icons'
import type { BotConfig, MessageReply } from '@manor/contracts'
import { SourceContextChip } from './PageContextChip'

/** The one message this draft or sent bubble explicitly answers. */
export function ReplyContextChip({
  reply,
  bots,
  appearance,
  onRemove,
}: {
  reply: MessageReply
  bots: readonly BotConfig[]
  appearance?: 'default' | 'composer'
  onRemove?: () => void
}) {
  const name = bots.find((bot) => bot.id === reply.botId)?.name ?? reply.botId
  return <SourceContextChip
    detail={reply.text}
    icon={ReplyIcon}
    name={name}
    removeLabel={`Stop replying to ${name}`}
    title={`${name}\n${reply.text}`}
    {...(appearance === undefined ? {} : { appearance })}
    {...(onRemove === undefined ? {} : { onRemove })}
  />
}

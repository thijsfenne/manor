import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { BotConfig } from '@manor/contracts'
import { Avatar } from './Avatar'
import { Icon } from './Icon'
import { Modal, ModalFooter } from './Modal'
import { Button } from './ui/Button'

/**
 * The personas that work in Sessions. The Bots list holds only chat personas, so
 * this is where one of them is edited, including moving her back to chat, even when
 * she never had a conversation to open the form from.
 */
export function SessionBotsDialog({
  bots,
  onEdit,
  onNewSessionBot,
  onClose,
}: {
  bots: BotConfig[]
  onEdit: (botId: string) => void
  /** The door that opens the bot form preset to a Session bot. */
  onNewSessionBot: () => void
  onClose: () => void
}) {
  const sessionBots = bots.filter((bot) => bot.placement === 'session')
  return (
    <Modal title="Session bots" onClose={onClose}>
      {sessionBots.length === 0 ? (
        <>
          <p className="m-0 text-label text-muted">No bots work in Sessions.</p>
          <ModalFooter>
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <Button
                variant="primary"
                onClick={() => {
                  onClose()
                  onNewSessionBot()
                }}
              >
                Add a session bot
              </Button>
            </div>
          </ModalFooter>
        </>
      ) : (
        <ul className="m-0 -mx-2 flex list-none flex-col p-0">
          {sessionBots.map((bot) => (
            <li key={bot.id}>
              <button
                type="button"
                onClick={() => onEdit(bot.id)}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-2 py-2 text-left hover:bg-surface-2 focus-visible:bg-surface-2"
              >
                <Avatar name={bot.name} color={bot.color} src={bot.avatar} shape={bot.avatarShape} tone={bot.avatarTone} finish={bot.avatarFinish} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium text-text">{bot.name}</span>
                  {bot.description === '' ? null : <span className="block truncate text-[12.5px] text-muted">{bot.description}</span>}
                </span>
                <Icon icon={ArrowRight01Icon} size={15} className="flex-none text-dim" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

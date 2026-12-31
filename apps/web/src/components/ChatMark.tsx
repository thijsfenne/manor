import { BubbleChatIcon, Clock01Icon, FolderOffIcon } from '@hugeicons/core-free-icons'
import type { BotConfig, Chat, Project } from '@manor/contracts'
import { markLetters } from '../projectAppearance'
import { Icon } from './Icon'
import { BotStack } from './inbox/BotStack'
import { ProjectMark } from './ProjectMark'

/** Whose chat this is, in a 20px square: its project's icon, else its bots' faces, else a glyph for what it is. */
export function ChatMark({ chat, projects, bots }: {
  chat: Chat | undefined
  projects: readonly Project[]
  bots: BotConfig[]
}) {
  const project = projects.find((candidate) => candidate.id === chat?.projectId)
  if (project !== undefined) {
    return <ProjectMark icon={project.icon} color={project.color} src={project.repoIconSrc} letters={markLetters(project)} size={16} />
  }
  if (chat !== undefined && chat.memberIds.length > 0) {
    return <BotStack botIds={chat.memberIds} bots={bots} size={chat.memberIds.length === 1 ? 20 : 12} footprint={20} />
  }
  return <Icon icon={chat?.kind === 'project' ? FolderOffIcon : chat?.kind === 'run' ? Clock01Icon : BubbleChatIcon} size={16} className="text-muted" />
}

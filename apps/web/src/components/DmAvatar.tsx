import type { ComponentProps } from 'react'
import { useDmAction } from '../liveThread'
import { useFaceState } from '../useFaceState'
import { Avatar } from './Avatar'

/** Sidebar and rail mirrors of a DM. An unopened chat may have no live turn here. */
export function DmAvatar({ chatId, working, ...props }: ComponentProps<typeof Avatar> & { chatId: string | null }) {
  const action = useDmAction(working ? chatId : null)
  const face = useFaceState(action, undefined, !!working)
  return <Avatar {...props} working={working && face !== 'waiting' && face !== 'needs'} face={working ? face : undefined} />
}

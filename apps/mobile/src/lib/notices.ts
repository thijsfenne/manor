import { createNoticeStore, type NoticeEntry } from '@manor/client-runtime/notices'

/**
 * The phone's notice stack while the app is in front. The workspace pushes chat news
 * through the shared gate; `NoticeStack` renders it. In the background the server's
 * push takes over.
 */
export const noticeStore = createNoticeStore()

/**
 * How many lines a card's title gets. A direct message reply carries the message itself
 * as its title under the persona's face, so it reads three lines before the ellipsis, as
 * on the desktop; every other notice names a chat or an event and keeps to one.
 */
export const noticeTitleLines = (entry: Pick<NoticeEntry, 'face'>): 1 | 3 => (entry.face === undefined ? 1 : 3)

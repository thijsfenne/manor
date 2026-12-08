import { PAGE_CONTEXT_TEXT_MAX, type PageContextAttachment, type Reminder, type ReminderList } from '@manor/contracts'
import { describeRepeat } from './reminderViews'

interface ReminderSurroundings {
  lists: readonly ReminderList[]
  /** The open ones: a ticked subtask is not in the snapshot. */
  subtasks: readonly Reminder[]
  parent?: Reminder | undefined
}

/**
 * What the agent reads of a reminder, and what the dialog previews. Only what is set, with
 * the notes last, so a cut at the limit takes the end of the notes and no field.
 */
export function reminderContextText(reminder: Reminder, { lists, subtasks, parent }: ReminderSurroundings): string {
  const list = lists.find((candidate) => candidate.id === reminder.listId)
  const section = list?.sections.find((candidate) => candidate.id === reminder.sectionId)
  const field = (name: string, value: string | undefined) => (value === undefined || value === '' ? [] : [`${name}: ${value}`])
  const text = [
    reminder.title,
    ...field('List', list === undefined ? undefined : section === undefined ? list.title : `${list.title}, ${section.title}`),
    ...(reminder.completed ? ['Completed: yes'] : []),
    ...field('Date', reminder.due === undefined ? undefined : [reminder.due.day, reminder.due.time].filter(Boolean).join(' ')),
    ...field('Repeats', reminder.repeat === undefined ? undefined : describeRepeat(reminder.repeat)),
    ...field('Priority', reminder.priority === 'none' ? undefined : reminder.priority),
    ...(reminder.flagged ? ['Flagged: yes'] : []),
    ...field('Assigned to', reminder.assignee === undefined ? undefined : `${reminder.assignee.name}${reminder.assignee.me ? ' (the user)' : ''}`),
    ...field('Link', reminder.url),
    ...field('Tags', reminder.tags.map((tag) => `#${tag}`).join(' ')),
    ...field('Subtask of', parent?.title),
    ...(subtasks.length === 0 ? [] : ['Open subtasks:', ...subtasks.map((subtask) => `- ${subtask.title}`)]),
    ...(reminder.notes === undefined || reminder.notes.trim() === '' ? [] : ['', 'Notes:', reminder.notes.trim()]),
  ].join('\n')
  const mark = '\n[cut]'
  return text.length <= PAGE_CONTEXT_TEXT_MAX ? text : `${text.slice(0, PAGE_CONTEXT_TEXT_MAX - mark.length)}${mark}`
}

/** The reminder as a source for a message. */
export function reminderPageContext(reminder: Reminder, surroundings: ReminderSurroundings): PageContextAttachment {
  const title = reminder.title.trim() === '' ? '(no title)' : reminder.title
  return {
    id: `reminder:${reminder.id}`.slice(0, 120),
    kind: 'reminder',
    url: '',
    title: title.slice(0, 500),
    label: title.slice(0, 240),
    text: reminderContextText(reminder, surroundings),
    html: '',
  }
}

import { describe, expect, it } from 'vitest'
import { PAGE_CONTEXT_TEXT_MAX, PageContextAttachmentSchema, type Reminder, type ReminderList } from '@manor/contracts'
import { reminderContextText, reminderPageContext } from './reminderContext'

const list: ReminderList = {
  id: 'todo', title: 'To do', shared: true, open: 2, sections: [{ id: 'week', title: 'This week' }], sharees: [],
}
const reminder = (extra: Partial<Reminder> = {}): Reminder =>
  ({ id: 'a', title: 'Paint the hall', listId: 'todo', completed: false, flagged: false, priority: 'none', tags: [], ...extra })
const alone = { lists: [list], subtasks: [] }

describe('a reminder as a chat source', () => {
  it('carries every field that is set, notes last', () => {
    const text = reminderContextText(reminder({
      notes: '  Two coats.\nWhite.  ', sectionId: 'week', due: { day: '2026-12-17', time: '14:00' }, repeat: { frequency: 'weekly', interval: 2 },
      priority: 'high', flagged: true, url: 'https://example.com/paint', tags: ['home', 'diy'], parentId: 'p',
      assignee: { id: '1', name: 'Sam Example', me: true },
    }), { lists: [list], subtasks: [reminder({ id: 'b', title: 'Buy paint' }), reminder({ id: 'c', title: 'Tape the edges' })], parent: reminder({ id: 'p', title: 'Renovate' }) })
    expect(text).toBe([
      'Paint the hall',
      'List: To do, This week',
      'Date: 2026-12-17 14:00',
      'Repeats: Every 2 weeks',
      'Priority: high',
      'Flagged: yes',
      'Assigned to: Sam Example (the user)',
      'Link: https://example.com/paint',
      'Tags: #home #diy',
      'Subtask of: Renovate',
      'Open subtasks:',
      '- Buy paint',
      '- Tape the edges',
      '',
      'Notes:',
      'Two coats.\nWhite.',
    ].join('\n'))
  })

  it('leaves out what is not set', () => {
    expect(reminderContextText(reminder(), alone)).toBe('Paint the hall\nList: To do')
  })

  it('stays inside the wire limits, with the cut shown and no field lost', () => {
    const context = reminderPageContext(reminder({ title: 'x'.repeat(600), notes: 'n'.repeat(10_000), due: { day: '2026-12-17' } }), alone)
    expect(PageContextAttachmentSchema.safeParse(context).success).toBe(true)
    expect(context.text).toHaveLength(PAGE_CONTEXT_TEXT_MAX)
    expect(context.text).toContain('Date: 2026-12-17')
    expect(context.text.endsWith('\n[cut]')).toBe(true)
  })

  it('gives a reminder without a title a name', () => {
    const context = reminderPageContext(reminder({ title: ' ' }), alone)
    expect(context).toMatchObject({ id: 'reminder:a', kind: 'reminder', url: '', html: '', title: '(no title)', label: '(no title)' })
    expect(PageContextAttachmentSchema.safeParse(context).success).toBe(true)
  })
})

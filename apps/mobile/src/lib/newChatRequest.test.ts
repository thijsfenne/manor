import { describe, expect, it } from 'vitest'

import { newChatRequestId, type NewChatForm } from './newChatRequest'

const form: NewChatForm = {
  projectId: 'project-1',
  mode: 'single',
  text: 'Plan the week',
  images: [{ name: 'a.png', dataUrl: 'data:image/png;base64,cGljdHVyZQ==' }],
  files: [{ name: 'notes.md', mime: 'text/markdown', content: 'Notes' }],
  pins: { __single__: { driver: 'claude', model: 'claude-opus-5-6', effort: 'medium' } },
}
const sent = { requestId: 'mobile-chat-1', form }

describe('newChatRequestId', () => {
  it('asks again under the same id while the form is unchanged', () => {
    expect(newChatRequestId(sent, structuredClone(form), undefined)).toBe('mobile-chat-1')
  })

  it.each<[string, Partial<NewChatForm>]>([
    ['message', { text: 'Plan the month' }],
    ['project', { projectId: 'project-2' }],
    ['mode', { mode: 'house' }],
    ['bots', { pins: { ...form.pins, sage: { auto: true } } }],
    ['model', { pins: { __single__: { driver: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' } } }],
    ['pictures', { images: [] }],
    ['files', { files: [{ name: 'notes.md', mime: 'text/markdown', content: 'Other notes' }] }],
  ])('makes a new request once the %s changed', (_what, change) => {
    expect(newChatRequestId(sent, { ...form, ...change }, undefined)).not.toBe('mobile-chat-1')
  })

  it('makes a new request for the first send and after the Mac refused the last one', () => {
    expect(newChatRequestId(null, form, undefined)).not.toBe(newChatRequestId(null, form, undefined))
    expect(newChatRequestId(sent, form, 'mobile-chat-1')).not.toBe('mobile-chat-1')
    expect(newChatRequestId(sent, form, 'another-request')).toBe('mobile-chat-1')
  })
})

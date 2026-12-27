import { MAX_MESSAGE_ATTACHMENTS } from '@manor/contracts'
import { describe, expect, it } from 'vitest'

import { EMPTY_DRAFT, readDraft, stagePicked, watchDrafts, writeDraft } from './drafts'

describe('watchDrafts', () => {
  it('tells every screen on the chat, so a second copy cannot hold an older draft', () => {
    const seen: string[] = []
    const stop = watchDrafts(() => seen.push(readDraft('chat').text))
    writeDraft('chat', { ...EMPTY_DRAFT, text: 'hi' })
    writeDraft('chat', EMPTY_DRAFT)
    stop()
    writeDraft('chat', { ...EMPTY_DRAFT, text: 'later' })
    expect(seen).toEqual(['hi', ''])
  })
})

describe('stagePicked', () => {
  it('adds to what is staged now, up to one message\'s limit', () => {
    expect(stagePicked(['a'], ['b'], 0)).toEqual(['a', 'b'])
    const many = Array.from({ length: MAX_MESSAGE_ATTACHMENTS }, (_, index) => index)
    expect(stagePicked([-1], many, 2)).toHaveLength(MAX_MESSAGE_ATTACHMENTS - 2)
    // Never takes away what was already staged.
    expect(stagePicked(many, [99], 2)).toEqual(many)
  })
})

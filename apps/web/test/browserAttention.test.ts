import { describe, expect, it } from 'vitest'
import { addAttention, consumeAttention } from '../src/useWorkspace'

describe('panel attention', () => {
  it('keeps first use pending for every background chat until that chat opens', () => {
    let pending: ReadonlySet<string> = new Set()
    pending = addAttention(pending, 'chat_1')
    pending = addAttention(pending, 'chat_2')
    pending = consumeAttention(pending, 'chat_2')

    expect([...pending]).toEqual(['chat_1'])
  })
})

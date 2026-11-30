import { ArtboardIcon, BubbleChatIcon } from '@hugeicons/core-free-icons'
import { create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import { Icon } from '../src/components/Icon'
import { QuoteRefChip } from '../src/components/MentionText'

it('draws a layer quote with the canvas icon and its words, without a quotation mark', () => {
  const quote = { kind: 'layer' as const, frameId: 'f1', layerId: 'l7', frameTitle: 'Card', label: 'Heading', text: 'Choose a plan' }
  const chip = create(<QuoteRefChip number={1} quote={quote} />)
  expect(chip.root.findByType(Icon).props.icon).toBe(ArtboardIcon)
  expect(chip.toJSON()).toMatchObject({ props: { title: 'Choose a plan' }, children: [expect.anything(), 'Choose a plan'] })
  const note = create(<QuoteRefChip number={1} quote={{ kind: 'note', path: 'a.md', text: 'Words' }} />)
  expect(note.root.findByType(Icon).props.icon).toBe(BubbleChatIcon)
  expect(note.toJSON()).toMatchObject({ children: [expect.anything(), '“Words'] })
})

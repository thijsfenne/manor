import { describe, expect, it } from 'vitest'
import { plainDraftText, plainNotificationText, plainPreview } from '@manor/client-runtime/plain-preview'

describe('plainPreview', () => {
  it('drops emphasis markers and keeps the words', () => {
    expect(plainPreview('Twee findings. 1. **Middel — defect:** de check mist')).toBe(
      'Twee findings. 1. Middel — defect: de check mist',
    )
    expect(plainPreview('dat was *snel* en ~~fout~~ en `groen`')).toBe('dat was snel en fout en groen')
    expect(plainPreview('__helemaal__ klaar')).toBe('helemaal klaar')
  })

  it('keeps a link label and drops its target', () => {
    expect(plainPreview('zie [askFlow.ts:71](/Users/sam/app/askFlow.ts) hierboven')).toBe(
      'zie askFlow.ts:71 hierboven',
    )
    expect(plainPreview('![grafiek](/tmp/plot.png) staat klaar')).toBe('grafiek staat klaar')
    expect(plainPreview('mail <https://manor.test/x> door')).toBe('mail https://manor.test/x door')
  })

  it('cleans up what the preview cut in half', () => {
    expect(plainPreview('twee findings. 1. **Middel:** [askFlow.ts:71](/Users/')).toBe(
      'twee findings. 1. Middel: askFlow.ts:71',
    )
    expect(plainPreview('hij zei **let op')).toBe('hij zei let op')
  })

  it('leaves prose that only looks like Markdown alone', () => {
    expect(plainPreview('verwijderd: *.ts en *.tsx')).toBe('verwijderd: *.ts en *.tsx')
    expect(plainPreview('kolom last_message_preview is leeg')).toBe('kolom last_message_preview is leeg')
    expect(plainPreview('2 * 3 = 6')).toBe('2 * 3 = 6')
    // A word wrapped in underscores is bold to Markdown itself, so it reads as bold
    // here too; only an identifier that carries them internally survives.
    expect(plainPreview('een __init__ in snake_case_name')).toBe('een init in snake_case_name')
  })

  it('strips the marker that opens a line, and collapses the whitespace', () => {
    expect(plainPreview('## Klaar\nalles groen')).toBe('Klaar alles groen')
    expect(plainPreview('- eerste punt')).toBe('eerste punt')
    expect(plainPreview('1. eerste punt')).toBe('eerste punt')
    expect(plainPreview('> geciteerd')).toBe('geciteerd')
    expect(plainPreview('  \n\n  ')).toBe('')
  })

  it('strips the marker of every line, so a heading or list further down leaves no hashes or dashes', () => {
    expect(plainPreview('Klaar.\n\n## Wat er veranderde\n- **eerste**\n2. tweede')).toBe('Klaar. Wat er veranderde eerste tweede')
    expect(plainPreview('Zie:\n```ts\nconst a = 1\n```')).toBe('Zie: const a = 1')
  })
})

describe('plainNotificationText', () => {
  it('flattens every line of a reply and keeps the lines', () => {
    expect(plainNotificationText('## Klaar\r\n\nDit is **vet**, *schuin* en `code`.\n\n- [de link](https://manor.test/x)\n1. tweede\n> citaat'))
      .toBe('Klaar\nDit is vet, schuin en code.\nde link\ntweede\ncitaat')
  })

  it('drops code fence lines but keeps the code', () => {
    expect(plainNotificationText('Run:\n```bash\npnpm test\n```\nDone.')).toBe('Run:\npnpm test\nDone.')
  })

  it('leaves prose that only looks like Markdown alone', () => {
    expect(plainNotificationText('2 * 3 = 6 in snake_case_name and *.ts')).toBe('2 * 3 = 6 in snake_case_name and *.ts')
  })
})

describe('plainDraftText', () => {
  it('strips markdown and HTML but keeps newlines', () => {
    expect(plainDraftText('Hello **Ada**\n\nSee <b>you</b> Thursday.')).toBe('Hello Ada\n\nSee you Thursday.')
  })
})

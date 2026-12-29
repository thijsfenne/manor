import type { FormEvent } from 'react'
import { motion } from 'motion/react'
import { ArrowDown01Icon, FileEditIcon, Folder01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { CAST } from '../../persona'
import { Avatar } from '../Avatar'
import { Icon } from '../Icon'
import { Button } from '../ui/Button'
import { EASE, Foot, Head, Label, Logo, Problem, inputClass, pillClass } from './parts'

/** What the first step asks. The language is stored by its English name; empty is "same as I write". */
export interface Answers {
  name: string
  work: string
  language: string
}

/** `yours`: the folder already holds the user's own notes. `off`: there is no folder. */
export type MemoryOwner = 'new' | 'yours' | 'off'

const LANGUAGES: readonly { value: string; label: string }[] = [
  { value: '', label: 'Same as I write' },
  { value: 'English', label: 'English' },
  { value: 'Dutch', label: 'Nederlands' },
  { value: 'German', label: 'Deutsch' },
  { value: 'French', label: 'Français' },
  { value: 'Spanish', label: 'Español' },
]
/** The rest waits in the menu behind them. */
const PILLS = 3

export function YouStep({ answers, memory, pending, error, onChange, onNext }: {
  answers: Answers
  memory: MemoryOwner
  pending: boolean
  error: string | null
  onChange: (answers: Answers) => void
  onNext: () => void
}) {
  const { name, work, language } = answers
  const elsewhere = LANGUAGES.findIndex(({ value }) => value === language) >= PILLS
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (name.trim() !== '' && !pending) onNext()
  }
  return (
    <form onSubmit={submit}>
      <motion.div layoutId="onboarding-logo" className="mb-4 -ml-1.5 w-fit" transition={{ duration: 0.45, ease: EASE }}>
        <Logo size={60} />
      </motion.div>
      <Head title="Welcome to Manor" text="Your own team of AI bots, on the subscriptions you already have. First, a little about you." />
      <div className="flex flex-col gap-6">
        <label className="flex flex-col gap-1.5">
          <Label>What should your bots call you?</Label>
          <input autoFocus className={inputClass} value={name} maxLength={80} placeholder="Your first name" onChange={(event) => onChange({ ...answers, name: event.target.value })} />
        </label>
        {memory === 'off' ? null : memory === 'yours' ? (
          <p className="m-0 flex gap-2.5 rounded-xl border border-line px-3.5 py-3 text-label text-muted">
            <Icon icon={Folder01Icon} size={16} className="mt-px flex-none" />
            <span><span className="text-text">Your memory folder already has notes.</span> Your bots use them as they are. Manor changes nothing in it here.</span>
          </p>
        ) : (
          <>
            <label className="flex flex-col gap-1.5">
              <Label optional>What do you do?</Label>
              <textarea rows={2} className={`${inputClass} resize-none leading-relaxed`} value={work} maxLength={300} placeholder="I run a small design studio and teach on Fridays." onChange={(event) => onChange({ ...answers, work: event.target.value })} />
            </label>
            <div className="flex flex-col gap-2" role="group" aria-labelledby="onboarding-language">
              <Label id="onboarding-language">Answer me in</Label>
              <div className="flex flex-wrap gap-1.5">
                {LANGUAGES.slice(0, PILLS).map(({ value, label }) => (
                  <button type="button" key={value} aria-pressed={language === value} className={pillClass(language === value)} onClick={() => onChange({ ...answers, language: value })}>{label}</button>
                ))}
                <span className="relative">
                  <select aria-label="Another language" value={elsewhere ? language : ''} onChange={(event) => onChange({ ...answers, language: event.target.value })} className={`${pillClass(elsewhere)} appearance-none pr-7`}>
                    <option value="" disabled>Other</option>
                    {LANGUAGES.slice(PILLS).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <Icon icon={ArrowDown01Icon} size={12} className={`pointer-events-none absolute top-2.5 right-2.5 ${elsewhere ? 'text-on-primary' : 'text-muted'}`} />
                </span>
              </div>
            </div>
          </>
        )}
      </div>
      {error === null ? null : <Problem>{error}</Problem>}
      <Foot><Button type="submit" variant="primary" disabled={name.trim() === '' || pending}>Continue</Button></Foot>
    </form>
  )
}

/** The standing files in the user's words, in the order a bot reads them. */
const FILE_LABELS: readonly [string, string][] = [['soul.md', 'Voice and values'], ['user-core.md', 'About me'], ['rules.md', 'Rules'], ['style.md', 'Writing style'], ['thinking.md', 'Ways of thinking']]

/** The file the answers land in, as the bots will read it. */
export function YouStage({ answers, memory, files }: { answers: Answers; memory: MemoryOwner; files: readonly string[] }) {
  const yours = memory === 'yours'
  const name: [string, string, string] = ['Name', answers.name.trim(), 'Your name']
  const rows: readonly [string, string, string][] = memory === 'off' ? [name] : [
    name,
    ['Work', answers.work.trim(), 'What you do'],
    ['Languages', answers.language === '' ? 'Answer in the language I write in.' : `Answer in ${answers.language}.`, ''],
    ['Preferences', '', 'Add your own whenever you like'],
  ]
  return (
    <div className="flex h-full flex-col items-center justify-center px-14 pb-6">
      <div className="relative z-0 -mb-3 flex items-end gap-1" aria-hidden="true">
        {CAST.slice(0, 5).map((bot, index) => <Avatar key={bot.name} {...bot} size={[54, 66, 82, 62, 56][index]!} />)}
      </div>
      <div className="relative z-1 w-full max-w-[430px] rounded-2xl border border-line bg-raised px-7 pt-5 pb-7">
        <div className="mb-5 flex items-center gap-2 text-label text-dim">
          <Icon icon={FileEditIcon} size={14} />
          {yours ? 'Your memory folder' : memory === 'off' ? 'Your profile' : 'user-core.md'}
        </div>
        {yours ? (
          <>
            <p className="m-0 text-[20px] font-medium">Already filled in</p>
            <ul className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0 text-[14px] text-muted">
              {FILE_LABELS.filter(([file]) => files.includes(file)).map(([, label]) => (
                <li key={label} className="flex items-center gap-2"><Icon icon={Tick02Icon} size={14} className="text-ok" />{label}</li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className="m-0 text-[20px] font-medium">About me</p>
            <dl className="m-0 mt-4 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-3 text-[14px] leading-[21px]">
              {rows.map(([label, value, empty]) => (
                <div key={label} className="contents">
                  <dt className="text-dim">{label}</dt>
                  <dd className={`m-0 [overflow-wrap:anywhere] ${value === '' ? 'text-dim' : 'text-text'}`}>{value === '' ? empty : value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
      <p className="m-0 mt-5 max-w-[360px] text-center text-label text-muted">{memory === 'off' ? 'This Mac has no memory folder yet. You can choose one in Settings.' : 'Every bot with memory reads this before it answers. It stays a file on this Mac, and you can edit it in Settings.'}</p>
    </div>
  )
}

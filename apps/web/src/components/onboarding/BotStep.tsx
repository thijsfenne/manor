import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown01Icon, ColorPickerIcon, PaintBoardIcon, ShuffleIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { BotDraft } from '@manor/contracts'
import { BLOB_SHAPES, blobShapeOf } from '../../blobShapes'
import { PERSONA_COLOR_OPTIONS, safeHex } from '../../persona'
import { Avatar } from '../Avatar'
import { Icon } from '../Icon'
import { ProviderMark } from '../ProviderMark'
import { RuntimeLabel } from '../RuntimeLabel'
import { Button } from '../ui/Button'
import { useDismiss } from '../ui/useDismiss'
import { FIRST_FINISHES, FIRST_JOBS, shuffled, withJob, withModel, type FirstJob, type FirstModel } from './firstBot'
import { EASE, Foot, Head, Label, Problem, Safe, focusClass, inputClass, pillClass } from './parts'

/** Long names would push the button off its row. */
export const shortName = (name: string): string => name.trim().slice(0, 18)

export function BotStep({ draft, job, models, made, pending, error, face, onDraft, onJob, onBack, onNext }: {
  /** Undefined while no provider can run a bot any more. */
  draft: BotDraft | undefined
  job: string | null
  models: readonly FirstModel[]
  /** The bot exists already: this step now changes it instead of making another. */
  made: boolean
  pending: boolean
  error: string | null
  /** The bot above the form, for a window too narrow for the stage. */
  face: ReactNode
  onDraft: (draft: BotDraft) => void
  onJob: (job: FirstJob | null) => void
  onBack: () => void
  onNext: () => void
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (draft !== undefined && draft.name.trim() !== '' && !pending) onNext()
  }
  const name = draft?.name.trim() ?? ''
  return (
    <form onSubmit={submit}>
      <Head title="Create your first bot" text="Start with an assistant for everything, or give your bot one job. You can change it all later." />
      {draft === undefined ? <p className="m-0 text-label text-muted">No subscription is connected any more. Go back and connect one.</p> : (
        <div className="flex flex-col gap-6">
          {face}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Examples">
            {FIRST_JOBS.map((option) => (
              <button type="button" key={option.id} aria-pressed={job === option.id} className={pillClass(job === option.id)} onClick={() => {
                onJob(option)
                onDraft(withJob(draft, option))
              }}>{option.label}</button>
            ))}
          </div>
          <label className="flex flex-col gap-1.5">
            <Label>Name</Label>
            <input className={inputClass} value={draft.name} maxLength={60} placeholder="Nora" onChange={(event) => onDraft({ ...draft, name: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1.5">
            <Label optional>What should it help with?</Label>
            <textarea rows={3} className={`${inputClass} resize-none leading-relaxed`} value={draft.description} placeholder="Leave this empty for a bot that takes on anything." onChange={(event) => {
              if (event.target.value.trim() === '') onJob(null)
              onDraft({ ...draft, description: event.target.value })
            }} />
          </label>
          <ModelList draft={draft} models={models} onPick={(model) => onDraft(withModel(draft, model))} />
        </div>
      )}
      {error === null ? null : <Problem>{error}</Problem>}
      <Foot onBack={onBack}>
        <Button type="submit" variant="primary" disabled={name === '' || pending}>
          {made ? 'Continue' : pending ? 'Creating…' : name === '' ? 'Create bot' : `Create ${shortName(name)}`}
        </Button>
      </Foot>
    </form>
  )
}

function ModelList({ draft, models, onPick }: { draft: BotDraft; models: readonly FirstModel[]; onPick: (model: FirstModel) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useDismiss(open, () => setOpen(false), { within: [box] })
  const picked = models.find((option) => option.driver === draft.driver && option.model === draft.model)
  if (picked === undefined) return null
  return (
    <div ref={box} className="relative flex flex-col gap-1.5" onKeyDown={(event) => {
      if (!open || event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }}>
      <Label>Model</Label>
      <button ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={`Model, ${picked.label} ${picked.effortLabel}`} onClick={() => setOpen((shown) => !shown)} className={`${inputClass} flex cursor-pointer items-center gap-2 text-left`}>
        <ProviderMark driver={picked.driver} size={14} />
        <RuntimeLabel model={picked.label} effort={picked.effortLabel} className="flex-1" />
        <Icon icon={ArrowDown01Icon} size={12} />
      </button>
      <span className="text-label text-dim">{picked.note}{picked.best ? ', recommended to start' : ''}.</span>
      <AnimatePresence>
        {open ? (
          <motion.div role="listbox" aria-label="Model" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="absolute inset-x-0 bottom-[calc(100%-18px)] z-10 rounded-xl border border-line bg-raised p-1 shadow-popover">
            {models.map((option) => (
              <button
                type="button"
                role="option"
                aria-selected={option === picked}
                key={option.model}
                onClick={() => {
                  onPick(option)
                  setOpen(false)
                  trigger.current?.focus()
                }}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg border-0 px-2.5 py-2 text-left text-[13px] hover:bg-user-bg ${focusClass} ${option === picked ? 'bg-user-bg' : 'bg-transparent'}`}
              >
                <ProviderMark driver={option.driver} size={14} />
                <span className="min-w-0 flex-1">
                  <RuntimeLabel model={option.label} effort={option.effortLabel} />
                  <span className="block text-label text-muted">{option.note}</span>
                </span>
                {option === picked ? <Icon icon={Tick02Icon} size={14} /> : null}
              </button>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

const swatchClass = (on: boolean) =>
  `grid cursor-pointer place-items-center rounded-full border bg-transparent p-0 ${focusClass} ${on ? 'border-[var(--color-text)]' : 'border-transparent hover:border-dim'}`

/** The bot as it is being made: its face, its name and the panel that changes the look. */
export function BotStage({ draft, creating, onDraft }: { draft: BotDraft | undefined; creating: boolean; onDraft: (draft: BotDraft) => void }) {
  const [editing, setEditing] = useState(false)
  if (draft === undefined) return null
  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-10 pb-6">
      <motion.div layout="position" transition={{ duration: 0.3, ease: EASE }} className="flex flex-col items-center">
        <motion.span key={`${draft.color} ${draft.avatarShape} ${draft.avatarFinish}`} initial={{ scale: 0.94 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 420, damping: 18 }}>
          <DraftFace draft={draft} size={editing ? 120 : 176} {...(creating ? { face: 'done' as const } : {})} />
        </motion.span>
        <p className={`m-0 mt-5 text-center text-[24px] font-medium [overflow-wrap:anywhere] ${draft.name.trim() === '' ? 'text-dim' : ''}`}>{draft.name.trim() || 'Your first bot'}</p>
        <p className="m-0 mt-1.5 line-clamp-2 max-w-[360px] text-center text-[14px] leading-[21px] text-balance text-muted">{draft.description.trim() || 'Takes every message you do not address to another bot.'}</p>
        <LookButtons draft={draft} editing={editing} onDraft={onDraft} onEditing={setEditing} />
      </motion.div>
      <AnimatePresence>
        {editing ? (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} transition={{ duration: 0.2 }} className="mt-6 w-full max-w-[440px]">
            <LookPanel draft={draft} onDraft={onDraft} />
          </motion.div>
        ) : null}
      </AnimatePresence>
      {editing ? null : <div className="mt-10"><Safe>Your bot does small, safe things by itself. It asks you before it sends, pays or deletes.</Safe></div>}
    </div>
  )
}

/** The same face and its controls above the form, where the window has no room for the stage. */
export function BotFaceInForm({ draft, onDraft }: { draft: BotDraft; onDraft: (draft: BotDraft) => void }) {
  const [editing, setEditing] = useState(false)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4">
        <DraftFace draft={draft} size={88} />
        <LookButtons draft={draft} editing={editing} onDraft={onDraft} onEditing={setEditing} />
      </div>
      {editing ? <LookPanel draft={draft} onDraft={onDraft} /> : null}
    </div>
  )
}

const DraftFace = ({ draft, size, face }: { draft: BotDraft; size: number; face?: 'done' }) => (
  <Avatar name={draft.name} color={safeHex(draft.color)} shape={draft.avatarShape} tone={draft.avatarTone} finish={draft.avatarFinish} size={size} {...(face === undefined ? {} : { face })} />
)

function LookButtons({ draft, editing, onDraft, onEditing }: { draft: BotDraft; editing: boolean; onDraft: (draft: BotDraft) => void; onEditing: (editing: boolean) => void }) {
  return (
    <div className="mt-6 flex gap-2 first:mt-0">
      <Button size="small" className="inline-flex items-center gap-1.5" onClick={() => onDraft(shuffled(draft))}><Icon icon={ShuffleIcon} size={14} />Shuffle</Button>
      <Button size="small" className="inline-flex items-center gap-1.5" aria-expanded={editing} onClick={() => onEditing(!editing)}><Icon icon={PaintBoardIcon} size={14} />{editing ? 'Done' : 'Change look'}</Button>
    </div>
  )
}

function LookPanel({ draft, onDraft }: { draft: BotDraft; onDraft: (draft: BotDraft) => void }) {
  const color = safeHex(draft.color)
  const worn = blobShapeOf(draft.name, draft.avatarShape)?.id
  const finish = draft.avatarFinish ?? 'clay'
  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-5">
      <div className="grid grid-cols-8 justify-items-center gap-y-2" role="group" aria-label="Colour">
        {PERSONA_COLOR_OPTIONS.map((option) => (
          <button type="button" key={option.value} title={option.label} aria-label={option.label} aria-pressed={color === option.value} className={`${swatchClass(color === option.value)} size-8`} onClick={() => onDraft({ ...draft, color: option.value })}>
            <span className="size-6 rounded-full" style={{ background: option.value }} />
          </button>
        ))}
        <span className={`${swatchClass(!PERSONA_COLOR_OPTIONS.some(({ value }) => value === color))} relative size-8 border-dashed text-muted focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary`} title="Custom colour">
          <Icon icon={ColorPickerIcon} size={14} />
          <input type="color" aria-label="Custom colour" value={color} onChange={(event) => onDraft({ ...draft, color: event.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
        </span>
      </div>
      <div className="grid grid-cols-8 justify-items-center gap-y-1 border-t border-line pt-4" role="group" aria-label="Shape">
        {BLOB_SHAPES.map((option) => (
          <button type="button" key={option.id} title={option.label} aria-label={`Shape: ${option.label}`} aria-pressed={worn === option.id} className={`${swatchClass(worn === option.id)} size-10`} onClick={() => onDraft({ ...draft, avatarShape: option.id })}>
            <Avatar name={draft.name} color={color} shape={option.id} tone={draft.avatarTone} finish={draft.avatarFinish} size={28} />
          </button>
        ))}
      </div>
      <div className="flex gap-1.5 border-t border-line pt-4" role="group" aria-label="Finish">
        {FIRST_FINISHES.map((option) => (
          <button type="button" key={option} aria-pressed={finish === option} className={`${pillClass(finish === option)} flex-1 justify-center`} onClick={() => onDraft({ ...draft, avatarFinish: option })}>{option.charAt(0).toUpperCase() + option.slice(1)}</button>
        ))}
      </div>
    </div>
  )
}

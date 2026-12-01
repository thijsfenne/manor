import { useEffect, useState } from 'react'
import { toast } from '../../notices'
import { AlignBottomIcon, AlignHorizontalCenterIcon, AlignLeftIcon, AlignRightIcon, AlignTopIcon, AlignVerticalCenterIcon, ArrowDown02Icon, ArrowHorizontalIcon, ArrowRight02Icon, ArrowVerticalIcon, BorderFullIcon, DistributeHorizontalCenterIcon, DistributeVerticalCenterIcon, Link01Icon, MinusSignIcon, PlusSignIcon, RotateClockwiseIcon, SquareIcon, TextAlignCenterIcon, TextAlignJustifyLeftIcon, TextAlignLeftIcon, TextAlignRightIcon, TextStrikethroughIcon, TextUnderlineIcon, Unlink01Icon } from '@hugeicons/core-free-icons'
import { NEW_DESIGN_BACKGROUND, readStyle, type CanvasLayerTree } from '@manor/canvas'
import { CANVAS_NEW_FRAME } from '@manor/contracts'
import { Icon } from '../../components/Icon'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { IconButton } from '../../components/ui/IconButton'
import { Select } from '../../components/ui/Select'
import type { AlignTo } from './arrange'
import { alignmentCell, alignmentPatch, frameSide, frameTitle, readColor, readSizeMode, sizePatch, type Axis, type SizeMode } from './editorModel'
import { ChoiceRow, ColorField, Labeled, MIXED, NumberField, Section, TextField, type FieldEditPhase } from './fields'
import { FONT_STACKS, fontLabel, letterSpacingPatch, letterSpacingPercent, matchFontStack, rotatePatch, verticalAlignOf, verticalAlignPatch } from './inspectorModel'
import type { LayerMetrics } from './measure'

type Patch = Record<string, string | null>
/** One patch for every target, or a patch per target worked out from its own metrics, by its index in `targets`. */
export type StylePatch = Patch | ((index: number) => Patch)

const SIZE_MODES = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'fit', label: 'Hug' },
  { value: 'fill', label: 'Fill' },
] as const

type Limit = 'min' | 'max'
const LIMITS: readonly Limit[] = ['min', 'max']
const AXES: readonly Axis[] = ['width', 'height']

/** Common screen and page sizes a top level frame can take at once. */
const FRAME_PRESETS = [
  { label: 'Phone', width: 393, height: 852 },
  { label: 'Large phone', width: 412, height: 917 },
  { label: 'Tablet', width: 834, height: 1194 },
  { label: 'Desktop', width: 1280, height: 800 },
  { label: 'Wide desktop', width: 1440, height: 1024 },
  { label: 'Laptop', width: 1512, height: 982 },
  { label: 'A4', width: 595, height: 842 },
  { label: 'Social post', width: 1080, height: 1080 },
].map(({ label, width, height }) => ({ value: `${width}x${height}`, label: `${label}  ${width} × ${height}`, width, height }))

const CASES = [
  { value: 'none', label: 'As typed' },
  { value: 'uppercase', label: 'Uppercase' },
  { value: 'lowercase', label: 'Lowercase' },
  { value: 'capitalize', label: 'Title case' },
] as const

const ALIGNS: readonly { to: AlignTo; label: string; key: string; icon: Parameters<typeof IconButton>[0]['icon'] }[] = [
  { to: 'left', label: 'Align left', key: '⌥A', icon: AlignLeftIcon },
  { to: 'hcenter', label: 'Align horizontal centres', key: '⌥H', icon: AlignHorizontalCenterIcon },
  { to: 'right', label: 'Align right', key: '⌥D', icon: AlignRightIcon },
  { to: 'top', label: 'Align top', key: '⌥W', icon: AlignTopIcon },
  { to: 'vcenter', label: 'Align vertical centres', key: '⌥V', icon: AlignVerticalCenterIcon },
  { to: 'bottom', label: 'Align bottom', key: '⌥S', icon: AlignBottomIcon },
]

const WEIGHTS = [
  { value: '100', label: 'Thin' },
  { value: '200', label: 'Extra light' },
  { value: '300', label: 'Light' },
  { value: '400', label: 'Regular' },
  { value: '500', label: 'Medium' },
  { value: '600', label: 'Semibold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'Extra bold' },
  { value: '900', label: 'Black' },
] as const

/** A fill or border added where there was none: a neutral grey that shows on light and dark designs. */
const NEW_COLOUR = 'silver'

const px = (value: number) => `${Math.round(value * 10) / 10}px`

function wordsOf(tree: CanvasLayerTree, id: string) {
  const layer = tree.layers[id]
  return layer?.kind === 'text' ? layer.text : ''
}

/** The value every target shares, or null when they differ. */
function same<T>(values: readonly T[]) {
  const [first] = values
  return values.every((value) => value === first) ? first ?? null : null
}

const hasFill = (metrics: LayerMetrics) => {
  const fill = readColor(metrics.background)
  return fill !== null && fill.alpha > 0
}

interface InspectorProps {
  tree: CanvasLayerTree
  /** The elements the inspector styles: the selected ones, or the one holding a selected text. Empty for the frame. */
  targets: readonly string[]
  /** The selected text layer, whose words the Text section edits. */
  text: string | null
  /** Each target measured, in the order of `targets`, or the frame's own when there are none; null until measured. */
  metrics: readonly LayerMetrics[] | null
  frame: { title: string; width: number; height: number }
  /** The frame itself is selected; with no layer and no frame selected the inspector speaks for the whole design. */
  frameSelected: boolean
  onStyle: (patch: StylePatch) => void
  onFrameStyle: (patch: Patch) => void
  /**
   * A colour picker's or a field drag's change shown on the canvas without a step of its own,
   * stored through `onStyle` as it ends; null takes it away.
   */
  onPreviewStyle: (patch: StylePatch | null) => void
  onPreviewFrameStyle: (patch: Patch) => void
  /** A new name or size for the frame, already checked. */
  onFrame: (change: { title: string } | { width: number } | { height: number } | { width: number; height: number }) => void
  onText: (id: string, text: string) => void
  /** Auto layout for the targets and its removal, as Shift+A and Alt+Shift+A give them. */
  onAutoLayout: () => void
  onRemoveAutoLayout: () => void
  /** Lines the selected layers up, or spaces them evenly, as the Alt keys do. */
  onAlign: (to: AlignTo) => void
  onDistribute: (axis: 'horizontal' | 'vertical') => void
  /** Takes the targets out of their auto layout parent's flow, or puts them back. */
  onIgnoreAutoLayout: (ignore: boolean) => void
  /** Saves the active frame as a PNG at a scale of 1, 2 or 3. */
  onExport: (scale: number) => Promise<void>
  /** Saves every frame of the design as a PNG. */
  onExportAll: (scale: number) => Promise<void>
  /** No layer and no frame is selected, so the panel speaks for the whole design. */
  nothingSelected: boolean
  /** The design's canvas colour behind the frames, undefined for the app's own canvas; null gives that back. */
  background: string | undefined
  onBackground: (color: string | null) => void
  /** A picker drag's colour shown on the canvas before it is stored; null takes it away. */
  onPreviewBackground: (color: string | null) => void
}

/** A number written in a declared style as plain pixels, or null. */
function declaredPixels(style: string, property: string) {
  const value = readStyle(style).get(property)
  return value !== undefined && /^-?[\d.]+px$/.test(value) ? Number.parseFloat(value) : null
}

/**
 * The selected layers' properties as the browser computed them, written back as inline
 * style the same allowlists check as an agent's HTML. Only what a static frame may hold is
 * offered: place, size and auto layout (flex), opacity and corners, fill, stroke, type and
 * export. With several
 * layers selected a field shows what they share, Mixed where they differ, and a typed value
 * goes to all of them; what reads one layer alone, such as its words, stands down.
 */
export function Inspector({ tree, targets, text, metrics, frame, frameSelected, onStyle, onFrameStyle, onPreviewStyle, onPreviewFrameStyle, onFrame, onText, onAutoLayout, onRemoveAutoLayout, onAlign, onDistribute, onIgnoreAutoLayout, onExport, onExportAll, nothingSelected, background, onBackground, onPreviewBackground }: InspectorProps) {
  // Locks and the four sided padding hold for the selection they were set on, and a new one starts plain.
  const selected = targets.join(' ')
  const [ratioFor, setRatioFor] = useState<string | null>(null)
  const [sidesFor, setSidesFor] = useState<{ selection: string; on: boolean } | null>(null)
  if (targets.length === 0 && !frameSelected) {
    return (
      <>
        <p className="m-0 border-b border-line px-3 py-3 text-label text-dim">Select a frame or a layer to change it.</p>
        {nothingSelected ? (
          <>
            <Section
              title="Canvas"
              action={background === undefined
                ? { kind: 'add', label: 'Add canvas colour', onClick: () => onBackground(NEW_DESIGN_BACKGROUND) }
                : { kind: 'remove', label: 'Remove canvas colour', onClick: () => onBackground(null) }}
            >
              {background === undefined ? undefined : (
                <ColorField
                  label="Canvas"
                  value={background}
                  onCommit={(hex) => {
                    onPreviewBackground(null)
                    onBackground(hex)
                  }}
                  onPreview={onPreviewBackground}
                />
              )}
            </Section>
            <ExportSection title="Export all frames" onExport={onExportAll} />
          </>
        ) : null}
      </>
    )
  }
  if (targets.length === 0) {
    const [own] = metrics ?? []
    const preset = FRAME_PRESETS.find((each) => each.width === frame.width && each.height === frame.height)?.value ?? ''
    return (
      <>
        <Section title="Frame">
          <TextField label="Frame name" value={frame.title} maxLength={CANVAS_NEW_FRAME.titleChars} onCommit={(typed) => {
            const title = frameTitle(typed, frame.title)
            if (title !== frame.title) onFrame({ title })
          }} />
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Frame width" prefix="W" value={frame.width} min={1} max={CANVAS_NEW_FRAME.maxSide} onCommit={(value) => onFrame({ width: frameSide(value) })} />
            <NumberField label="Frame height" prefix="H" value={frame.height} min={1} max={CANVAS_NEW_FRAME.maxSide} onCommit={(value) => onFrame({ height: frameSide(value) })} />
          </div>
          <Select<string>
            label="Frame preset"
            value={preset}
            options={FRAME_PRESETS}
            placeholder="Preset size"
            onChange={(next) => {
              const picked = FRAME_PRESETS.find((each) => each.value === next)
              if (picked !== undefined) onFrame({ width: frameSide(picked.width), height: frameSide(picked.height) })
            }}
            className="h-7"
          />
        </Section>
        {own === undefined ? null : <FillSection metrics={[own]} onStyle={onFrameStyle} onPreview={onPreviewFrameStyle} />}
        <ExportSection title="Export frame" onExport={onExport} />
      </>
    )
  }
  if (metrics === null || metrics.length !== targets.length) return <div className="p-3 text-label text-dim">Select a layer to change it.</div>

  const many = metrics.length > 1
  const [first] = metrics
  if (first === undefined) return null
  /** A number field's value: what every target shares, or Mixed. Compared as the field shows it. */
  const number = (pick: (metrics: LayerMetrics, index: number) => number | null) => {
    const values = metrics.map((each, index) => {
      const value = pick(each, index)
      return value === null ? null : Math.round(value * 10) / 10
    })
    return { value: values[0] ?? null, mixed: values.some((value) => value !== values[0]) }
  }
  const styleOf = (index: number) => {
    const id = targets[index]
    const layer = id === undefined ? undefined : tree.layers[id]
    return layer?.kind === 'element' ? layer.attrs.style ?? '' : ''
  }
  const modeOf = (axis: Axis, index: number) => {
    const each = metrics[index] ?? first
    return readSizeMode(styleOf(index), axis, each.parent, each.block)
  }
  /** A size for each target on one axis; `borderBox` is the size on screen, which a content box stores less padding and border. */
  const setSize = (axis: Axis, next: SizeMode, borderBox: (each: LayerMetrics) => number) => onStyle((index) => {
    const each = metrics[index] ?? first
    return sizePatch(next, axis, each.parent, borderBox(each) - (axis === 'width' ? each.extraX : each.extraY))
  })
  const metricsAt = (index: number) => metrics[index] ?? first
  /**
   * A number field over every target: what they share, and each change worked out from each
   * layer's own value, so `+10`, `*2` and a drag on the label also work on Mixed. A drag shows
   * on the canvas as it goes and stores one step as it ends. `base` is the value a change
   * starts from where the shown one is empty, such as a line height the font decides.
   */
  const field = (
    pick: (each: LayerMetrics, index: number) => number | null,
    toPatch: (value: number, each: LayerMetrics, index: number) => Patch,
    base: (each: LayerMetrics, index: number) => number = (each, index) => pick(each, index) ?? 0,
  ) => {
    const patchFor = (to: (current: number) => number) => (index: number) => {
      const each = metricsAt(index)
      return toPatch(to(base(each, index)), each, index)
    }
    const onEdit = (to: (current: number) => number, phase: FieldEditPhase) => {
      if (phase === 'preview') return onPreviewStyle(patchFor(to))
      onPreviewStyle(null)
      if (phase === 'commit') onStyle(patchFor(to))
    }
    return { ...number(pick), onCommit: (value: number) => onStyle(patchFor(() => value)), onEdit }
  }

  const layer = tree.layers[targets[0] ?? '']
  const words = !many && layer?.kind === 'element' ? layer.children.flatMap((child) => {
    const held = tree.layers[child]
    return held?.kind === 'text' ? [held] : []
  }) : []
  const editableWords = many ? null : text ?? (layer?.kind === 'element' && words.length === 1 && layer.children.length === 1 ? words[0]?.id ?? null : null)
  const holdsWords = text !== null || targets.some((id) => {
    const target = tree.layers[id]
    return target?.kind === 'element' && target.children.some((child) => tree.layers[child]?.kind === 'text')
  })
  const allAbsolute = metrics.every((each) => each.absolute)
  const allFlex = metrics.every((each) => each.flex)
  const cells = metrics.map((each) => (each.flex ? alignmentCell(each.direction, each.justify, each.align) : null))
  const cell = cells.every((each) => each !== null && each.column === cells[0]?.column && each.row === cells[0]?.row) ? cells[0] ?? null : null
  const bordered = metrics.some((each) => each.borderWidth > 0)
  const weight = same(metrics.map((each) => String(Math.min(900, Math.max(100, Math.round(each.fontWeight / 100) * 100)))))
  const align = same(metrics.map((each) => (each.textAlign === 'center' || each.textAlign === 'right' || each.textAlign === 'justify' ? each.textAlign : 'left')))
  const family = same(metrics.map((each) => matchFontStack(each.fontFamily)?.value ?? each.fontFamily))
  const families = [...FONT_STACKS, ...(family === null || matchFontStack(family) !== null ? [] : [{ value: family, label: fontLabel(family) }])]
    .map((stack) => ({ ...stack, style: { fontFamily: stack.value } }))
  // Making a box a flex column to place its words would break a run of words mixed with other layers, so only a box of words alone, or one already flex, takes it.
  const wordsAlone = (id: string) => {
    const target = tree.layers[id]
    return target?.kind === 'element' && target.children.length > 0 && target.children.every((child) => tree.layers[child]?.kind === 'text')
  }
  const placesWords = targets.every((id, index) => metricsAt(index).flex || wordsAlone(id))
  const vertical = same(metrics.map(verticalAlignOf))
  const clipped = metrics.every((each) => each.clip)

  const inFlow = metrics.every((each) => each.parent.flex)
  const freeOnly = allAbsolute ? '' : ' (only for layers placed freely)'
  const spreadNote = freeOnly || (metrics.length < 3 ? ' (select three or more)' : '')
  const ratioLocked = ratioFor === selected
  const measuredOn = (axis: Axis) => (each: LayerMetrics) => (axis === 'width' ? each.width : each.height)
  const extraOn = (axis: Axis, each: LayerMetrics) => (axis === 'width' ? each.extraX : each.extraY)
  /** A Fixed size on one axis; with the ratio locked the other axis follows by the same factor. */
  const sizeTo = (axis: Axis, value: number, each: LayerMetrics): Patch => {
    const patch = sizePatch('fixed', axis, each.parent, value - extraOn(axis, each))
    const was = measuredOn(axis)(each)
    if (!ratioLocked || was <= 0) return patch
    const other: Axis = axis === 'width' ? 'height' : 'width'
    return { ...patch, ...sizePatch('fixed', other, each.parent, (measuredOn(other)(each) * value) / was - extraOn(other, each)) }
  }
  const limitOf = (limit: Limit, axis: Axis, index: number) => declaredPixels(styleOf(index), `${limit}-${axis}`)
  const unevenPadding = metrics.some((each) => each.paddingX !== each.paddingRight || each.paddingY !== each.paddingBottom)
  const fourSides = sidesFor?.selection === selected ? sidesFor.on : unevenPadding
  const spaced = allFlex && metrics.every((each) => each.justify === 'space-between')
  const wrapped = metrics.every((each) => each.wrap)
  const rowFlow = metrics.every((each) => each.direction === 'row')
  const resizing = same(metrics.map((each, index) => (each.whiteSpace === 'nowrap' || each.whiteSpace === 'pre' ? 'width' : modeOf('height', index) === 'fixed' ? 'fixed' : 'height')))
  const letterCase = same(metrics.map((each) => (CASES.some((option) => option.value === each.textTransform) ? each.textTransform : 'none')))
  const decorated = (line: 'underline' | 'line-through') => metrics.every((each) => each.decoration.split(' ').includes(line))
  /** Turns one decoration line on or off for every target, keeping the other. */
  const decorate = (line: 'underline' | 'line-through', on: boolean) => onStyle((index) => {
    const lines = new Set(metricsAt(index).decoration.split(' ').filter((each) => each === 'underline' || each === 'line-through'))
    if (on) lines.add(line)
    else lines.delete(line)
    return { 'text-decoration': null, 'text-decoration-line': lines.size === 0 ? null : [...lines].join(' ') }
  })
  const resizeText = (mode: 'width' | 'height' | 'fixed') => onStyle((index) => {
    const each = metricsAt(index)
    if (mode === 'width') return { ...sizePatch('fit', 'width', each.parent, 0), ...sizePatch('fit', 'height', each.parent, 0), 'white-space': 'nowrap' }
    const width = sizePatch('fixed', 'width', each.parent, each.width - each.extraX)
    const height = mode === 'fixed' ? sizePatch('fixed', 'height', each.parent, each.height - each.extraY) : sizePatch('fit', 'height', each.parent, 0)
    return { ...width, ...height, 'white-space': null }
  })
  const padding = (side: 'left' | 'right' | 'top' | 'bottom', label: string, pick: (each: LayerMetrics) => number, prefix: string) => (
    <NumberField key={side} label={label} prefix={prefix} {...field(pick, (value) => ({ [`padding-${side}`]: px(Math.max(0, value)) }))} min={0} />
  )

  return (
    <>
      <div role="group" aria-label="Align and distribute" className="flex items-center justify-between border-b border-line px-2 py-1.5">
        {ALIGNS.map((option) => (
          <IconButton key={option.to} icon={option.icon} iconSize={14} size={26} label={`${option.label} (${option.key})${freeOnly}`} disabled={!allAbsolute} onClick={() => onAlign(option.to)} />
        ))}
        <IconButton icon={DistributeHorizontalCenterIcon} iconSize={14} size={26} label={`Distribute horizontal spacing${spreadNote}`} disabled={!allAbsolute || metrics.length < 3} onClick={() => onDistribute('horizontal')} />
        <IconButton icon={DistributeVerticalCenterIcon} iconSize={14} size={26} label={`Distribute vertical spacing${spreadNote}`} disabled={!allAbsolute || metrics.length < 3} onClick={() => onDistribute('vertical')} />
      </div>

      <Section title="Position">
        <div className="grid grid-cols-2 gap-2">
          {allAbsolute ? (
            <>
              <NumberField label="X" prefix="X" {...field((each) => each.left, (value) => ({ left: px(value), right: null, inset: null }))} />
              <NumberField label="Y" prefix="Y" {...field((each) => each.top, (value) => ({ top: px(value), bottom: null, inset: null }))} />
            </>
          ) : null}
          <NumberField label="Rotation" prefix={<Icon icon={RotateClockwiseIcon} size={12} />} {...field((each) => each.rotate, (value) => rotatePatch(value))} suffix="°" />
        </div>
        {inFlow ? (
          <label className="flex h-6 cursor-pointer items-center gap-2 text-label text-text">
            <Checkbox checked={allAbsolute} onChange={onIgnoreAutoLayout} />
            Ignore auto layout
          </label>
        ) : null}
      </Section>

      <Section title="Layout">
        <div className="grid grid-cols-[minmax(0,1fr)_24px] items-center gap-x-1">
          <div className="flex min-w-0 flex-col gap-2">
            {AXES.map((axis) => {
              const mode = same(metrics.map((_, index) => modeOf(axis, index)))
              const open = LIMITS.filter((limit) => metrics.some((_, index) => limitOf(limit, axis, index) === null))
              return (
                <div key={axis} className="grid grid-cols-[minmax(0,1fr)_88px] gap-2">
                  <NumberField
                    label={axis === 'width' ? 'Width' : 'Height'}
                    prefix={axis === 'width' ? 'W' : 'H'}
                    {...field(measuredOn(axis), (value, each) => sizeTo(axis, Math.max(0, value), each))}
                    min={0}
                  />
                  <Select<SizeMode | Limit | ''>
                    label={`${axis === 'width' ? 'Width' : 'Height'} sizing`}
                    value={mode ?? ''}
                    options={[...SIZE_MODES, ...open.map((limit) => ({ value: limit, label: `Add ${limit} ${axis}` }))]}
                    placeholder={MIXED}
                    onChange={(next) => {
                      if (next === 'min' || next === 'max') onStyle((index) => ({ [`${next}-${axis}`]: px(measuredOn(axis)(metricsAt(index)) - extraOn(axis, metricsAt(index))) }))
                      else if (next !== '') setSize(axis, next, measuredOn(axis))
                    }}
                    className="h-7"
                  />
                </div>
              )
            })}
          </div>
          <IconButton
            icon={ratioLocked ? Link01Icon : Unlink01Icon}
            iconSize={13}
            size={24}
            selected={ratioLocked}
            label={ratioLocked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
            onClick={() => setRatioFor(ratioLocked ? null : selected)}
          />
        </div>
        {AXES.flatMap((axis) => LIMITS.filter((limit) => metrics.some((_, index) => limitOf(limit, axis, index) !== null)).map((limit) => (
          <div key={`${limit}-${axis}`} className="grid grid-cols-[minmax(0,1fr)_24px] items-center gap-x-1">
            <NumberField
              label={`${limit === 'min' ? 'Minimum' : 'Maximum'} ${axis}`}
              prefix={`${limit === 'min' ? 'Min' : 'Max'} ${axis === 'width' ? 'W' : 'H'}`}
              {...field((_, index) => limitOf(limit, axis, index), (value) => ({ [`${limit}-${axis}`]: px(Math.max(0, value)) }), (each) => measuredOn(axis)(each) - extraOn(axis, each))}
              min={0}
            />
            <IconButton icon={MinusSignIcon} iconSize={13} size={24} label={`Remove ${limit} ${axis}`} onClick={() => onStyle({ [`${limit}-${axis}`]: null })} />
          </div>
        )))}
        <div className="flex h-6 items-center justify-between">
          <h4 className={`m-0 text-label ${allFlex ? 'text-text' : 'text-dim'}`}>Auto layout</h4>
          <IconButton
            icon={allFlex ? MinusSignIcon : PlusSignIcon}
            iconSize={13}
            size={24}
            label={allFlex ? 'Remove auto layout (⌥⇧A)' : 'Add auto layout (⇧A)'}
            onClick={allFlex ? onRemoveAutoLayout : onAutoLayout}
          />
        </div>
        {allFlex ? (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
              <Labeled label="Flow">
                <ChoiceRow
                  label="Flow"
                  value={same(metrics.map((each) => each.direction))}
                  options={[{ value: 'column', label: 'Vertical', icon: ArrowDown02Icon }, { value: 'row', label: 'Horizontal', icon: ArrowRight02Icon }]}
                  onChange={(direction) => onStyle({ 'flex-direction': direction })}
                />
              </Labeled>
              <label className="flex h-7 cursor-pointer items-center gap-2 text-label text-text">
                <Checkbox checked={wrapped} onChange={(wrap) => onStyle({ 'flex-wrap': wrap ? 'wrap' : null })} />
                Wrap
              </label>
            </div>
            <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
              <Labeled label="Alignment">
                <div role="group" aria-label="Alignment" className="grid grid-cols-3 grid-rows-3 place-items-center rounded-md bg-field p-1" style={{ height: 64 }}>
                  {Array.from({ length: 9 }, (_, index) => {
                    const column = index % 3
                    const row = Math.floor(index / 3)
                    const on = cell?.column === column && cell.row === row
                    return (
                      <button
                        key={index}
                        type="button"
                        aria-label={`Align ${['top', 'middle', 'bottom'][row]} ${['left', 'centre', 'right'][column]}`}
                        aria-pressed={on}
                        onClick={() => onStyle((target) => alignmentPatch(metricsAt(target).direction, column, row))}
                        className="grid size-5 cursor-pointer place-items-center rounded-[4px] border-0 bg-transparent p-0 hover:bg-icon-fill"
                      >
                        <span className={on ? 'h-2.5 w-1 rounded-full bg-busy' : 'size-1 rounded-full bg-dim'} />
                      </button>
                    )
                  })}
                </div>
              </Labeled>
              <Labeled label="Gap">
                <div className="grid grid-cols-[minmax(0,1fr)_24px] items-center gap-1">
                  {/* A typed gap ends the spacing out, as picking an alignment does. */}
                  <NumberField
                    label="Gap"
                    prefix={<Icon icon={rowFlow ? ArrowHorizontalIcon : ArrowVerticalIcon} size={12} />}
                    {...field((each) => each.gap, (value, each) => ({ gap: px(Math.max(0, value)), ...(each.justify === 'space-between' ? { 'justify-content': 'flex-start' } : {}) }))}
                    {...(spaced ? { value: null, mixed: false } : {})}
                    placeholder="Auto"
                    min={0}
                  />
                  <IconButton
                    icon={rowFlow ? DistributeHorizontalCenterIcon : DistributeVerticalCenterIcon}
                    iconSize={13}
                    size={24}
                    selected={spaced}
                    label={spaced ? 'Fixed gap' : 'Auto gap (space between)'}
                    onClick={() => onStyle({ 'justify-content': spaced ? 'flex-start' : 'space-between' })}
                  />
                </div>
              </Labeled>
            </div>
          </>
        ) : null}
        <Labeled label="Padding">
          <div className="grid grid-cols-[minmax(0,1fr)_24px] items-start gap-1">
            {fourSides ? (
              <div className="grid grid-cols-2 gap-2">
                {padding('top', 'Top padding', (each) => each.paddingY, 'T')}
                {padding('right', 'Right padding', (each) => each.paddingRight, 'R')}
                {padding('bottom', 'Bottom padding', (each) => each.paddingBottom, 'B')}
                {padding('left', 'Left padding', (each) => each.paddingX, 'L')}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="Horizontal padding" prefix={<Icon icon={ArrowHorizontalIcon} size={12} />} {...field((each) => each.paddingX, (value) => ({ 'padding-left': px(Math.max(0, value)), 'padding-right': px(Math.max(0, value)) }))} min={0} />
                <NumberField label="Vertical padding" prefix={<Icon icon={ArrowVerticalIcon} size={12} />} {...field((each) => each.paddingY, (value) => ({ 'padding-top': px(Math.max(0, value)), 'padding-bottom': px(Math.max(0, value)) }))} min={0} />
              </div>
            )}
            <IconButton icon={BorderFullIcon} iconSize={13} size={24} selected={fourSides} label={fourSides ? 'Padding per axis' : 'Padding per side'} disabled={fourSides && unevenPadding} onClick={() => setSidesFor({ selection: selected, on: !fourSides })} />
          </div>
        </Labeled>
        <label className="flex h-6 cursor-pointer items-center gap-2 text-label text-text">
          <Checkbox checked={clipped} onChange={(clip) => onStyle(clip ? { overflow: 'hidden' } : { overflow: null, 'overflow-x': null, 'overflow-y': null })} />
          Clip content
        </label>
      </Section>

      <Section title="Appearance">
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Opacity" {...field((each) => each.opacity * 100, (value) => ({ opacity: value >= 100 ? null : String(Math.round(Math.max(0, value)) / 100) }))} min={0} max={100} suffix="%" />
          <NumberField label="Corner radius" prefix="R" {...field((each) => each.radius, (value) => ({ 'border-radius': value <= 0 ? null : px(value) }))} min={0} />
        </div>
      </Section>

      <FillSection metrics={metrics} onStyle={onStyle} onPreview={onPreviewStyle} />

      <Section
        title="Stroke"
        action={bordered
          ? { kind: 'remove', label: 'Remove stroke', onClick: () => onStyle({ border: null, 'border-width': null, 'border-style': null, 'border-color': null }) }
          : { kind: 'add', label: 'Add stroke', onClick: () => onStyle({ border: `1px solid ${NEW_COLOUR}` }) }}
      >
        {bordered ? (
          // Width and colour are set on their own, so a dashed line stays dashed and each layer keeps what was not typed.
          // Of several, a layer without a border gets a solid one with the width, or the field would stay on Mixed.
          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <NumberField label="Stroke width" {...field((each) => each.borderWidth, (value, each) => ({
              'border-width': px(Math.max(0, value)),
              ...(each.borderWidth === 0 ? { 'border-style': 'solid' } : {}),
            }))} min={0} suffix="px" />
            <ColorField
              label="Stroke"
              value={same(metrics.map(borderHex))}
              onCommit={(hex) => onStyle({ 'border-color': hex })}
              onPreview={(hex) => onPreviewStyle({ 'border-color': hex })}
            />
          </div>
        ) : undefined}
      </Section>

      {holdsWords ? (
        <Section title="Typography">
          {editableWords === null ? null : (
            <WordsField key={editableWords} value={wordsOf(tree, editableWords)} onCommit={(value) => onText(editableWords, value)} />
          )}
          <Select<string>
            label="Font family"
            value={family ?? ''}
            options={families}
            placeholder={MIXED}
            onChange={(next) => {
              if (next !== family) onStyle({ 'font-family': next })
            }}
            className="h-7"
          />
          <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-2">
            <Select<(typeof WEIGHTS)[number]['value'] | ''>
              label="Font weight"
              value={WEIGHTS.find((option) => option.value === weight)?.value ?? ''}
              options={WEIGHTS}
              placeholder={weight === null ? MIXED : String(first.fontWeight)}
              onChange={(next) => {
                if (next !== '') onStyle({ 'font-weight': next })
              }}
              className="h-7"
            />
            <NumberField label="Font size" {...field((each) => each.fontSize, (value) => ({ 'font-size': px(Math.max(1, value)) }))} min={1} suffix="px" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Labeled label="Line height">
              <NumberField label="Line height" {...field((each) => each.lineHeight, (value) => ({ 'line-height': px(Math.max(0, value)) }), (each) => each.lineHeight ?? Math.round(each.fontSize * 1.2))} min={0} placeholder="Auto" suffix="px" />
            </Labeled>
            <Labeled label="Letter spacing">
              <NumberField label="Letter spacing" {...field((each) => letterSpacingPercent(each.letterSpacing, each.fontSize), (value) => letterSpacingPatch(value))} suffix="%" />
            </Labeled>
          </div>
          <Labeled label="Alignment">
            <div className="grid grid-cols-[4fr_3fr] gap-2">
              <ChoiceRow
                label="Text alignment"
                value={align}
                options={[
                  { value: 'left', label: 'Align left', icon: TextAlignLeftIcon },
                  { value: 'center', label: 'Align centre', icon: TextAlignCenterIcon },
                  { value: 'right', label: 'Align right', icon: TextAlignRightIcon },
                  { value: 'justify', label: 'Justify', icon: TextAlignJustifyLeftIcon },
                ]}
                onChange={(next) => onStyle({ 'text-align': next })}
              />
              <ChoiceRow
                label="Vertical alignment"
                value={vertical}
                disabled={!placesWords}
                options={[
                  { value: 'top', label: 'Align top', icon: AlignTopIcon },
                  { value: 'middle', label: 'Align middle', icon: AlignVerticalCenterIcon },
                  { value: 'bottom', label: 'Align bottom', icon: AlignBottomIcon },
                ]}
                onChange={(side) => onStyle((index) => verticalAlignPatch(metricsAt(index), side))}
              />
            </div>
          </Labeled>
          <Labeled label="Resizing">
            <ChoiceRow
              label="Text resizing"
              value={resizing}
              options={[
                { value: 'width', label: 'Auto width', icon: ArrowHorizontalIcon },
                { value: 'height', label: 'Auto height', icon: ArrowVerticalIcon },
                { value: 'fixed', label: 'Fixed size', icon: SquareIcon },
              ]}
              onChange={resizeText}
            />
          </Labeled>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <Select<(typeof CASES)[number]['value'] | ''>
              label="Letter case"
              value={CASES.find((option) => option.value === letterCase)?.value ?? ''}
              options={CASES}
              placeholder={MIXED}
              onChange={(next) => {
                if (next !== '') onStyle({ 'text-transform': next === 'none' ? null : next })
              }}
              className="h-7"
            />
            <div className="flex h-7 items-center gap-0.5 rounded-md bg-field p-0.5">
              <IconButton icon={TextUnderlineIcon} iconSize={14} size={24} label="Underline" aria-pressed={decorated('underline')} selected={decorated('underline')} onClick={() => decorate('underline', !decorated('underline'))} />
              <IconButton icon={TextStrikethroughIcon} iconSize={14} size={24} label="Strikethrough" aria-pressed={decorated('line-through')} selected={decorated('line-through')} onClick={() => decorate('line-through', !decorated('line-through'))} />
            </div>
          </div>
          <Labeled label="Colour">
            <ColorField label="Text" value={same(metrics.map((each) => readColor(each.color)?.hex ?? null))} onCommit={(hex) => onStyle({ color: hex })} onPreview={(hex) => onPreviewStyle({ color: hex })} />
          </Labeled>
        </Section>
      ) : null}

      <ExportSection title="Export frame" onExport={onExport} />
    </>
  )
}

/** A border's colour as hex, null for a layer without a border or a colour outside sRGB. */
const borderHex = (metrics: LayerMetrics) => (metrics.borderWidth > 0 ? readColor(metrics.borderColor)?.hex ?? null : null)

function FillSection({ metrics, onStyle, onPreview }: { metrics: readonly LayerMetrics[]; onStyle: (patch: Patch) => void; onPreview: (patch: Patch) => void }) {
  const shown = metrics.some(hasFill)
  const picture = metrics.some((each) => each.backgroundImage)
  return (
    <Section
      title="Fill"
      action={shown || picture
        ? { kind: 'remove', label: 'Remove fill', onClick: () => onStyle({ background: null, 'background-color': null, 'background-image': null }) }
        : { kind: 'add', label: 'Add fill', onClick: () => onStyle({ 'background-color': NEW_COLOUR }) }}
    >
      {shown || picture ? (
        <>
          {picture ? <p className="m-0 text-label text-muted">Gradient or picture</p> : null}
          <ColorField label="Fill" value={same(metrics.map((each) => (hasFill(each) ? readColor(each.background)?.hex ?? null : null)))} onCommit={(hex) => onStyle({ 'background-color': hex })} onPreview={(hex) => onPreview({ 'background-color': hex })} />
        </>
      ) : undefined}
    </Section>
  )
}

const SCALES = [
  { value: '1', label: '1x' },
  { value: '2', label: '2x' },
  { value: '3', label: '3x' },
] as const

/** The active frame, or every frame, as PNGs at the scale picked. */
function ExportSection({ title, onExport }: { title: string; onExport: (scale: number) => Promise<void> }) {
  const [scale, setScale] = useState<(typeof SCALES)[number]['value']>('2')
  const [busy, setBusy] = useState(false)
  return (
    <Section title="Export">
      <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
        <Select label="Export scale" value={scale} options={SCALES} onChange={setScale} className="h-7" />
        <Button
          size="compact"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            onExport(Number(scale))
              .catch((error: unknown) => toast.error(`Not exported: ${error instanceof Error ? error.message : 'it could not be drawn'}.`))
              .finally(() => setBusy(false))
          }}
        >
          {title}
        </Button>
      </div>
    </Section>
  )
}

/** The words of one text layer; they count when the field loses focus or on Cmd+Enter. */
function WordsField({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <textarea
      aria-label="Text"
      value={text}
      rows={Math.min(6, Math.max(2, Math.ceil(text.length / 32)))}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text !== value) onCommit(text)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.metaKey) event.currentTarget.blur()
        if (event.key === 'Escape') {
          event.stopPropagation()
          setText(value)
        }
      }}
      className="w-full resize-none rounded-md border border-transparent bg-field px-2 py-1.5 text-label text-text outline-none focus:border-field-focus"
    />
  )
}

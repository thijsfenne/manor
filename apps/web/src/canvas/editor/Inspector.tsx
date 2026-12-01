import { useEffect, useState } from 'react'
import { toast } from '../../notices'
import { AlignBottomIcon, AlignTopIcon, AlignVerticalCenterIcon, ArrowDown02Icon, ArrowHorizontalIcon, ArrowRight02Icon, ArrowVerticalIcon, MinusSignIcon, PlusSignIcon, RotateClockwiseIcon, TextAlignCenterIcon, TextAlignLeftIcon, TextAlignRightIcon } from '@hugeicons/core-free-icons'
import type { CanvasLayerTree } from '@manor/canvas'
import { CANVAS_NEW_FRAME } from '@manor/contracts'
import { Icon } from '../../components/Icon'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { IconButton } from '../../components/ui/IconButton'
import { Select } from '../../components/ui/Select'
import { alignmentCell, alignmentPatch, frameSide, frameTitle, readColor, readSizeMode, sizePatch, type Axis, type SizeMode } from './editorModel'
import { ChoiceRow, ColorField, Labeled, MIXED, NumberField, Section, TextField } from './fields'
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
  onStyle: (patch: StylePatch) => void
  onFrameStyle: (patch: Patch) => void
  /** A colour picker's drag shown on the canvas without a step of its own; the picker's close stores it through `onStyle`. */
  onPreviewStyle: (patch: Patch) => void
  onPreviewFrameStyle: (patch: Patch) => void
  /** A new name or size for the frame, already checked. */
  onFrame: (change: { title: string } | { width: number } | { height: number }) => void
  onText: (id: string, text: string) => void
  /** Auto layout for the targets and its removal, as Shift+A and Alt+Shift+A give them. */
  onAutoLayout: () => void
  onRemoveAutoLayout: () => void
  /** Saves the active frame as a PNG at a scale of 1, 2 or 3. */
  onExport: (scale: number) => Promise<void>
}

/**
 * The selected layers' properties as the browser computed them, written back as inline
 * style the same allowlists check as an agent's HTML. Only what a static frame may hold is
 * offered: place, size and auto layout (flex), opacity and corners, fill, stroke, type and
 * export. With several
 * layers selected a field shows what they share, Mixed where they differ, and a typed value
 * goes to all of them; what reads one layer alone, such as its words, stands down.
 */
export function Inspector({ tree, targets, text, metrics, frame, onStyle, onFrameStyle, onPreviewStyle, onPreviewFrameStyle, onFrame, onText, onAutoLayout, onRemoveAutoLayout, onExport }: InspectorProps) {
  if (targets.length === 0) {
    const [own] = metrics ?? []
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
        </Section>
        {own === undefined ? null : <FillSection metrics={[own]} onStyle={onFrameStyle} onPreview={onPreviewFrameStyle} />}
        <ExportSection onExport={onExport} />
      </>
    )
  }
  if (metrics === null || metrics.length !== targets.length) return <div className="p-3 text-label text-dim">Select a layer to change it.</div>

  const many = metrics.length > 1
  const [first] = metrics
  if (first === undefined) return null
  /** A number field's value: what every target shares, or Mixed. Compared as the field shows it. */
  const number = (pick: (metrics: LayerMetrics) => number | null) => {
    const values = metrics.map((each) => {
      const value = pick(each)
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
  const align = same(metrics.map((each) => (each.textAlign === 'center' || each.textAlign === 'right' ? each.textAlign : 'left')))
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

  return (
    <>
      <Section title="Position">
        <div className="grid grid-cols-2 gap-2">
          {allAbsolute ? (
            <>
              <NumberField label="X" prefix="X" {...number((each) => each.left)} onCommit={(value) => onStyle({ left: px(value), right: null, inset: null })} />
              <NumberField label="Y" prefix="Y" {...number((each) => each.top)} onCommit={(value) => onStyle({ top: px(value), bottom: null, inset: null })} />
            </>
          ) : null}
          <NumberField label="Rotation" prefix={<Icon icon={RotateClockwiseIcon} size={12} />} {...number((each) => each.rotate)} suffix="°" onCommit={(value) => onStyle(rotatePatch(value))} />
        </div>
      </Section>

      <Section title="Layout">
        {(['width', 'height'] as const).map((axis) => {
          const mode = same(metrics.map((_, index) => modeOf(axis, index)))
          const measured = (each: LayerMetrics) => (axis === 'width' ? each.width : each.height)
          return (
            <div key={axis} className="grid grid-cols-[minmax(0,1fr)_88px] gap-2">
              <NumberField
                label={axis === 'width' ? 'Width' : 'Height'}
                prefix={axis === 'width' ? 'W' : 'H'}
                {...number(measured)}
                min={0}
                onCommit={(value) => setSize(axis, 'fixed', () => value)}
              />
              <Select<SizeMode | ''>
                label={`${axis === 'width' ? 'Width' : 'Height'} sizing`}
                value={mode ?? ''}
                options={SIZE_MODES}
                placeholder={MIXED}
                onChange={(next) => {
                  if (next !== '') setSize(axis, next, measured)
                }}
                className="h-7"
              />
            </div>
          )
        })}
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
            <Labeled label="Flow">
              <ChoiceRow
                label="Flow"
                value={same(metrics.map((each) => each.direction))}
                options={[{ value: 'column', label: 'Vertical', icon: ArrowDown02Icon }, { value: 'row', label: 'Horizontal', icon: ArrowRight02Icon }]}
                onChange={(direction) => onStyle({ 'flex-direction': direction })}
              />
            </Labeled>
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
                <NumberField label="Gap" prefix={<Icon icon={metrics.every((each) => each.direction === 'row') ? ArrowHorizontalIcon : ArrowVerticalIcon} size={12} />} {...number((each) => each.gap)} min={0} onCommit={(value) => onStyle({ gap: px(value) })} />
              </Labeled>
            </div>
          </>
        ) : null}
        <Labeled label="Padding">
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Horizontal padding" prefix={<Icon icon={ArrowHorizontalIcon} size={12} />} {...number((each) => each.paddingX)} min={0} onCommit={(value) => onStyle({ 'padding-left': px(value), 'padding-right': px(value) })} />
            <NumberField label="Vertical padding" prefix={<Icon icon={ArrowVerticalIcon} size={12} />} {...number((each) => each.paddingY)} min={0} onCommit={(value) => onStyle({ 'padding-top': px(value), 'padding-bottom': px(value) })} />
          </div>
        </Labeled>
        <label className="flex h-6 cursor-pointer items-center gap-2 text-label text-text">
          <Checkbox checked={clipped} onChange={(clip) => onStyle(clip ? { overflow: 'hidden' } : { overflow: null, 'overflow-x': null, 'overflow-y': null })} />
          Clip content
        </label>
      </Section>

      <Section title="Appearance">
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Opacity" {...number((each) => each.opacity * 100)} min={0} max={100} suffix="%" onCommit={(value) => onStyle({ opacity: value >= 100 ? null : String(Math.round(value) / 100) })} />
          <NumberField label="Corner radius" prefix="R" {...number((each) => each.radius)} min={0} onCommit={(value) => onStyle({ 'border-radius': value === 0 ? null : px(value) })} />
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
            <NumberField label="Stroke width" {...number((each) => each.borderWidth)} min={0} suffix="px" onCommit={(value) => onStyle((index) => ({
              'border-width': px(value),
              ...(metricsAt(index).borderWidth === 0 ? { 'border-style': 'solid' } : {}),
            }))} />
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
            <NumberField label="Font size" {...number((each) => each.fontSize)} min={1} suffix="px" onCommit={(value) => onStyle({ 'font-size': px(value) })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Labeled label="Line height">
              <NumberField label="Line height" {...number((each) => each.lineHeight)} min={0} placeholder="Auto" suffix="px" onCommit={(value) => onStyle({ 'line-height': px(value) })} />
            </Labeled>
            <Labeled label="Letter spacing">
              <NumberField label="Letter spacing" {...number((each) => letterSpacingPercent(each.letterSpacing, each.fontSize))} suffix="%" onCommit={(value) => onStyle(letterSpacingPatch(value))} />
            </Labeled>
          </div>
          <Labeled label="Alignment">
            <div className="grid grid-cols-2 gap-2">
              <ChoiceRow
                label="Text alignment"
                value={align}
                options={[
                  { value: 'left', label: 'Align left', icon: TextAlignLeftIcon },
                  { value: 'center', label: 'Align centre', icon: TextAlignCenterIcon },
                  { value: 'right', label: 'Align right', icon: TextAlignRightIcon },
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
          <Labeled label="Colour">
            <ColorField label="Text" value={same(metrics.map((each) => readColor(each.color)?.hex ?? null))} onCommit={(hex) => onStyle({ color: hex })} onPreview={(hex) => onPreviewStyle({ color: hex })} />
          </Labeled>
        </Section>
      ) : null}

      <ExportSection onExport={onExport} />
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

/** The active frame as a PNG, at the scale picked. */
function ExportSection({ onExport }: { onExport: (scale: number) => Promise<void> }) {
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
              .catch((error: unknown) => toast.error(`The frame was not exported: ${error instanceof Error ? error.message : 'it could not be drawn'}.`))
              .finally(() => setBusy(false))
          }}
        >
          Export frame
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

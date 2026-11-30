import { useEffect, useState } from 'react'
import { ArrowDown02Icon, ArrowHorizontalIcon, ArrowRight02Icon, ArrowVerticalIcon, TextAlignCenterIcon, TextAlignLeftIcon, TextAlignRightIcon } from '@hugeicons/core-free-icons'
import { Icon } from '../../components/Icon'
import type { CanvasLayerTree } from '@manor/canvas'
import { Select } from '../../components/ui/Select'
import { alignmentCell, alignmentPatch, readColor, readSizeMode, sizePatch, type Axis, type SizeMode } from './editorModel'
import { ChoiceRow, ColorField, NumberField, Section, fieldBox } from './fields'
import type { LayerMetrics } from './measure'

type Patch = Record<string, string | null>

const SIZE_MODES = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'fit', label: 'Fit' },
  { value: 'fill', label: 'Fill' },
] as const

const WEIGHTS = [
  { value: '300', label: 'Light' },
  { value: '400', label: 'Regular' },
  { value: '500', label: 'Medium' },
  { value: '600', label: 'Semibold' },
  { value: '700', label: 'Bold' },
  { value: '800', label: 'Extra bold' },
] as const

/** A fill or border added where there was none: a neutral grey that shows on light and dark designs. */
const NEW_COLOUR = 'silver'

const px = (value: number) => `${Math.round(value * 10) / 10}px`

function wordsOf(tree: CanvasLayerTree, id: string) {
  const layer = tree.layers[id]
  return layer?.kind === 'text' ? layer.text : ''
}

interface InspectorProps {
  tree: CanvasLayerTree
  /** The layer the inspector shows: the element that is selected, or the one holding a selected text. Null for the frame. */
  target: string | null
  /** The selected text layer, whose words the Text section edits. */
  text: string | null
  metrics: LayerMetrics | null
  frame: { width: number; height: number }
  /** Style changes for the target, or for every selected element when several are. */
  onStyle: (patch: Patch) => void
  onFrameStyle: (patch: Patch) => void
  onText: (id: string, text: string) => void
}

/**
 * The selected layer's properties as the browser computed them, written back as inline
 * style the same allowlists check as an agent's HTML. Only what a static frame may hold is
 * offered: size and place, flex, corners, fill, border, opacity and type.
 */
export function Inspector({ tree, target, text, metrics, frame, onStyle, onFrameStyle, onText }: InspectorProps) {
  if (metrics === null) return <div className="p-3 text-label text-dim">Select a layer to change it.</div>

  const fill = readColor(metrics.background)
  const hasFill = fill !== null && fill.alpha > 0
  if (target === null) {
    return (
      <>
        <Section title="Frame">
          <div className="grid grid-cols-2 gap-2">
            <div className={fieldBox}><span className="text-meta text-dim">W</span><span className="tabular-nums">{frame.width}</span></div>
            <div className={fieldBox}><span className="text-meta text-dim">H</span><span className="tabular-nums">{frame.height}</span></div>
          </div>
        </Section>
        <FillSection metrics={metrics} onStyle={onFrameStyle} />
      </>
    )
  }

  const layer = tree.layers[target]
  const style = layer?.kind === 'element' ? layer.attrs.style ?? '' : ''
  const mode = (axis: Axis) => readSizeMode(style, axis, metrics.parent, metrics.block)
  const setSize = (axis: Axis, next: SizeMode, borderBox: number) =>
    onStyle(sizePatch(next, axis, metrics.parent, borderBox - (axis === 'width' ? metrics.extraX : metrics.extraY)))
  const words = layer?.kind === 'element' ? layer.children.flatMap((child) => {
    const held = tree.layers[child]
    return held?.kind === 'text' ? [held] : []
  }) : []
  const editableWords = text ?? (layer?.kind === 'element' && words.length === 1 && layer.children.length === 1 ? words[0]?.id ?? null : null)
  const cell = metrics.flex ? alignmentCell(metrics.direction, metrics.justify, metrics.align) : null

  return (
    <>
      <Section title="Layout">
        {metrics.absolute ? (
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="X" prefix="X" value={metrics.left} onCommit={(value) => onStyle({ left: px(value), right: null, inset: null })} />
            <NumberField label="Y" prefix="Y" value={metrics.top} onCommit={(value) => onStyle({ top: px(value), bottom: null, inset: null })} />
          </div>
        ) : null}
        {(['width', 'height'] as const).map((axis) => (
          <div key={axis} className="grid grid-cols-[minmax(0,1fr)_88px] gap-2">
            <NumberField
              label={axis === 'width' ? 'Width' : 'Height'}
              prefix={axis === 'width' ? 'W' : 'H'}
              value={axis === 'width' ? metrics.width : metrics.height}
              min={0}
              onCommit={(value) => setSize(axis, 'fixed', value)}
            />
            <Select
              label={`${axis === 'width' ? 'Width' : 'Height'} sizing`}
              value={mode(axis)}
              options={SIZE_MODES}
              onChange={(next) => setSize(axis, next, axis === 'width' ? metrics.width : metrics.height)}
              className="h-7"
            />
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Horizontal padding" prefix={<Icon icon={ArrowHorizontalIcon} size={12} />} value={metrics.paddingX} min={0} onCommit={(value) => onStyle({ 'padding-left': px(value), 'padding-right': px(value) })} />
          <NumberField label="Vertical padding" prefix={<Icon icon={ArrowVerticalIcon} size={12} />} value={metrics.paddingY} min={0} onCommit={(value) => onStyle({ 'padding-top': px(value), 'padding-bottom': px(value) })} />
        </div>
      </Section>

      <Section
        title="Flex"
        action={metrics.flex
          ? { kind: 'remove', label: 'Remove flex', onClick: () => onStyle({ display: null, 'flex-direction': null, gap: null, 'justify-content': null, 'align-items': null }) }
          : { kind: 'add', label: 'Add flex', onClick: () => onStyle({ display: 'flex' }) }}
      >
        {metrics.flex ? (
          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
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
                    onClick={() => onStyle(alignmentPatch(metrics.direction, column, row))}
                    className="grid size-5 cursor-pointer place-items-center rounded-[4px] border-0 bg-transparent p-0 hover:bg-icon-fill"
                  >
                    <span className={on ? 'h-2.5 w-1 rounded-full bg-busy' : 'size-1 rounded-full bg-dim'} />
                  </button>
                )
              })}
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <ChoiceRow
                label="Direction"
                value={metrics.direction}
                options={[{ value: 'column', label: 'Vertical', icon: ArrowDown02Icon }, { value: 'row', label: 'Horizontal', icon: ArrowRight02Icon }]}
                onChange={(direction) => onStyle({ 'flex-direction': direction })}
              />
              <NumberField label="Gap" prefix="Gap" value={metrics.gap} min={0} onCommit={(value) => onStyle({ gap: px(value) })} />
            </div>
          </div>
        ) : undefined}
      </Section>

      <Section title="Radius">
        <NumberField label="Corner radius" prefix="R" value={metrics.radius} min={0} onCommit={(value) => onStyle({ 'border-radius': value === 0 ? null : px(value) })} />
      </Section>

      <FillSection metrics={metrics} onStyle={onStyle} hasFill={hasFill} />

      <Section
        title="Border"
        action={metrics.borderWidth > 0
          ? { kind: 'remove', label: 'Remove border', onClick: () => onStyle({ border: null, 'border-width': null, 'border-style': null, 'border-color': null }) }
          : { kind: 'add', label: 'Add border', onClick: () => onStyle({ border: `1px solid ${NEW_COLOUR}` }) }}
      >
        {metrics.borderWidth > 0 ? (
          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <NumberField label="Border width" value={metrics.borderWidth} min={0} suffix="px" onCommit={(value) => onStyle({ border: `${px(value)} solid ${readColor(metrics.borderColor)?.hex ?? NEW_COLOUR}` })} />
            <ColorField label="Border" value={readColor(metrics.borderColor)?.hex ?? null} onCommit={(hex) => onStyle({ border: `${px(metrics.borderWidth)} solid ${hex}` })} />
          </div>
        ) : undefined}
      </Section>

      <Section title="Opacity">
        <NumberField label="Opacity" value={metrics.opacity * 100} min={0} max={100} suffix="%" onCommit={(value) => onStyle({ opacity: value >= 100 ? null : String(Math.round(value) / 100) })} />
      </Section>

      {words.length > 0 || text !== null ? (
        <Section title="Text">
          {editableWords === null ? null : (
            <WordsField key={editableWords} value={wordsOf(tree, editableWords)} onCommit={(value) => onText(editableWords, value)} />
          )}
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Font size" value={metrics.fontSize} min={1} suffix="px" onCommit={(value) => onStyle({ 'font-size': px(value) })} />
            <Select
              label="Font weight"
              value={String(Math.round(metrics.fontWeight / 100) * 100) as (typeof WEIGHTS)[number]['value']}
              options={WEIGHTS}
              placeholder={String(metrics.fontWeight)}
              onChange={(weight) => onStyle({ 'font-weight': weight })}
              className="h-7"
            />
            <NumberField label="Line height" prefix="LH" value={metrics.lineHeight} min={0} onCommit={(value) => onStyle({ 'line-height': px(value) })} />
            <ColorField label="Text" value={readColor(metrics.color)?.hex ?? null} onCommit={(hex) => onStyle({ color: hex })} />
          </div>
          <ChoiceRow
            label="Text alignment"
            value={metrics.textAlign === 'center' || metrics.textAlign === 'right' ? metrics.textAlign : 'left'}
            options={[
              { value: 'left', label: 'Align left', icon: TextAlignLeftIcon },
              { value: 'center', label: 'Align centre', icon: TextAlignCenterIcon },
              { value: 'right', label: 'Align right', icon: TextAlignRightIcon },
            ]}
            onChange={(align) => onStyle({ 'text-align': align })}
          />
        </Section>
      ) : null}
    </>
  )
}

function FillSection({ metrics, onStyle, hasFill }: { metrics: LayerMetrics; onStyle: (patch: Patch) => void; hasFill?: boolean }) {
  const fill = readColor(metrics.background)
  const shown = hasFill ?? (fill !== null && fill.alpha > 0)
  return (
    <Section
      title="Fill"
      action={shown || metrics.backgroundImage
        ? { kind: 'remove', label: 'Remove fill', onClick: () => onStyle({ background: null, 'background-color': null, 'background-image': null }) }
        : { kind: 'add', label: 'Add fill', onClick: () => onStyle({ 'background-color': NEW_COLOUR }) }}
    >
      {shown || metrics.backgroundImage ? (
        <>
          {metrics.backgroundImage ? <p className="m-0 text-label text-muted">Gradient or picture</p> : null}
          <ColorField label="Fill" value={fill?.hex ?? null} onCommit={(hex) => onStyle({ 'background-color': hex })} />
        </>
      ) : undefined}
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

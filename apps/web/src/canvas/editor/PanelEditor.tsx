import { useRef, type ReactNode } from 'react'
import { ArrowExpand01Icon, ArrowLeft01Icon, Cancel01Icon, Delete02Icon, LeftToRightBlockQuoteIcon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { nameLayer } from '@manor/canvas'
import type { LayerQuote } from '@manor/contracts'
import { IconButton } from '../../components/ui/IconButton'
import { DesignTitle, SessionStage, StaleNotice } from './CanvasEditor'
import { ShortcutSheet, useEditorKeys } from './editorKeys'
import { readColor, sizePatch, type Axis } from './editorModel'
import { ColorField, NumberField } from './fields'
import type { LayerMetrics } from './measure'
import { Toolbar } from './Toolbar'
import { SAVE_LABEL, type EditorSession } from './useEditorSession'

/** What the panel's header offers around the design it shows. */
export interface PanelChrome {
  /** The folder the design sits in, shown before its name. */
  folder: string | null
  onBack: () => void
  onRemove: () => void
  onHide: () => void
  /** A layer quoted into this chat's composer; the panel adds the design. */
  onQuote: (quote: Omit<LayerQuote, 'designId'>) => void
  connected: boolean
}

const NOTHING = () => {}
const px = (value: number) => `${Math.round(value * 10) / 10}px`

/** The value every metric shares, rounded as a field shows it, or Mixed. */
function shared(metrics: readonly LayerMetrics[], pick: (each: LayerMetrics) => number) {
  const values = metrics.map((each) => Math.round(pick(each) * 10) / 10)
  return { value: values[0] ?? null, mixed: values.some((value) => value !== values[0]) }
}

/** The panel's header row: back to the list, where the design sits, and what to do with it. */
export function PanelHeader({ title, onRename, chrome, children }: { title: string; onRename?: (title: string) => void; chrome: PanelChrome; children?: ReactNode }) {
  return (
    <div className="flex h-11 min-w-0 items-center gap-1 border-b border-line pr-2 pl-1.5">
      <IconButton icon={ArrowLeft01Icon} label="All designs" onClick={chrome.onBack} />
      <span className="flex min-w-0 flex-1 items-center gap-1 text-label">
        {chrome.folder === null ? null : (
          <>
            <span className="min-w-0 shrink truncate text-dim">{chrome.folder}</span>
            <span aria-hidden className="shrink-0 text-dim">/</span>
          </>
        )}
        <DesignTitle title={title} onRename={onRename} />
      </span>
      {children}
      <IconButton icon={Delete02Icon} label="Remove design" disabled={!chrome.connected} onClick={chrome.onRemove} />
      <IconButton icon={Cancel01Icon} label="Hide design" onClick={chrome.onHide} />
    </div>
  )
}

/**
 * The selected layers' few properties the panel shows over its stage: fill, corners, size,
 * and type size for words, with the way to quote the layer in the chat and `•••` for the
 * full editor, where everything else is.
 */
function PropertyBar({ session, onQuote, onMore }: { session: EditorSession; onQuote: (() => void) | null; onMore: () => void }) {
  const s = session
  const metrics = s.targetMetrics
  if (s.targets.length === 0 || metrics === null || metrics.length !== s.targets.length) return null
  const [first] = metrics
  if (first === undefined) return null
  const fills = metrics.map((each) => readColor(each.background))
  const fill = fills.every((each) => each?.hex === fills[0]?.hex && (each?.alpha ?? 0) > 0) ? fills[0]?.hex ?? null : null
  const holdsWords = s.primaryLayer?.kind === 'text' || s.targets.some((id) => {
    const target = s.tree.layers[id]
    return target?.kind === 'element' && target.children.some((child) => s.tree.layers[child]?.kind === 'text')
  })
  const size = (axis: Axis) => (value: number) => s.styleSelected((index) => {
    const each = metrics[index] ?? first
    return sizePatch('fixed', axis, each.parent, value - (axis === 'width' ? each.extraX : each.extraY))
  })
  return (
    <div
      role="toolbar"
      aria-label="Layer properties"
      className="absolute bottom-16 left-1/2 z-[1] flex max-w-[calc(100%-16px)] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-xl border border-line bg-raised p-1.5 shadow-popover"
    >
      <div className="w-[104px] shrink-0">
        <ColorField
          label="Fill"
          value={fill}
          onCommit={(hex) => s.styleSelected({ 'background-color': hex })}
          onPreview={(hex) => s.previewSelected({ 'background-color': hex })}
        />
      </div>
      <div className="w-[64px] shrink-0">
        <NumberField label="Corner radius" prefix="R" {...shared(metrics, (each) => each.radius)} min={0} onCommit={(value) => s.styleSelected({ 'border-radius': value === 0 ? null : px(value) })} />
      </div>
      <div className="w-[72px] shrink-0">
        <NumberField label="Width" prefix="W" {...shared(metrics, (each) => each.width)} min={0} onCommit={size('width')} />
      </div>
      <div className="w-[72px] shrink-0">
        <NumberField label="Height" prefix="H" {...shared(metrics, (each) => each.height)} min={0} onCommit={size('height')} />
      </div>
      {holdsWords ? (
        <div className="w-[72px] shrink-0">
          <NumberField label="Font size" {...shared(metrics, (each) => each.fontSize)} min={1} suffix="px" onCommit={(value) => s.styleSelected({ 'font-size': px(value) })} />
        </div>
      ) : null}
      <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-line" />
      {onQuote === null ? null : <IconButton icon={LeftToRightBlockQuoteIcon} iconSize={15} size={28} label="Quote in chat" onClick={onQuote} />}
      <IconButton icon={MoreHorizontalIcon} iconSize={15} size={28} label="All properties" onClick={onMore} />
    </div>
  )
}

/**
 * A design open for editing inside the Design panel: the canvas with the drawing bar at its
 * foot and, for a selection, the property bar over it. The full screen editor takes over the
 * same session; while it is open (`paused`) the panel draws no stage of its own.
 */
export function PanelEditor({ session, chrome, paused, onFull, onReload }: {
  session: EditorSession
  chrome: PanelChrome
  paused: boolean
  onFull: () => void
  onReload: () => void
}) {
  const s = session
  const root = useRef<HTMLDivElement>(null)
  useEditorKeys(s, root, { modal: false, onEscapeEmpty: NOTHING })

  const primary = s.primary
  const quote = primary === null || s.selection.length !== 1 ? null : () => {
    const name = nameLayer(s.tree, primary)
    if (name === undefined) return
    chrome.onQuote({ frameId: s.present.id, layerId: primary, frameTitle: s.present.title.slice(0, 200), ...name })
  }

  return (
    <div ref={root} className="grid min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)]">
      <PanelHeader title={s.title} onRename={s.onRename} chrome={chrome}>
        <span className={`mr-1 shrink-0 text-meta ${s.saveState.state === 'failed' ? 'text-danger' : 'text-dim'}`} aria-live="polite">
          {s.saveState.state === 'saved' ? '' : SAVE_LABEL[s.saveState.state]}
        </span>
        <button
          type="button"
          onClick={() => s.requestFit('all')}
          aria-label="Zoom to fit (⇧1)"
          className="h-8 shrink-0 cursor-pointer rounded-button border-0 bg-transparent px-1.5 text-label text-muted tabular-nums hover:bg-icon-fill hover:text-text"
        >
          {Math.round(s.camera.zoom * 100)}%
        </button>
        <IconButton icon={ArrowExpand01Icon} label="Full screen" onClick={onFull} />
      </PanelHeader>
      {paused ? (
        <div className="grid place-items-center p-4 text-label text-dim">Open in the full screen editor.</div>
      ) : (
        <div className="relative grid min-h-0 min-w-0 bg-surface-2">
          <SessionStage session={s} />
          <PropertyBar session={s} onQuote={quote} onMore={onFull} />
          <Toolbar
            tool={s.hand ? 'hand' : s.tool}
            onTool={s.setTool}
            onUndo={s.undo}
            onRedo={s.redo}
            canUndo={s.canUndo}
            canRedo={s.canRedo}
            layoutId="canvas-panel-tool"
          />
          <StaleNotice session={s} onReload={onReload} />
          <ShortcutSheet open={s.showShortcuts} onClose={() => s.setShowShortcuts(false)} />
        </div>
      )}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CANVAS_NAME_CHARS } from '@manor/contracts'
import { ArrowLeft01Icon, Cancel01Icon, FitToScreenIcon, KeyboardIcon, MinusSignIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { IconButton } from '../../components/ui/IconButton'
import { useTrafficLights } from '../../components/TopBar'
import { exportFramePng } from '../framePicture'
import { EditorStage } from './EditorStage'
import { ShortcutSheet, useEditorKeys } from './editorKeys'
import { Inspector } from './Inspector'
import { LayerTree, NameField } from './LayerTree'
import { Toolbar } from './Toolbar'
import { SAVE_LABEL, type EditorSession } from './useEditorSession'

/** The stage of one session, as the panel and the full screen editor both draw it. */
export function SessionStage({ session }: { session: EditorSession }) {
  const s = session
  return (
    <EditorStage
      present={s.present}
      preview={s.preview}
      background={s.background}
      others={s.others}
      frameSelected={s.frameSelected}
      onSelectFrame={s.selectFrame}
      onPlaceFrame={s.placeFrame}
      onSelectMany={s.selectIn}
      onAddFrame={s.addFrame}
      selection={s.selection}
      hovered={s.hovered}
      hand={s.hand}
      draw={s.hand || s.tool === 'select' || s.tool === 'hand' ? null : s.tool}
      onDraw={s.drawLayer}
      camera={s.camera}
      onCamera={s.setCamera}
      onSelect={s.selectLayer}
      onHover={s.setHovered}
      onPreview={s.setPreview}
      onCommit={s.apply}
      onMetrics={s.setMeasured}
      measureIds={s.targets}
      editingText={s.editingText}
      onEditText={s.setEditingText}
      onTextDone={s.textDone}
      fitRequest={s.fit}
      viewport={s.viewport}
      measurer={s.measurer}
      placer={s.placer}
      inert={s.inert}
    />
  )
}

/** Says when the design changed under the session or a save failed, with the way to load the newest. */
export function StaleNotice({ session, onReload }: { session: EditorSession; onReload: () => void }) {
  if (!session.stale && session.saveState.state !== 'failed') return null
  return (
    <div role="alert" className="absolute top-3 left-1/2 z-[1] flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-raised py-1.5 pr-1.5 pl-3 text-label shadow-popover">
      <span className="min-w-0 truncate text-muted">{session.saveState.state === 'failed' && session.saveState.reason !== undefined ? session.saveState.reason : 'This design changed since you opened it.'}</span>
      <button type="button" onClick={onReload} className="h-7 shrink-0 cursor-pointer rounded-button border-0 bg-control px-2.5 text-label text-text hover:bg-menu-selected">
        Load latest
      </button>
    </div>
  )
}

/**
 * The design's name in a header; a click turns it into a field where the name is typed, kept
 * on Enter or on leaving the field and let go with Escape. Without `onRename` it is plain text.
 */
export function DesignTitle({ title, onRename }: { title: string; onRename: ((title: string) => void) | undefined }) {
  const [editing, setEditing] = useState(false)
  if (onRename === undefined) return <span className="min-w-0 truncate text-label font-medium text-text">{title}</span>
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label={`Rename ${title}`}
        className="h-7 min-w-0 cursor-text truncate rounded-md border-0 bg-transparent px-1.5 text-left text-label font-medium text-text [font:inherit] hover:bg-icon-fill"
      >
        {title}
      </button>
    )
  }
  return (
    <NameField
      initial={title}
      label="Design name"
      maxLength={CANVAS_NAME_CHARS}
      onDone={(name) => {
        setEditing(false)
        const trimmed = name?.trim() ?? ''
        if (trimmed !== '' && trimmed !== title) onRename(trimmed)
      }}
      className="h-7 w-56 min-w-0 rounded-md px-1.5 font-medium"
    />
  )
}

/**
 * A design open large over the chat: the design's frames with their layers left, every
 * frame on one canvas in the middle with the drawing bar at its foot, the selection's
 * properties right. It draws a session the panel may also draw, so closing it
 * (Escape with nothing selected, or the button at the start of its header) goes back to
 * wherever it was opened from with every edit kept.
 */
export function CanvasEditor({ session, closeLabel, onClose, onReload }: {
  session: EditorSession
  /** What the close button says: back to the panel, or closing the editor. */
  closeLabel: string
  onClose: () => void
  onReload: () => void
}) {
  const s = session
  const root = useRef<HTMLDivElement>(null)
  useEditorKeys(s, root, { modal: true, onEscapeEmpty: onClose })

  // Keys reach the editor from the start, and focus goes back where it was on close.
  // The workspace under the editor takes no focus, so Tab stays inside it.
  useEffect(() => {
    const before = document.activeElement
    const app = document.getElementById('root')
    const wasInert = app?.inert ?? false
    if (app) app.inert = true
    root.current?.focus()
    return () => {
      if (app) app.inert = wasInert
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])

  // The traffic lights' corner stays free, except in native full screen where they hide.
  const inset = useTrafficLights()
  const back = closeLabel.startsWith('Back')

  return createPortal(
    <div
      ref={root}
      tabIndex={-1}
      data-canvas-editor=""
      role="dialog"
      aria-modal="true"
      aria-label={`Edit ${s.title}`}
      className="fixed inset-0 z-20 grid grid-rows-[38px_minmax(0,1fr)] bg-bg text-text outline-none"
    >
      <header
        className="drag-region flex min-w-0 items-center gap-2 border-b border-line pr-2"
        style={{ paddingLeft: inset ? 'calc(84px / var(--desktop-zoom, 1))' : 8 }}
      >
        {back ? <IconButton icon={ArrowLeft01Icon} label={closeLabel} onClick={onClose} /> : null}
        <DesignTitle title={s.title} onRename={s.onRename} />
        <span className={`shrink-0 text-meta ${s.saveState.state === 'failed' ? 'text-danger' : 'text-dim'}`} aria-live="polite">{SAVE_LABEL[s.saveState.state]}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton icon={MinusSignIcon} label="Zoom out (⌘−)" onClick={() => s.zoomBy(1 / 1.25)} />
          <button
            type="button"
            onClick={s.zoomTo100}
            className="h-8 w-12 cursor-pointer rounded-button border-0 bg-transparent text-label text-muted tabular-nums hover:bg-icon-fill hover:text-text"
            aria-label="Zoom to 100% (⇧0)"
          >
            {Math.round(s.camera.zoom * 100)}%
          </button>
          <IconButton icon={PlusSignIcon} label="Zoom in (⌘=)" onClick={() => s.zoomBy(1.25)} />
          <IconButton icon={FitToScreenIcon} label="Zoom to fit (⇧1)" onClick={() => s.requestFit('all')} />
          <span className="mx-1 h-4 w-px bg-line" />
          <IconButton icon={KeyboardIcon} label="Keyboard shortcuts (?)" selected={s.showShortcuts} onClick={() => s.setShowShortcuts((open) => !open)} />
          {back ? null : (
            <>
              <span className="mx-1 h-4 w-px bg-line" />
              <IconButton icon={Cancel01Icon} label={`${closeLabel} (Esc)`} onClick={onClose} />
            </>
          )}
        </div>
      </header>
      <div className="grid min-h-0 grid-cols-[240px_minmax(0,1fr)_272px]">
        <aside className="flex min-h-0 flex-col border-r border-line bg-surface" aria-label="Layers">
          <LayerTree
            frames={s.design.frames}
            activeId={s.present.id}
            selection={s.selection}
            frameSelected={s.frameSelected}
            hovered={s.hovered}
            onSelect={s.selectIn}
            onSelectFrame={s.selectFrame}
            onHover={s.setHovered}
            onRenameFrame={s.renameFrame}
            onRenameLayer={s.renameLayer}
            onToggle={s.toggleLayers}
            onDrop={s.dropLayers}
          />
        </aside>
        <div className="relative grid min-h-0 min-w-0">
          <SessionStage session={s} />
          <Toolbar
            tool={s.hand ? 'hand' : s.tool}
            onTool={s.setTool}
            onUndo={s.undo}
            onRedo={s.redo}
            canUndo={s.canUndo}
            canRedo={s.canRedo}
            layoutId="canvas-editor-tool"
          />
          <StaleNotice session={s} onReload={onReload} />
          <ShortcutSheet open={s.showShortcuts} onClose={() => s.setShowShortcuts(false)} />
        </div>
        <aside className="min-h-0 overflow-y-auto border-l border-line bg-surface" aria-label="Properties">
          <Inspector
            tree={s.tree}
            targets={s.targets}
            text={s.selection.length === 1 && s.primaryLayer?.kind === 'text' ? s.primary : null}
            metrics={s.targetMetrics}
            frame={{ title: s.present.title, width: s.present.width, height: s.present.height }}
            frameSelected={s.frameSelected}
            onStyle={s.styleSelected}
            onFrameStyle={s.styleFrame}
            onPreviewStyle={s.previewSelected}
            onPreviewFrameStyle={s.previewFrame}
            onFrame={s.setFrame}
            onText={s.setText}
            onAutoLayout={s.autoLayout}
            onRemoveAutoLayout={s.removeAutoLayout}
            onAlign={s.align}
            onDistribute={s.distribute}
            onIgnoreAutoLayout={s.ignoreAutoLayout}
            onExport={(scale) => exportFramePng(s.present, scale)}
            nothingSelected={s.selection.length === 0 && !s.frameSelected}
            background={s.background}
            onBackground={s.setBackground}
            onPreviewBackground={s.previewBackground}
            onExportAll={async (scale) => {
              for (const frame of s.design.frames) await exportFramePng(frame, scale)
            }}
          />
        </aside>
      </div>
    </div>,
    document.body,
  )
}

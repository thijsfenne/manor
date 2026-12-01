import { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft01Icon, Cancel01Icon, FitToScreenIcon, KeyboardIcon, MinusSignIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { IconButton } from '../../components/ui/IconButton'
import { desktopTitleBarIsInset } from '../../desktopBrowser'
import { exportFramePng } from '../framePicture'
import { EditorStage } from './EditorStage'
import { ShortcutSheet, useEditorKeys } from './editorKeys'
import { Inspector } from './Inspector'
import { LayerTree } from './LayerTree'
import { Toolbar } from './Toolbar'
import { SAVE_LABEL, type EditorSession } from './useEditorSession'

/** The stage of one session, as the panel and the full screen editor both draw it. */
export function SessionStage({ session }: { session: EditorSession }) {
  const s = session
  return (
    <EditorStage
      present={s.present}
      preview={s.preview}
      others={s.others}
      onActivate={s.activate}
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

/** The frames of the design, the active one marked; a press makes another one active. */
function FrameList({ session }: { session: EditorSession }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-px p-0 px-1.5 pb-2">
      {session.design.frames.map((frame) => {
        const active = frame.id === session.present.id
        return (
          <li key={frame.id}>
            <button
              type="button"
              aria-current={active ? 'true' : undefined}
              onClick={() => session.activate(frame.id)}
              className={`flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 px-2 text-left text-label [font:inherit] ${active ? 'bg-user-bg text-text' : 'bg-transparent text-muted hover:bg-surface-2 hover:text-text'}`}
            >
              <span className="min-w-0 flex-1 truncate">{frame.title}</span>
              <span className="shrink-0 text-meta text-dim tabular-nums">{frame.width} × {frame.height}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * A design open large over the chat: the design's frames and the active frame's layers
 * left, every frame on one canvas in the middle with the drawing bar at its foot, the
 * selection's properties right. It draws a session the panel may also draw, so closing it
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

  const inset = useMemo(() => desktopTitleBarIsInset(), [])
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
        <span className="min-w-0 truncate text-label font-medium">{s.title}</span>
        <span className="min-w-0 truncate text-meta text-dim tabular-nums">{s.present.title} · {s.present.width} × {s.present.height}</span>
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
        <aside className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] border-r border-line bg-surface" aria-label="Frames and layers">
          <div className="flex max-h-[40vh] min-h-0 flex-col border-b border-line">
            <h2 className="m-0 flex h-9 shrink-0 items-center px-3 text-label font-medium text-muted">Frames</h2>
            <div className="min-h-0 overflow-y-auto"><FrameList session={s} /></div>
          </div>
          <div className="flex min-h-0 flex-col">
            <h2 className="m-0 flex h-9 shrink-0 items-center px-3 text-label font-medium text-muted">Layers</h2>
            <LayerTree tree={s.tree} selection={s.selection} hovered={s.hovered} onSelect={s.setSelection} onHover={s.setHovered} />
          </div>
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
            onStyle={s.styleSelected}
            onFrameStyle={s.styleFrame}
            onPreviewStyle={s.previewSelected}
            onPreviewFrameStyle={s.previewFrame}
            onFrame={s.setFrame}
            onText={s.setText}
            onAutoLayout={s.autoLayout}
            onRemoveAutoLayout={s.removeAutoLayout}
            onExport={(scale) => exportFramePng(s.present, scale)}
          />
        </aside>
      </div>
    </div>,
    document.body,
  )
}

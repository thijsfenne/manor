import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Cancel01Icon, FitToScreenIcon, Hold04Icon, MinusSignIcon, PlusSignIcon, RedoIcon, UndoIcon } from '@hugeicons/core-free-icons'
import { duplicateLayer, insertLayer, parentOf, patchStyle, readStyle, removeLayer, setLayerStyle, setLayerText, type CanvasLayerTree } from '@manor/canvas'
import { IconButton } from '../../components/ui/IconButton'
import { desktopTitleBarIsInset } from '../../desktopBrowser'
import { toast } from '../../notices'
import { EditorStage, clampZoom, zoomAt, type Camera, type DrawRequest, type Measured } from './EditorStage'
import { CANVAS_DESIGN_LIMITS } from '@manor/canvas'
import { commit, drawnLayer, newFrame, outermost, pinnedSize, redo, startHistory, undo, toggleSelection, withFrame, type DesignDraft, type Draft, type History, type Tool } from './editorModel'
import { Inspector, type StylePatch } from './Inspector'
import { LayerTree } from './LayerTree'
import { createSaveQueue, type SaveState } from './saveQueue'
import { BAR_TOOLS, Toolbar } from './Toolbar'

const SAVE_LABEL: Record<SaveState, string> = { saved: 'Saved', saving: 'Saving…', unsaved: 'Edited', failed: 'Not saved' }

interface CanvasEditorProps {
  /** The design's name, which the editor does not change. */
  title: string
  /** The revision the list names for this design now; another one than the editor knows means it changed underneath. */
  revision: number
  /** The revision the editor opened on, with every frame checked. */
  opened: { revision: number } & DesignDraft
  /** Stores a draft over `baseRevision` as part of one editor opening; resolves with the stored revision. */
  save: (draft: DesignDraft, baseRevision: number, editId: string) => Promise<number>
  onClose: () => void
  /** Opens the editor again on the design's newest revision. */
  onReload: () => void
}

/**
 * A design opened large over the chat for editing by hand: the active frame's layers left,
 * every frame of the design on one canvas in the middle, the selected layer's properties
 * right. A press on another frame makes it the active one; the Frame tool pressed beside
 * the frames draws a new one. Every change is a step of the editor's own Undo; the stored
 * design catches up after a pause and on close, as one revision per opening, so the panel's
 * Undo and the agent's history stay a step per editing stretch.
 */
export function CanvasEditor({ title, revision, opened, save, onClose, onReload }: CanvasEditorProps) {
  const [history, setHistory] = useState<History>(() => startHistory({ frames: opened.frames }))
  const [activeId, setActiveId] = useState(() => opened.frames[0]?.id ?? '')
  /** What a drag, a draw or a colour picker shows before it is let go, for the frame it was made on. */
  const [previewOf, setPreviewOf] = useState<{ base: Draft; draft: Draft } | null>(null)
  const [picked, setSelection] = useState<readonly string[]>([])
  const [hovered, setHovered] = useState<string | null>(null)
  const [editingText, setEditingText] = useState<string | null>(null)
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [fitRequest, setFitRequest] = useState(0)
  const [tool, setTool] = useState<Tool>('select')
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [measured, setMeasured] = useState<Measured>({ frame: null, layers: new Map() })
  const [saveState, setSaveState] = useState<{ state: SaveState; reason?: string }>({ state: 'saved' })
  const [stale, setStale] = useState(false)

  const design = history.present
  // An Undo can take away the frame drawn last; the first one stands in for it. A design always holds one.
  const present = design.frames.find((frame) => frame.id === activeId) ?? design.frames[0]!
  const others = useMemo(() => design.frames.filter((frame) => frame !== present), [design, present])
  const tree = present.tree
  // A preview stands only on the frame it was made from, so any change under it drops it for
  // good: an Undo back to that frame must not bring a picked colour back.
  if (previewOf !== null && previewOf.base !== present) setPreviewOf(null)
  const preview = previewOf?.base === present ? previewOf.draft : null
  const setPreview = useCallback((draft: Draft | null) => setPreviewOf(draft === null ? null : { base: present, draft }), [present])
  // Undo can take away a layer that is selected; what is gone is no longer selected.
  const selection = useMemo(() => picked.filter((id) => Object.hasOwn(tree.layers, id)), [picked, tree])
  const primary = selection.at(-1) ?? null
  const primaryLayer = primary === null ? undefined : tree.layers[primary]
  /**
   * The elements the inspector styles: the selected ones. A selected text is styled through
   * the element that holds it, but only when no element is selected beside it.
   */
  const targets = useMemo(() => {
    const elements = selection.filter((id) => tree.layers[id]?.kind === 'element')
    if (elements.length > 0) return elements
    return [...new Set(selection.flatMap((id) => parentOf(tree, id) ?? []))]
  }, [selection, tree])
  const targetMetrics = useMemo(() => {
    if (targets.length === 0) return measured.frame === null ? null : [measured.frame]
    const list = targets.flatMap((id) => measured.layers.get(id) ?? [])
    return list.length === targets.length ? list : null
  }, [targets, measured])

  /**
   * The revision this editor stands on. The answer to a save comes before the list that
   * carries it, so the list catching up is never taken for a change made elsewhere.
   */
  const mine = useRef<ReadonlySet<number>>(new Set([opened.revision]))
  useEffect(() => {
    if (!mine.current.has(revision)) setStale(true)
  }, [revision])


  const mounted = useRef(true)
  const queue = useRef<ReturnType<typeof createSaveQueue> | null>(null)
  if (queue.current === null) {
    const editId = crypto.randomUUID()
    queue.current = createSaveQueue({
      baseRevision: opened.revision,
      send: async (draft, base) => {
        const revision = await save(draft, base, editId)
        // Every save replaces the one before on the server, so a list may still be catching up to any of them.
        // The opened revision is no longer ours once replaced: a list back on it is the panel's Undo.
        mine.current = new Set([...mine.current, revision].filter((held) => held !== opened.revision))
        return revision
      },
      onState: (state, reason) => {
        // A save that fails after the editor closed has nowhere else to say so.
        if (!mounted.current && state === 'failed') toast.error(`${title}: ${reason ?? 'The edited design was not saved.'}`)
        setSaveState(reason === undefined ? { state } : { state, reason })
      },
    })
  }
  const saves = queue.current

  // Every step is stored, an Undo back to the opened design too.
  const stored = useRef(design)
  useEffect(() => {
    if (design === stored.current) return
    stored.current = design
    saves.change(design)
  }, [design, saves])
  // Whatever waits is stored when the editor goes, by close or by the chat changing under it.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      void saves.flush()
    }
  }, [saves])

  /** One step of the editor's history: the active frame, worked out from the frame as it is drawn now. */
  const activeFrame = present.id
  const apply = useCallback((next: Draft) => setHistory((current) => commit(current, withFrame(current.present, activeFrame, next))), [activeFrame])

  /** The patched tree of every target, and what the allowlists left out. */
  const styledTree = useCallback((patch: StylePatch) => {
    const dropped = new Set<string>()
    const next = targets.reduce((held, id, index) => {
      const result = setLayerStyle(held, id, typeof patch === 'function' ? patch(index) : patch)
      for (const reason of result.dropped) dropped.add(reason)
      return result.tree
    }, present.tree)
    return { tree: next, dropped }
  }, [targets, present])

  /** Style changes for every target, one patch for all or one worked out per target. */
  const styleSelected = useCallback((patch: StylePatch) => {
    if (targets.length === 0) return
    const { tree: next, dropped } = styledTree(patch)
    apply({ ...present, tree: next })
    for (const reason of dropped) toast.error(`Not available in a frame: ${reason}`)
  }, [targets, present, apply, styledTree])

  const styleFrame = useCallback((patch: Record<string, string | null>) => {
    const result = patchStyle(present.style, patch)
    apply({ ...present, style: result.style })
    for (const reason of result.dropped) toast.error(`Not available in a frame: ${reason}`)
  }, [present, apply])

  // A picker drag shows on the canvas at every step; what the allowlists leave out is said once, on the store.
  const previewSelected = useCallback((patch: StylePatch) => {
    if (targets.length > 0) setPreview({ ...present, tree: styledTree(patch).tree })
  }, [targets, present, styledTree, setPreview])
  const previewFrame = useCallback((patch: Record<string, string | null>) => {
    setPreview({ ...present, style: patchStyle(present.style, patch).style })
  }, [present, setPreview])

  /** Makes another frame the active one; the selection belonged to the frame before. */
  const activate = useCallback((id: string) => {
    setActiveId(id)
    setSelection([])
    setHovered(null)
  }, [])

  /** A new frame drawn beside the others, as one step, made the active one. */
  const addFrame = useCallback((box: { x: number; y: number; width: number; height: number }) => {
    if (design.frames.length >= CANVAS_DESIGN_LIMITS.frames) {
      toast.error(`A design holds at most ${CANVAS_DESIGN_LIMITS.frames} frames.`)
      return
    }
    const frame = newFrame(design, box)
    setHistory((current) => commit(current, { frames: [...current.present.frames, frame] }))
    activate(frame.id)
    setTool('select')
  }, [design, activate])

  /** Draws one layer as one step; the new layer is selected and the tool goes back to Select. Text is typed into at once. */
  const drawLayer = useCallback(({ tool: drawn, parent, box, relative }: DrawRequest) => {
    let result: ReturnType<typeof insertLayer>
    try {
      const holder = parent !== null && relative ? setLayerStyle(present.tree, parent, { position: 'relative' }).tree : present.tree
      result = insertLayer(holder, parent, drawnLayer(drawn, box))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The layer could not be drawn.')
      return
    }
    apply({ ...present, tree: result.tree })
    for (const reason of result.dropped) toast.error(`Not available in a frame: ${reason}`)
    setSelection([result.id])
    setTool('select')
    if (result.text !== null) setEditingText(result.id)
  }, [present, apply])

  const selectLayer = useCallback((id: string | null, additive: boolean) => {
    setSelection((current) => {
      if (id === null) return additive ? current : []
      if (!additive) return current.length === 1 && current[0] === id ? current : [id]
      return toggleSelection(current, id)
    })
  }, [])

  const close = useCallback(() => {
    void saves.flush()
    onClose()
  }, [saves, onClose])

  const removeSelected = useCallback(() => {
    if (selection.length === 0) return
    apply({ ...present, tree: selection.reduce<CanvasLayerTree>((next, id) => (Object.hasOwn(next.layers, id) ? removeLayer(next, id) : next), present.tree) })
    setSelection([])
    setHovered(null)
  }, [selection, present, apply])

  const duplicateSelected = useCallback(() => {
    if (selection.length === 0) return
    const copies: string[] = []
    let copied = present.tree
    try {
      for (const id of selection) {
        if (!Object.hasOwn(copied.layers, id)) continue
        const result = duplicateLayer(copied, id)
        copies.push(result.copy)
        copied = result.tree
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The layer could not be copied.')
      return
    }
    apply({ ...present, tree: copied })
    setSelection(copies)
  }, [selection, present, apply])

  const nudge = useCallback((dx: number, dy: number) => {
    // Of the layers that are placed freely, one inside another that moves rides along, so it is not moved a second time.
    const moved = outermost(selection.filter((id) => {
      const layer = tree.layers[id]
      const position = layer?.kind === 'element' ? readStyle(layer.attrs.style ?? '').get('position') : undefined
      return position === 'absolute' || position === 'fixed'
    }), (id) => parentOf(tree, id))
    if (moved.length === 0) return
    apply({
      ...present,
      tree: moved.reduce((next, id) => {
        const layer = next.layers[id]
        const declared = readStyle(layer?.kind === 'element' ? layer.attrs.style ?? '' : '')
        const metrics = measured.layers.get(id) ?? null
        const from = (side: 'left' | 'top') => (metrics !== null ? metrics[side] : Number.parseFloat(declared.get(side) ?? '') || 0)
        return setLayerStyle(next, id, { left: `${Math.round(from('left') + dx)}px`, top: `${Math.round(from('top') + dy)}px`, ...pinnedSize(declared, metrics) }).tree
      }, present.tree),
    })
  }, [selection, tree, measured, present, apply])

  const zoomBy = (factor: number) => {
    const stage = document.querySelector('[data-canvas-editor-stage]')?.getBoundingClientRect()
    setCamera((current) => zoomAt(current, factor, { x: (stage?.width ?? 0) / 2, y: (stage?.height ?? 0) / 2 }))
  }

  // Keys while the editor is open. A field or the words being typed keep their own keys.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (editingText !== null) return
      const target = event.target
      if (target instanceof HTMLElement) {
        // A field, a Select and its list, or a popup above the editor keep their own keys.
        if (target.isContentEditable || target.closest('input, textarea, [role="listbox"], [role="option"]') !== null) return
        // A closed Select lets Escape through to the editor; every other key opens or moves it.
        const select = target.closest('[role="combobox"]')
        if (select !== null && (event.key !== 'Escape' || select.getAttribute('aria-expanded') === 'true')) return
        if (target.closest('[data-canvas-editor]') === null && target !== document.body) return
        // Space presses a focused button rather than lending the hand.
        if (event.key === ' ' && target.closest('button') !== null) return
      }
      const command = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      let handled = true
      const barTool = BAR_TOOLS.find((item) => item.key.toLowerCase() === key)
      if (event.key === 'Escape' && tool !== 'select') setTool('select')
      else if (event.key === 'Escape') {
        if (selection.length === 0) close()
        else setSelection(primary === null ? [] : (() => {
          const parent = parentOf(tree, primary)
          return parent === null ? [] : [parent]
        })())
      } else if (command && key === 'z') setHistory(event.shiftKey ? redo : undo)
      else if (command && key === 'y') setHistory(redo)
      else if (command && key === 'd') duplicateSelected()
      else if (!command && (event.key === 'Backspace' || event.key === 'Delete')) removeSelected()
      else if (!command && event.key.startsWith('Arrow')) {
        const step = event.shiftKey ? 10 : 1
        nudge(event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)
      } else if (event.key === ' ') setSpaceHeld(true)
      else if (!command && !event.altKey && barTool !== undefined) setTool(barTool.tool)
      else if (!command && key === 'h') setTool('hand')
      else if (event.shiftKey && event.code === 'Digit1') setFitRequest((count) => count + 1)
      else if (event.shiftKey && event.code === 'Digit0') setCamera((current) => zoomAt(current, 1 / current.zoom, { x: 0, y: 0 }))
      else handled = false
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const up = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpaceHeld(false)
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [editingText, tool, selection, primary, tree, close, duplicateSelected, removeSelected, nudge])

  const textDone = useCallback((id: string, text: string | null) => {
    setEditingText(null)
    const layer = present.tree.layers[id]
    if (text === null || layer?.kind !== 'element') return
    const [first, ...rest] = layer.children
    const words = layer.children.map((child) => {
      const held = present.tree.layers[child]
      return held?.kind === 'text' ? held.text : ''
    }).join('')
    if (first === undefined || text === words) return
    // The words go into the first text; any others it held are folded into it.
    const typed = setLayerText(present.tree, first, text)
    apply({ ...present, tree: rest.reduce((next, child) => removeLayer(next, child), typed) })
  }, [present, apply])

  // Keys reach the editor from the start, and focus goes back where it was on close.
  // The workspace under the editor takes no focus, so Tab stays inside it.
  const root = useRef<HTMLDivElement>(null)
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
  const hand = tool === 'hand' || spaceHeld

  return createPortal(
    <div
      ref={root}
      tabIndex={-1}
      data-canvas-editor=""
      role="dialog"
      aria-modal="true"
      aria-label={`Edit ${title}`}
      className="fixed inset-0 z-20 grid grid-rows-[38px_minmax(0,1fr)] bg-bg text-text outline-none"
    >
      <header
        className="drag-region flex min-w-0 items-center gap-2 border-b border-line pr-2"
        style={{ paddingLeft: inset ? 'calc(84px / var(--desktop-zoom, 1))' : 12 }}
      >
        <span className="min-w-0 truncate text-label font-medium">{title}</span>
        <span className="min-w-0 truncate text-meta text-dim tabular-nums">{present.title} · {present.width} × {present.height}</span>
        <span className={`shrink-0 text-meta ${saveState.state === 'failed' ? 'text-danger' : 'text-dim'}`} aria-live="polite">{SAVE_LABEL[saveState.state]}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton icon={Hold04Icon} label="Hand (H, or hold Space)" selected={hand} onClick={() => setTool('hand')} />
          <span className="mx-1 h-4 w-px bg-line" />
          <IconButton icon={UndoIcon} label="Undo (⌘Z)" disabled={history.past.length === 0} onClick={() => setHistory(undo)} />
          <IconButton icon={RedoIcon} label="Redo (⇧⌘Z)" disabled={history.future.length === 0} onClick={() => setHistory(redo)} />
          <span className="mx-1 h-4 w-px bg-line" />
          <IconButton icon={MinusSignIcon} label="Zoom out" onClick={() => zoomBy(1 / 1.25)} />
          <button
            type="button"
            onClick={() => setCamera((current) => ({ ...current, zoom: clampZoom(1) }))}
            className="h-8 w-12 cursor-pointer rounded-button border-0 bg-transparent text-label text-muted tabular-nums hover:bg-icon-fill hover:text-text"
            aria-label="Zoom to 100%"
          >
            {Math.round(camera.zoom * 100)}%
          </button>
          <IconButton icon={PlusSignIcon} label="Zoom in" onClick={() => zoomBy(1.25)} />
          <IconButton icon={FitToScreenIcon} label="Zoom to fit (⇧1)" onClick={() => setFitRequest((count) => count + 1)} />
          <span className="mx-1 h-4 w-px bg-line" />
          <IconButton icon={Cancel01Icon} label="Close editor (Esc)" onClick={close} />
        </div>
      </header>
      <div className="grid min-h-0 grid-cols-[240px_minmax(0,1fr)_272px]">
        <aside className="flex min-h-0 flex-col border-r border-line bg-surface" aria-label="Layers">
          <h2 className="m-0 flex h-9 shrink-0 items-center px-3 text-label font-medium text-muted">Layers</h2>
          <LayerTree tree={tree} selection={selection} hovered={hovered} onSelect={setSelection} onHover={setHovered} />
        </aside>
        <div className="relative grid min-h-0 min-w-0">
          <EditorStage
            present={present}
            preview={preview}
            others={others}
            onActivate={activate}
            onAddFrame={addFrame}
            selection={selection}
            hovered={hovered}
            hand={hand}
            draw={hand || tool === 'select' ? null : tool}
            onDraw={drawLayer}
            camera={camera}
            onCamera={setCamera}
            onSelect={selectLayer}
            onHover={setHovered}
            onPreview={setPreview}
            onCommit={apply}
            onMetrics={setMeasured}
            measureIds={targets}
            editingText={editingText}
            onEditText={setEditingText}
            onTextDone={textDone}
            fitRequest={fitRequest}
          />
          <Toolbar tool={hand ? null : tool} onTool={setTool} />
          {stale || saveState.state === 'failed' ? (
            <div role="alert" className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-raised py-1.5 pr-1.5 pl-3 text-label shadow-popover">
              <span className="text-muted">{saveState.state === 'failed' && saveState.reason !== undefined ? saveState.reason : 'This design changed since you opened it.'}</span>
              <button type="button" onClick={onReload} className="h-7 cursor-pointer rounded-button border-0 bg-control px-2.5 text-label text-text hover:bg-menu-selected">
                Load latest
              </button>
            </div>
          ) : null}
        </div>
        <aside className="min-h-0 overflow-y-auto border-l border-line bg-surface" aria-label="Properties">
          <Inspector
            tree={tree}
            targets={targets}
            text={selection.length === 1 && primaryLayer?.kind === 'text' ? primary : null}
            metrics={targetMetrics}
            frame={{ title: present.title, width: present.width, height: present.height }}
            onStyle={styleSelected}
            onFrameStyle={styleFrame}
            onPreviewStyle={previewSelected}
            onPreviewFrameStyle={previewFrame}
            onFrame={(change) => apply({ ...present, ...change })}
            onText={(id, text) => apply({ ...present, tree: setLayerText(present.tree, id, text) })}
          />
        </aside>
      </div>
    </div>,
    document.body,
  )
}


import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CANVAS_DESIGN_LIMITS, duplicateLayer, groupLayers, insertLayer, moveLayers, parentOf, patchStyle, readStyle, removeLayer, renameLayer, setLayerStyle, setLayerText,
  siblingsOf, ungroupLayer, type CanvasLayerTree,
} from '@manor/canvas'
import { toast } from '../../notices'
import { zoomAt, type Camera, type DrawRequest, type Measured, type Measurer } from './EditorStage'
import {
  arrangement, commit, drawnLayer, frameTitle, newFrame, outermost, pinnedSize, redo as redoStep, startHistory, toggleSelection, undo as undoStep, withFrame,
  type DesignDraft, type Draft, type EditorFrame, type History, type Tool,
} from './editorModel'
import type { StylePatch } from './Inspector'
import { createSaveQueue, type SaveState } from './saveQueue'
import type { EditorCommand } from './shortcuts'

export const SAVE_LABEL: Record<SaveState, string> = { saved: 'Saved', saving: 'Saving…', unsaved: 'Edited', failed: 'Not saved' }

/** What zoom to fit shows: every frame, or the selected layers. */
export type FitRequest = { id: number; to: 'all' | 'selection' }

/** Declarations that place a layer freely; auto layout takes them away from the layers it arranges. */
const FREE_PLACE = { position: null, left: null, top: null, right: null, bottom: null, inset: null } as const

interface SessionOptions {
  /** The design's name as its list names it; a rename goes through `onRename` and comes back here. */
  title: string
  /** Renames the design; absent where the editor offers no rename. */
  onRename?: (title: string) => void
  /** The revision the list names for this design now; another one than the session knows means it changed underneath. */
  revision: number
  /** The revision the session opened on, with every frame checked. */
  opened: { revision: number } & DesignDraft
  /** Stores a draft over `baseRevision` as part of one editor opening; resolves with the stored revision. */
  save: (draft: DesignDraft, baseRevision: number, editId: string) => Promise<number>
  /**
   * Steps the stored design back or forward, for an Undo or Redo before the user changed
   * anything in this opening, so an agent's last write can still be taken back here.
   * Absent where no stored step is offered.
   */
  stepRevision?: { undo: boolean; redo: boolean; step: (direction: 'undo' | 'redo') => void }
}

/**
 * One opening of a design for editing by hand: its history, selection, camera, tool and
 * save queue, and every command the views and the keys run. The panel beside the chat
 * and the full screen editor draw the same session, so going between them keeps the edits,
 * the Undo steps and the one revision this opening stores.
 */
export function useEditorSession({ title, onRename, revision, opened, save, stepRevision }: SessionOptions) {
  const [history, setHistory] = useState<History>(() => startHistory({ frames: opened.frames }))
  const [activeId, setActiveId] = useState(() => opened.frames[0]?.id ?? '')
  /** What a drag, a draw or a colour picker shows before it is let go, for the frame it was made on. */
  const [previewOf, setPreviewOf] = useState<{ base: Draft; draft: Draft } | null>(null)
  const [picked, setSelection] = useState<readonly string[]>([])
  /** The active frame itself is selected; it shows only while no layer is. */
  const [framePicked, setFramePicked] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const [editingText, setEditingText] = useState<string | null>(null)
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [fit, setFit] = useState<FitRequest>({ id: 0, to: 'all' })
  const [tool, setTool] = useState<Tool>('select')
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [measured, setMeasured] = useState<Measured>({ frame: null, layers: new Map() })
  const [saveState, setSaveState] = useState<{ state: SaveState; reason?: string }>({ state: 'saved' })
  const [stale, setStale] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  /** Set by the stage: reads layers from the page for the commands that need their boxes. */
  const measurer = useRef<Measurer | null>(null)
  /** Set by the stage: the size of the viewport, for zooming around its middle. */
  const viewport = useRef({ width: 0, height: 0 })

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
  const frameSelected = framePicked && selection.length === 0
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
  const touched = history.past.length > 0 || history.future.length > 0

  /**
   * The revisions this session stands on. The answer to a save comes before the list that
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
        const stored = await save(draft, base, editId)
        // Every save replaces the one before on the server, so a list may still be catching up to any of them.
        // The opened revision is no longer ours once replaced: a list back on it is the panel's Undo.
        mine.current = new Set([...mine.current, stored].filter((held) => held !== opened.revision))
        return stored
      },
      onState: (state, reason) => {
        // A save that fails after the session closed has nowhere else to say so.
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
  // Whatever waits is stored when the session goes, by close or by the chat changing under it.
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
  const applyTree = useCallback((next: CanvasLayerTree) => {
    if (next !== present.tree) apply({ ...present, tree: next })
  }, [present, apply])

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

  const setFrame = useCallback((change: { title: string } | { width: number } | { height: number }) => apply({ ...present, ...change }), [present, apply])

  /** One step on any frame of the design, active or not. */
  const changeFrame = useCallback((id: string, change: (frame: EditorFrame) => EditorFrame) => setHistory((current) => {
    const frame = current.present.frames.find((each) => each.id === id)
    if (frame === undefined) return current
    const next = change(frame)
    return next === frame ? current : commit(current, { frames: current.present.frames.map((each) => (each === frame ? next : each)) })
  }), [])
  /** A frame's new name; an empty one keeps the old. */
  const renameFrame = useCallback((id: string, name: string) => {
    changeFrame(id, (frame) => {
      const title = frameTitle(name, frame.title)
      return title === frame.title ? frame : { ...frame, title }
    })
  }, [changeFrame])
  /** A layer's new name in the layers list; an empty one gives it back the name the list makes up. */
  const renameLayerIn = useCallback((frameId: string, id: string, name: string) => {
    changeFrame(frameId, (frame) => {
      const layer = frame.tree.layers[id]
      if (layer?.kind !== 'element' || (layer.attrs['data-name'] ?? '') === name.trim()) return frame
      return { ...frame, tree: renameLayer(frame.tree, id, name) }
    })
  }, [changeFrame])
  /** Where the active frame stands and how large it is, as one step: a frame moved or resized on the canvas. */
  const placeFrame = useCallback((box: { x: number; y: number; width: number; height: number }) => {
    changeFrame(activeFrame, (frame) => (
      frame.x === box.x && frame.y === box.y && frame.width === box.width && frame.height === box.height ? frame : { ...frame, ...box }
    ))
  }, [changeFrame, activeFrame])
  const setText = useCallback((id: string, text: string) => apply({ ...present, tree: setLayerText(present.tree, id, text) }), [present, apply])

  /** Makes another frame the active one; the selection belonged to the frame before. */
  const activate = useCallback((id: string) => {
    setActiveId(id)
    setSelection([])
    setFramePicked(false)
    setHovered(null)
  }, [])
  /** Selects a frame itself, making it the active one. */
  const selectFrame = useCallback((id: string) => {
    setActiveId(id)
    setSelection([])
    setFramePicked(true)
    setHovered(null)
  }, [])
  /** A whole new selection, in the frame `frameId`, which becomes the active one: a press in the layers list. */
  const selectIn = useCallback((frameId: string, ids: readonly string[]) => {
    if (frameId !== activeFrame) setHovered(null)
    setActiveId(frameId)
    setSelection(ids)
    setFramePicked(false)
  }, [activeFrame])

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
    if (id !== null || !additive) setFramePicked(false)
    setSelection((current) => {
      if (id === null) return additive ? current : []
      if (!additive) return current.length === 1 && current[0] === id ? current : [id]
      return toggleSelection(current, id)
    })
  }, [])

  const removeSelected = useCallback(() => {
    if (selection.length === 0) return
    applyTree(selection.reduce<CanvasLayerTree>((next, id) => (Object.hasOwn(next.layers, id) ? removeLayer(next, id) : next), present.tree))
    setSelection([])
    setHovered(null)
  }, [selection, present, applyTree])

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
    applyTree(copied)
    setSelection(copies)
  }, [selection, present, applyTree])

  const nudge = useCallback((dx: number, dy: number) => {
    // Of the layers that are placed freely, one inside another that moves rides along, so it is not moved a second time.
    const moved = outermost(selection.filter((id) => {
      const layer = tree.layers[id]
      const position = layer?.kind === 'element' ? readStyle(layer.attrs.style ?? '').get('position') : undefined
      return position === 'absolute' || position === 'fixed'
    }), (id) => parentOf(tree, id))
    if (moved.length === 0) return
    applyTree(moved.reduce((next, id) => {
      const layer = next.layers[id]
      const declared = readStyle(layer?.kind === 'element' ? layer.attrs.style ?? '' : '')
      const metrics = measured.layers.get(id) ?? null
      const from = (side: 'left' | 'top') => (metrics !== null ? metrics[side] : Number.parseFloat(declared.get(side) ?? '') || 0)
      return setLayerStyle(next, id, { left: `${Math.round(from('left') + dx)}px`, top: `${Math.round(from('top') + dy)}px`, ...pinnedSize(declared, metrics) }).tree
    }, present.tree))
  }, [selection, tree, measured, present, applyTree])

  /** The selected elements, outermost only, with what the page measures of each; null when one cannot be measured. */
  const measureSelected = useCallback(() => {
    const ids = outermost(selection.filter((id) => tree.layers[id]?.kind === 'element'), (id) => parentOf(tree, id))
    const read = measurer.current?.(ids)
    if (read === undefined || ids.some((id) => !read.has(id))) return null
    return { ids, read }
  }, [selection, tree])

  /** The selection's elements when they share one parent, else null after saying why. */
  const siblingsSelected = useCallback(() => {
    const held = measureSelected()
    if (held === null || held.ids.length === 0) return null
    const parent = parentOf(tree, held.ids[0]!)
    if (held.ids.some((id) => parentOf(tree, id) !== parent)) {
      toast.error('Only layers side by side can be grouped.')
      return null
    }
    const placed = held.ids.map((id) => held.read.get(id)!.metrics.absolute)
    if (placed.some((free) => free !== placed[0])) {
      toast.error('Group layers that are all placed freely, or all in their parent’s flow.')
      return null
    }
    return { ...held, free: placed[0] === true }
  }, [measureSelected, tree])

  const boxesOf = (ids: readonly string[], read: ReturnType<Measurer>) =>
    Object.fromEntries(ids.map((id) => {
      const { left, top, width, height } = read.get(id)!.metrics
      return [id, { left, top, width, height }]
    }))

  const group = useCallback(() => {
    const held = siblingsSelected()
    if (held === null) return
    try {
      const result = groupLayers(present.tree, held.ids, held.free ? { boxes: boxesOf(held.ids, held.read) } : {})
      applyTree(result.tree)
      setSelection([result.id])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The layers could not be grouped.')
    }
  }, [siblingsSelected, present, applyTree])

  const ungroup = useCallback(() => {
    const held = measureSelected()
    if (held === null || held.ids.length === 0) return
    try {
      let next = present.tree
      const children: string[] = []
      for (const id of held.ids) {
        const { metrics } = held.read.get(id)!
        const result = ungroupLayer(next, id, metrics.absolute ? { left: metrics.left, top: metrics.top } : undefined)
        next = result.tree
        children.push(...result.children)
      }
      applyTree(next)
      setSelection(children)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The layer could not be ungrouped.')
    }
  }, [measureSelected, present, applyTree])

  /**
   * Auto layout, as flex: a selected frame that holds layers lays them out in a row or a
   * column, in the order and with the gap they show now; several layers side by side, or a
   * lone layer, are wrapped in a new auto layout frame first. A layer placed freely gives up
   * its place to the layout.
   */
  const autoLayout = useCallback(() => {
    const held = measureSelected()
    if (held === null || held.ids.length === 0) return
    const zoom = camera.zoom
    const [only] = held.ids
    const layer = only === undefined ? undefined : tree.layers[only]
    if (held.ids.length === 1 && only !== undefined && layer?.kind === 'element') {
      if (held.read.get(only)!.metrics.flex) return
      const kids = layer.children
      if (kids.length > 0 && kids.every((kid) => tree.layers[kid]?.kind === 'element')) {
        const read = measurer.current?.(kids)
        if (read === undefined || kids.some((kid) => !read.has(kid))) return
        const laid = arrangement(kids.map((kid) => ({ id: kid, box: read.get(kid)!.box })), zoom)
        let next = setLayerStyle(tree, only, { display: 'flex', 'flex-direction': laid.direction, gap: `${laid.gap}px`, 'align-items': 'flex-start' }).tree
        for (const kid of kids) if (read.get(kid)!.metrics.absolute) next = setLayerStyle(next, kid, FREE_PLACE).tree
        laid.order.forEach((kid, index) => {
          next = moveLayers(next, [kid], index)
        })
        applyTree(next)
        return
      }
    }
    const siblings = siblingsSelected()
    if (siblings === null) return
    const laid = arrangement(siblings.ids.map((id) => ({ id, box: siblings.read.get(id)!.box })), zoom)
    try {
      const result = groupLayers(present.tree, siblings.ids, {
        name: 'Frame',
        style: { display: 'flex', 'flex-direction': laid.direction, gap: `${laid.gap}px`, 'align-items': 'flex-start' },
        ...(siblings.free ? { boxes: boxesOf(siblings.ids, siblings.read) } : {}),
      })
      let next = result.tree
      if (siblings.free) {
        // The frame hugs what it lays out, and each layer gives its place to the layout.
        next = setLayerStyle(next, result.id, { width: null, height: null }).tree
        for (const id of siblings.ids) next = setLayerStyle(next, id, FREE_PLACE).tree
      }
      laid.order.forEach((id, index) => {
        next = moveLayers(next, [id], index)
      })
      applyTree(next)
      setSelection([result.id])
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Auto layout could not be added.')
    }
  }, [measureSelected, siblingsSelected, camera.zoom, tree, present, applyTree])

  const removeAutoLayout = useCallback(() => {
    if (targets.length === 0) return
    styleSelected({ display: null, 'flex-direction': null, gap: null, 'justify-content': null, 'align-items': null, 'flex-wrap': null })
  }, [targets, styleSelected])

  const selectAll = useCallback(() => setSelection(primary === null ? tree.roots : siblingsOf(tree, primary)), [primary, tree])
  /** The layer holding the selected one; from a layer at the top, the frame itself. */
  const selectParent = useCallback(() => {
    const parent = primary === null ? null : parentOf(tree, primary)
    setSelection(parent === null ? [] : [parent])
    if (parent === null && primary !== null) setFramePicked(true)
  }, [primary, tree])
  /** The selected layer's own layers; a layer that holds only words is typed into instead. */
  const selectChildren = useCallback(() => {
    if (primary === null || primaryLayer?.kind !== 'element' || primaryLayer.children.length === 0) return
    const kids = primaryLayer.children.filter((kid) => tree.layers[kid]?.kind === 'element')
    if (kids.length > 0) setSelection(kids)
    else setEditingText(primary)
  }, [primary, primaryLayer, tree])

  /** One step up or down the drawing order among siblings, or all the way; later siblings draw on top. */
  const reorder = useCallback((kind: 'forward' | 'backward' | 'front' | 'back') => {
    if (primary === null) return
    const siblings = siblingsOf(tree, primary)
    const moving = new Set(selection.filter((id) => siblings.includes(id)))
    const others = siblings.filter((id) => !moving.has(id))
    const first = siblings.findIndex((id) => moving.has(id))
    const at = siblings.slice(0, first).filter((id) => !moving.has(id)).length
    const index = kind === 'front' ? others.length : kind === 'back' ? 0 : kind === 'forward' ? at + 1 : at - 1
    applyTree(moveLayers(tree, [...moving], index))
  }, [primary, selection, tree, applyTree])

  const zoomBy = useCallback((factor: number) => {
    const { width, height } = viewport.current
    setCamera((current) => zoomAt(current, factor, { x: width / 2, y: height / 2 }))
  }, [])
  const zoomTo100 = useCallback(() => {
    const { width, height } = viewport.current
    setCamera((current) => zoomAt(current, 1 / current.zoom, { x: width / 2, y: height / 2 }))
  }, [])
  const requestFit = useCallback((to: FitRequest['to']) => setFit((current) => ({ id: current.id + 1, to })), [])

  const undo = useCallback(() => {
    if (history.past.length > 0) setHistory(undoStep)
    else if (!touched && stepRevision?.undo === true) stepRevision.step('undo')
  }, [history, touched, stepRevision])
  const redo = useCallback(() => {
    if (history.future.length > 0) setHistory(redoStep)
    else if (!touched && stepRevision?.redo === true) stepRevision.step('redo')
  }, [history, touched, stepRevision])
  const canUndo = history.past.length > 0 || (!touched && stepRevision?.undo === true)
  const canRedo = history.future.length > 0 || (!touched && stepRevision?.redo === true)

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

  /** Runs one command from the keys; `onEscapeEmpty` is what Escape does with nothing left to let go. */
  const run = useCallback((command: EditorCommand, onEscapeEmpty: () => void) => {
    // The sheet covers the stage: nothing changes underneath it.
    if (showShortcuts && command.kind !== 'escape' && command.kind !== 'shortcuts') return
    switch (command.kind) {
      case 'tool': return setTool(command.tool)
      case 'nudge': return nudge(command.dx, command.dy)
      case 'undo': return undo()
      case 'redo': return redo()
      case 'duplicate': return duplicateSelected()
      case 'delete': return removeSelected()
      case 'group': return group()
      case 'ungroup': return ungroup()
      case 'autoLayout': return autoLayout()
      case 'removeAutoLayout': return removeAutoLayout()
      case 'selectAll': return selectAll()
      case 'selectParent': return selectParent()
      case 'selectChildren': return selectChildren()
      case 'escape':
        if (showShortcuts) return setShowShortcuts(false)
        if (tool !== 'select') return setTool('select')
        if (frameSelected) return setFramePicked(false)
        if (selection.length === 0) return onEscapeEmpty()
        return selectParent()
      case 'forward': case 'backward': case 'front': case 'back': return reorder(command.kind)
      case 'zoomIn': return zoomBy(1.25)
      case 'zoomOut': return zoomBy(1 / 1.25)
      case 'zoom100': return zoomTo100()
      case 'zoomFit': return requestFit('all')
      case 'zoomSelection': return requestFit(selection.length > 0 ? 'selection' : 'all')
      case 'shortcuts': return setShowShortcuts((open) => !open)
    }
  }, [nudge, undo, redo, duplicateSelected, removeSelected, group, ungroup, autoLayout, removeAutoLayout, selectAll, selectParent, selectChildren, showShortcuts, tool, selection, frameSelected, reorder, zoomBy, zoomTo100, requestFit])

  return {
    title, onRename, design, present, others, tree, preview, setPreview,
    selection, setSelection, selectLayer, selectIn, frameSelected, selectFrame, primary, primaryLayer, targets, targetMetrics,
    hovered, setHovered, editingText, setEditingText, textDone,
    camera, setCamera, fit, requestFit, zoomBy, zoomTo100, viewport, measurer, measured, setMeasured,
    tool, setTool, spaceHeld, setSpaceHeld, hand: tool === 'hand' || spaceHeld,
    saveState, stale, touched, flush: () => saves.flush(),
    showShortcuts, setShowShortcuts,
    apply, activate, addFrame, drawLayer, styleSelected, styleFrame, previewSelected, previewFrame, setFrame, setText,
    renameFrame, renameLayer: renameLayerIn, placeFrame,
    autoLayout, removeAutoLayout, undo, redo, canUndo, canRedo, run,
  }
}

export type EditorSession = ReturnType<typeof useEditorSession>

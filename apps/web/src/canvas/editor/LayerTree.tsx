import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { CANVAS_NEW_FRAME } from '@manor/contracts'
import {
  ArrowRight01Icon, CircleIcon, CollapseIcon, HashtagIcon, Image01Icon, LayoutTwoColumnIcon, LayoutTwoRowIcon, SquareDashedIcon, SquareIcon, SquareLock02Icon,
  SquareUnlock02Icon, TextIcon, ViewIcon, ViewOffSlashIcon,
} from '@hugeicons/core-free-icons'
import { layerTagKind, layerTitle, outermost, parentOf, readStyle, type CanvasLayer, type CanvasLayerTree } from '@manor/canvas'
import { Icon } from '../../components/Icon'
import { IconButton } from '../../components/ui/IconButton'
import { DRAG_THRESHOLD, rangeSelection, toggleSelection } from './editorModel'
import { layerStates, ownHidden, ownLocked } from './layerState'

/** Levels open when the editor opens: the frames and their top layers. Deeper ones open as the selection reaches them. */
const OPEN_DEPTH = 2
const INDENT = 12
/** A layer's name is a `data-name` attribute; a frame's title has the stored limit. */
const LAYER_NAME_CHARS = 200

type Kind = 'frame' | 'text' | 'picture' | 'group' | 'rectangle' | 'ellipse' | 'row' | 'column'
/**
 * `key` is unique across frames; `id` is the layer, or null for the frame's own row. `name` is what a rename starts from.
 * `holder` is whether layers can be dropped into it.
 */
type Row = { key: string; frameId: string; id: string | null; depth: number; title: string; name: string; kind: Kind; parent: boolean; renamable: boolean; holder: boolean }

const KIND_ICON = {
  frame: HashtagIcon, text: TextIcon, picture: Image01Icon, group: SquareDashedIcon, rectangle: SquareIcon, ellipse: CircleIcon, row: LayoutTwoColumnIcon, column: LayoutTwoRowIcon,
}

/** An element that holds only words, which the list shows as the one text layer it draws. */
export function holdsOnlyText(tree: CanvasLayerTree, layer: CanvasLayer) {
  return layer.kind === 'element' && layer.children.length > 0 && layer.children.every((child) => tree.layers[child]?.kind === 'text')
}

/** Declarations that make a box read as a frame of its own rather than a loose group. */
const FRAME_LOOK = ['background', 'background-color', 'background-image', 'border', 'border-width', 'overflow', 'box-shadow']

/**
 * What a row's icon shows: words, a picture, auto layout by its direction, a frame or a group
 * for a box that holds layers, and a rectangle or an ellipse for an empty one.
 */
function kindOf(tree: CanvasLayerTree, layer: CanvasLayer): Kind {
  if (layer.kind === 'text' || holdsOnlyText(tree, layer)) return 'text'
  if (layer.tag === 'img' || layer.tag === 'svg') return 'picture'
  const style = readStyle(layer.attrs.style ?? '')
  if (/^(inline-)?flex$/.test(style.get('display') ?? '')) return style.get('flex-direction')?.startsWith('column') ? 'column' : 'row'
  if (layer.children.length > 0) return FRAME_LOOK.some((name) => style.has(name)) ? 'frame' : 'group'
  const radius = style.get('border-radius') ?? ''
  return radius === '50%' || radius === '100%' || radius === '9999px' ? 'ellipse' : 'rectangle'
}

/** Tags that hold no dropped layer: a picture, a line, a break and the parts of a table that hold only rows and cells. */
const NO_CHILDREN = new Set(['img', 'br', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr'])

/** Whether layers may be dropped into an element: an HTML box that is not words alone or a picture. */
function canHold(tree: CanvasLayerTree, layer: CanvasLayer) {
  return layer.kind === 'element' && layerTagKind(layer.tag) === 'html' && !NO_CHILDREN.has(layer.tag) && !holdsOnlyText(tree, layer)
}

/** Where a dragged row lands against the row under the pointer. */
export type DropPosition = 'before' | 'after' | 'inside'

/**
 * The parent and index a drop puts the dragged layers at, as `moveLayersInto` takes them:
 * before or after a row among its siblings, or inside a row as its last layer. After an open
 * row that holds layers is inside it, first, which is where the line is drawn. Null when the
 * drop goes nowhere: onto or into a dragged layer, or where a layer would not be drawn, such as
 * a shape of a picture outside it or a box inside a picture.
 */
export function dropPlace(tree: CanvasLayerTree, target: string | null, position: DropPosition, open: boolean, moving: ReadonlySet<string>) {
  const fits = (place: { parent: string | null; index: number }) => {
    const holder = place.parent === null ? undefined : tree.layers[place.parent]
    const inPicture = holder?.kind === 'element' && layerTagKind(holder.tag) === 'svg'
    // A picture may sit in a picture or a box; its shapes only in a picture.
    return outermost([...moving], (id) => parentOf(tree, id)).every((id) => {
      const layer = tree.layers[id]
      return layer?.kind !== 'element' || layer.tag === 'svg' || (layerTagKind(layer.tag) === 'svg') === inPicture
    }) ? place : null
  }
  if (target === null) return fits({ parent: null, index: position === 'before' ? 0 : tree.roots.filter((id) => !moving.has(id)).length })
  const layer = tree.layers[target]
  if (layer === undefined) return null
  for (let above: string | null = target; above !== null; above = parentOf(tree, above)) if (moving.has(above)) return null
  if (position === 'inside' || (position === 'after' && open && canHold(tree, layer))) {
    if (layer.kind !== 'element' || !canHold(tree, layer)) return null
    return fits({ parent: target, index: position === 'inside' ? layer.children.filter((id) => !moving.has(id)).length : 0 })
  }
  const parent = parentOf(tree, target)
  const holder = parent === null ? undefined : tree.layers[parent]
  const siblings = (holder?.kind === 'element' ? holder.children : tree.roots).filter((id) => !moving.has(id))
  const at = siblings.indexOf(target)
  return fits({ parent, index: position === 'before' ? at : at + 1 })
}

const keyOf = (frameId: string, id: string | null) => (id === null ? frameId : `${frameId}/${id}`)

/** A frame as the list draws it: its name and its layers. */
export type TreeFrame = { id: string; title: string; tree: CanvasLayerTree }

interface LayerTreeProps {
  /** Every frame of the design, in order; each is a top row holding its layers. */
  frames: readonly TreeFrame[]
  /** The frame the selection belongs to. */
  activeId: string
  selection: readonly string[]
  /** The active frame itself is selected. */
  frameSelected: boolean
  hovered: string | null
  /** A whole new selection of layers in `frameId`, the primary last; that frame becomes the active one. */
  onSelect: (frameId: string, ids: readonly string[]) => void
  onSelectFrame: (frameId: string) => void
  onHover: (id: string | null) => void
  onRenameFrame: (frameId: string, name: string) => void
  onRenameLayer: (frameId: string, id: string, name: string) => void
  /** Hides or shows, locks or unlocks the layers `ids` of `frameId` as one step. */
  onToggle: (frameId: string, ids: readonly string[], kind: 'hidden' | 'locked') => void
  /** Moves the layers `ids` of `frameId` into `parent` (null for the roots) at `index`, as `moveLayersInto` takes it. */
  onDrop: (frameId: string, ids: readonly string[], parent: string | null, index: number) => void
}

/** A row drag under way: the layers it moves and, once the pointer is over a row it may land at, where. */
type RowDrag = { frameId: string; ids: readonly string[]; x: number; y: number; started: boolean; over: { key: string; position: DropPosition } | null }

/**
 * The design's frames as top rows, each holding its layers nested as they are drawn. An
 * element that holds only words is one text row. Hovering a row outlines the layer on the
 * canvas and a click selects it; a selection made on the canvas opens the rows down to it.
 * Shift+click selects the rows from the anchor to the pressed one within a frame, Cmd+click
 * (Ctrl elsewhere) adds or removes one row; a plain click and Cmd+click set the anchor.
 * A double click on a name renames the frame or the layer. A row dragged lands before, after
 * or inside the row under the pointer, within its own frame. The eye and the padlock at the
 * end of a row hide and lock the layer; they show on hover and stay while the layer is so.
 */
export function LayerTree({ frames, activeId, selection, frameSelected, hovered, onSelect, onSelectFrame, onHover, onRenameFrame, onRenameLayer, onToggle, onDrop }: LayerTreeProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<RowDrag | null>(null)
  /** Set when a row drag ends, so the click that follows the release does not select. */
  const dragged = useRef(false)
  const active = frames.find((frame) => frame.id === activeId)

  // The rows down to each selected layer open, so a press on the canvas shows its row.
  const parents = useMemo(() => {
    const map = new Map<string, string>()
    if (active === undefined) return map
    for (const layer of Object.values(active.tree.layers)) {
      if (layer.kind === 'element') for (const child of layer.children) map.set(child, layer.id)
    }
    return map
  }, [active])
  useEffect(() => {
    const ancestors: string[] = []
    for (const id of selection) {
      for (let parent = parents.get(id); parent !== undefined; parent = parents.get(parent)) ancestors.push(keyOf(activeId, parent))
    }
    if (selection.length > 0) ancestors.push(activeId)
    if (ancestors.length === 0) return
    setOpened((current) => (ancestors.every((key) => current.has(key)) ? current : new Set([...current, ...ancestors])))
    setClosed((current) => (ancestors.some((key) => current.has(key)) ? new Set([...current].filter((key) => !ancestors.includes(key))) : current))
  }, [selection, parents, activeId])

  const isOpen = useCallback((key: string, depth: number) => !closed.has(key) && (depth < OPEN_DEPTH || opened.has(key)), [closed, opened])

  const states = useMemo(() => new Map(frames.map((frame) => [frame.id, layerStates(frame.tree)])), [frames])

  const rows = useMemo(() => {
    const list: Row[] = []
    for (const frame of frames) {
      const { tree } = frame
      list.push({ key: frame.id, frameId: frame.id, id: null, depth: 0, title: frame.title, name: frame.title, kind: 'frame', parent: tree.roots.length > 0, renamable: true, holder: true })
      const visit = (ids: readonly string[], depth: number) => {
        for (const id of ids) {
          const layer = tree.layers[id]
          if (layer === undefined) continue
          const key = keyOf(frame.id, id)
          const parent = layer.kind === 'element' && layer.children.length > 0 && !holdsOnlyText(tree, layer)
          const title = layerTitle(tree, id)
          // The stored name in full, not the shortened title; without one, the words the row shows.
          const name = (layer.kind === 'element' ? layer.attrs['data-name'] : undefined) ?? title
          list.push({ key, frameId: frame.id, id, depth, title, name, kind: kindOf(tree, layer), parent, renamable: layer.kind === 'element', holder: canHold(tree, layer) })
          if (parent && isOpen(key, depth)) visit(layer.children, depth + 1)
        }
      }
      if (isOpen(frame.id, 0)) visit(tree.roots, 1)
    }
    return list
  }, [frames, isOpen])

  const toggle = (key: string, open: boolean) => {
    setClosed((current) => {
      const next = new Set(current)
      if (open) next.delete(key)
      else next.add(key)
      return next
    })
    if (open) setOpened((current) => new Set([...current, key]))
  }
  /** Every row that holds layers closes, the frames too, so the list shows only the frames. */
  const collapseAll = () => {
    setOpened(new Set())
    setClosed(new Set(rows.filter((row) => row.parent).map((row) => row.key)))
  }

  const list = useRef<HTMLDivElement>(null)
  const primary = selection.at(-1)
  const anchor = useRef<string | null>(null)

  const press = (row: Row, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (dragged.current) {
      dragged.current = false
      return
    }
    const { id, frameId } = row
    if (id === null) {
      onSelectFrame(frameId)
      return
    }
    const here = frameId === activeId
    if (event.shiftKey && here) {
      // A selection made on the canvas has no anchor here; its primary stands in.
      const from = anchor.current !== null && selection.includes(anchor.current) ? anchor.current : primary ?? null
      onSelect(frameId, rangeSelection(rows.flatMap((each) => (each.frameId === frameId && each.id !== null ? [each.id] : [])), from, id))
      return
    }
    anchor.current = id
    onSelect(frameId, here && (event.metaKey || event.ctrlKey) ? toggleSelection(selection, id) : [id])
  }
  useEffect(() => {
    const target = primary === undefined ? (frameSelected ? activeId : undefined) : keyOf(activeId, primary)
    if (target === undefined) return
    list.current?.querySelector(`[data-tree-key="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [primary, frameSelected, activeId, rows])

  const rename = (row: Row, name: string | null) => {
    setRenaming(null)
    // Left untouched, the field keeps the layer as it was, so a made-up title never becomes its name.
    if (name === null || name.trim() === row.name.trim()) return
    if (row.id === null) onRenameFrame(row.frameId, name)
    else onRenameLayer(row.frameId, row.id, name)
  }

  /** The layers a drag from `row` moves: the selection when the row is part of it, else the row alone. */
  const draggedIds = (row: Row) => (row.id === null ? [] : row.frameId === activeId && selection.includes(row.id) ? selection : [row.id])

  const startDrag = (row: Row, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || row.id === null || renaming !== null || event.shiftKey || event.metaKey || event.ctrlKey) return
    if (event.target instanceof Element && event.target.closest('button, input') !== null) return
    dragged.current = false
    setDrag({ frameId: row.frameId, ids: draggedIds(row), x: event.clientX, y: event.clientY, started: false, over: null })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  /** The row under the pointer and where a drop there lands, judged by how far down the row the pointer is. */
  const overAt = (current: RowDrag, x: number, y: number) => {
    const node = document.elementFromPoint(x, y)?.closest('[data-tree-key]')
    const row = rows.find((each) => each.key === node?.getAttribute('data-tree-key'))
    if (node == null || row === undefined || row.frameId !== current.frameId) return null
    const box = node.getBoundingClientRect()
    const along = (y - box.top) / box.height
    const position: DropPosition = row.id === null ? 'inside' : row.holder ? (along < 0.25 ? 'before' : along > 0.75 ? 'after' : 'inside') : along < 0.5 ? 'before' : 'after'
    const frame = frames.find((each) => each.id === current.frameId)
    if (frame === undefined || dropPlace(frame.tree, row.id, position, row.parent && isOpen(row.key, row.depth), new Set(current.ids)) === null) return null
    return { key: row.key, position }
  }

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null) return
    if (!drag.started && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD) return
    const over = overAt(drag, event.clientX, event.clientY)
    if (drag.started && over?.key === drag.over?.key && over?.position === drag.over?.position) return
    setDrag({ ...drag, started: true, over })
  }

  const endDrag = (commit: boolean) => {
    if (drag === null) return
    setDrag(null)
    if (!drag.started) return
    dragged.current = true
    const row = rows.find((each) => each.key === drag.over?.key)
    const frame = frames.find((each) => each.id === drag.frameId)
    if (!commit || drag.over === null || row === undefined || frame === undefined) return
    const place = dropPlace(frame.tree, row.id, drag.over.position, row.parent && isOpen(row.key, row.depth), new Set(drag.ids))
    if (place !== null) onDrop(drag.frameId, drag.ids, place.parent, place.index)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between pr-1.5 pl-3">
        <h2 className="m-0 text-label font-medium text-muted">Layers</h2>
        <IconButton icon={CollapseIcon} iconSize={13} size={24} label="Collapse all layers" onClick={collapseAll} />
      </div>
      <div
        ref={list}
        role="tree"
        aria-label="Layers"
        aria-multiselectable="true"
        className="relative flex min-h-0 flex-col overflow-y-auto px-1.5 pb-1.5 select-none"
        onPointerLeave={() => onHover(null)}
      >
        {rows.map((row) => {
          const open = row.parent && isOpen(row.key, row.depth)
          const here = row.frameId === activeId
          const selected = here && (row.id === null ? frameSelected : selection.includes(row.id))
          const frame = row.id === null
          const tree = frames.find((each) => each.id === row.frameId)?.tree
          const state = states.get(row.frameId)
          const hidden = row.id !== null && state?.hidden.has(row.id) === true
          const locked = row.id !== null && state?.locked.has(row.id) === true
          const ownHide = row.id !== null && tree !== undefined && ownHidden(tree, row.id)
          const ownLock = row.id !== null && tree !== undefined && ownLocked(tree, row.id)
          const over = drag?.started === true && drag.over?.key === row.key ? drag.over.position : null
          return (
            <div
              key={row.key}
              role="treeitem"
              aria-label={row.title}
              aria-selected={selected}
              aria-level={row.depth + 1}
              {...(row.parent ? { 'aria-expanded': open } : {})}
              data-tree-key={row.key}
              {...(row.id === null ? { 'data-frame-row': row.frameId } : { 'data-layer-row': row.id })}
              {...(hidden ? { 'data-hidden': '' } : {})}
              {...(locked ? { 'data-locked': '' } : {})}
              {...(over === null ? {} : { 'data-drop': over })}
              onPointerEnter={() => onHover(here && drag === null ? row.id : null)}
              onPointerDown={(event) => startDrag(row, event)}
              onPointerMove={moveDrag}
              onPointerUp={() => endDrag(true)}
              onPointerCancel={() => endDrag(false)}
              onClick={(event) => press(row, event)}
              onDoubleClick={() => {
                if (row.renamable) setRenaming(row.key)
              }}
              className={`group relative flex h-7 shrink-0 cursor-default items-center gap-1 rounded-md pr-1 text-label ${
                over === 'inside' ? 'ring-1 ring-busy ring-inset' : ''
              } ${
                selected ? 'bg-user-bg text-text' : here && row.id !== null && hovered === row.id ? 'bg-tree-hover text-text' : frame ? 'text-text hover:bg-tree-hover' : 'text-muted'
              }`}
              style={{ paddingLeft: 4 + row.depth * INDENT }}
            >
              {over === 'before' || over === 'after' ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute right-1 h-0.5 rounded-full bg-busy"
                  style={{ left: 4 + row.depth * INDENT, ...(over === 'before' ? { top: -1 } : { bottom: -1 }) }}
                />
              ) : null}
              {row.parent ? (
                <button
                  type="button"
                  aria-label={open ? 'Collapse' : 'Expand'}
                  onClick={(event) => {
                    event.stopPropagation()
                    toggle(row.key, !open)
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="grid size-4 shrink-0 cursor-pointer place-items-center border-0 bg-transparent p-0 text-dim hover:text-text"
                >
                  <Icon icon={ArrowRight01Icon} size={11} className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
                </button>
              ) : <span className="size-4 shrink-0" />}
              <span className={`flex min-w-0 flex-1 items-center gap-1 ${hidden ? 'opacity-50' : ''}`}>
                <Icon icon={KIND_ICON[row.kind]} size={12} className={`shrink-0 ${frame ? 'text-muted' : 'text-dim'}`} />
                {renaming === row.key ? (
                  <NameField
                    initial={row.name}
                    label={frame ? 'Frame name' : 'Layer name'}
                    maxLength={frame ? CANVAS_NEW_FRAME.titleChars : LAYER_NAME_CHARS}
                    onDone={(name) => rename(row, name)}
                    className="h-6 min-w-0 flex-1 rounded-[4px] px-1"
                  />
                ) : (
                  <span className={`min-w-0 truncate ${frame ? 'font-medium' : ''}`}>{row.title}</span>
                )}
              </span>
              {row.id === null || (row.kind === 'text' && tree?.layers[row.id]?.kind === 'text') ? null : (
                <span className="ml-auto flex shrink-0 items-center">
                  <RowToggle
                    on={ownLock}
                    icon={ownLock ? SquareLock02Icon : SquareUnlock02Icon}
                    label={ownLock ? 'Unlock (⇧⌘L)' : 'Lock (⇧⌘L)'}
                    onClick={() => onToggle(row.frameId, draggedIds(row), 'locked')}
                  />
                  <RowToggle
                    on={ownHide}
                    icon={ownHide ? ViewOffSlashIcon : ViewIcon}
                    label={ownHide ? 'Show (⇧⌘H)' : 'Hide (⇧⌘H)'}
                    onClick={() => onToggle(row.frameId, draggedIds(row), 'hidden')}
                  />
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The eye or the padlock at the end of a row: shown while the row is hovered, and always while it is on. */
function RowToggle({ on, icon, label, onClick }: { on: boolean; icon: Parameters<typeof Icon>[0]['icon']; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className={`grid size-5 cursor-pointer place-items-center rounded-[4px] border-0 bg-transparent p-0 text-dim hover:bg-icon-fill hover:text-text focus-visible:opacity-100 ${
        on ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      }`}
    >
      <Icon icon={icon} size={12} />
    </button>
  )
}

/**
 * A name typed in place, in the layers list and the editor header: it opens focused with the
 * old name selected, Enter or leaving it keeps the typed name, Escape gives null. The editor's
 * keys stay out of it while it is typed.
 */
export function NameField({ initial, label, maxLength, onDone, className }: {
  initial: string
  label: string
  maxLength: number
  onDone: (name: string | null) => void
  className: string
}) {
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      aria-label={label}
      defaultValue={initial}
      maxLength={maxLength}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') finish(event.currentTarget.value)
        else if (event.key === 'Escape') finish(null)
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
      className={`border border-busy bg-field text-label text-text outline-none [font:inherit] ${className}`}
    />
  )
}

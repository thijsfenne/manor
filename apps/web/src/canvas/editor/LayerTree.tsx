import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CANVAS_NEW_FRAME } from '@manor/contracts'
import { ArrowRight01Icon, HashtagIcon, Image01Icon, LayoutTwoColumnIcon, LayoutTwoRowIcon, SquareIcon, TextIcon } from '@hugeicons/core-free-icons'
import { layerTitle, readStyle, type CanvasLayer, type CanvasLayerTree } from '@manor/canvas'
import { Icon } from '../../components/Icon'
import { rangeSelection, toggleSelection } from './editorModel'

/** Levels open when the editor opens: the frames and their top layers. Deeper ones open as the selection reaches them. */
const OPEN_DEPTH = 2
const INDENT = 12
/** A layer's name is a `data-name` attribute; a frame's title has the stored limit. */
const LAYER_NAME_CHARS = 200

type Kind = 'frame' | 'text' | 'picture' | 'box' | 'row' | 'column'
/** `key` is unique across frames; `id` is the layer, or null for the frame's own row. `name` is what a rename starts from. */
type Row = { key: string; frameId: string; id: string | null; depth: number; title: string; name: string; kind: Kind; parent: boolean; renamable: boolean }

const KIND_ICON = { frame: HashtagIcon, text: TextIcon, picture: Image01Icon, box: SquareIcon, row: LayoutTwoColumnIcon, column: LayoutTwoRowIcon }

/** An element that holds only words, which the list shows as the one text layer it draws. */
export function holdsOnlyText(tree: CanvasLayerTree, layer: CanvasLayer) {
  return layer.kind === 'element' && layer.children.length > 0 && layer.children.every((child) => tree.layers[child]?.kind === 'text')
}

/** What a row's icon shows: words, a picture, or a box, which a flex layout draws as its direction. */
function kindOf(tree: CanvasLayerTree, layer: CanvasLayer): Kind {
  if (layer.kind === 'text' || holdsOnlyText(tree, layer)) return 'text'
  if (layer.tag === 'img' || layer.tag === 'svg') return 'picture'
  const style = readStyle(layer.attrs.style ?? '')
  if (!/^(inline-)?flex$/.test(style.get('display') ?? '')) return 'box'
  return style.get('flex-direction')?.startsWith('column') ? 'column' : 'row'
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
}

/**
 * The design's frames as top rows, each holding its layers nested as they are drawn. An
 * element that holds only words is one text row. Hovering a row outlines the layer on the
 * canvas and a click selects it; a selection made on the canvas opens the rows down to it.
 * Shift+click selects the rows from the anchor to the pressed one within a frame, Cmd+click
 * (Ctrl elsewhere) adds or removes one row; a plain click and Cmd+click set the anchor.
 * A double click on a name renames the frame or the layer.
 */
export function LayerTree({ frames, activeId, selection, frameSelected, hovered, onSelect, onSelectFrame, onHover, onRenameFrame, onRenameLayer }: LayerTreeProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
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

  const rows = useMemo(() => {
    const list: Row[] = []
    for (const frame of frames) {
      const { tree } = frame
      list.push({ key: frame.id, frameId: frame.id, id: null, depth: 0, title: frame.title, name: frame.title, kind: 'frame', parent: tree.roots.length > 0, renamable: true })
      const visit = (ids: readonly string[], depth: number) => {
        for (const id of ids) {
          const layer = tree.layers[id]
          if (layer === undefined) continue
          const key = keyOf(frame.id, id)
          const parent = layer.kind === 'element' && layer.children.length > 0 && !holdsOnlyText(tree, layer)
          const title = layerTitle(tree, id)
          // The stored name in full, not the shortened title; without one, the words the row shows.
          const name = (layer.kind === 'element' ? layer.attrs['data-name'] : undefined) ?? title
          list.push({ key, frameId: frame.id, id, depth, title, name, kind: kindOf(tree, layer), parent, renamable: layer.kind === 'element' })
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

  const list = useRef<HTMLDivElement>(null)
  const primary = selection.at(-1)
  const anchor = useRef<string | null>(null)

  const press = (row: Row, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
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

  return (
    <div ref={list} role="tree" aria-label="Layers" aria-multiselectable="true" className="flex min-h-0 flex-col overflow-y-auto px-1.5 py-1.5 select-none" onPointerLeave={() => onHover(null)}>
      {rows.map((row) => {
        const open = row.parent && isOpen(row.key, row.depth)
        const here = row.frameId === activeId
        const selected = here && (row.id === null ? frameSelected : selection.includes(row.id))
        const frame = row.id === null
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
            onPointerEnter={() => onHover(here ? row.id : null)}
            onClick={(event) => press(row, event)}
            onDoubleClick={() => {
              if (row.renamable) setRenaming(row.key)
            }}
            className={`flex h-7 shrink-0 cursor-default items-center gap-1 rounded-md pr-2 text-label ${
              selected ? 'bg-user-bg text-text' : here && row.id !== null && hovered === row.id ? 'bg-tree-hover text-text' : frame ? 'text-text hover:bg-tree-hover' : 'text-muted'
            }`}
            style={{ paddingLeft: 4 + row.depth * INDENT }}
          >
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
          </div>
        )
      })}
    </div>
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

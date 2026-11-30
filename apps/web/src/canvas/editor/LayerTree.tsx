import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight01Icon, Image01Icon, LayoutTwoColumnIcon, LayoutTwoRowIcon, SquareIcon, TextIcon } from '@hugeicons/core-free-icons'
import { layerTitle, readStyle, type CanvasLayer, type CanvasLayerTree } from '@manor/canvas'
import { Icon } from '../../components/Icon'

/** Levels open when the editor opens; deeper ones open as the selection reaches them. */
const OPEN_DEPTH = 2
const INDENT = 12

type Kind = 'text' | 'picture' | 'box' | 'row' | 'column'
type Row = { id: string; depth: number; title: string; kind: Kind; parent: boolean }

const KIND_ICON = { text: TextIcon, picture: Image01Icon, box: SquareIcon, row: LayoutTwoColumnIcon, column: LayoutTwoRowIcon }

/** What a row's icon shows: words, a picture, or a box, which a flex layout draws as its direction. */
function kindOf(layer: CanvasLayer): Kind {
  if (layer.kind === 'text') return 'text'
  if (layer.tag === 'img' || layer.tag === 'svg') return 'picture'
  const style = readStyle(layer.attrs.style ?? '')
  if (!/^(inline-)?flex$/.test(style.get('display') ?? '')) return 'box'
  return style.get('flex-direction')?.startsWith('column') ? 'column' : 'row'
}

interface LayerTreeProps {
  tree: CanvasLayerTree
  selection: readonly string[]
  hovered: string | null
  onSelect: (id: string, additive: boolean) => void
  onHover: (id: string | null) => void
}

/**
 * Every layer of the frame, nested as it is drawn. Hovering a row outlines the layer on the
 * canvas and a click selects it; a selection made on the canvas opens the rows down to it.
 */
export function LayerTree({ tree, selection, hovered, onSelect, onHover }: LayerTreeProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())

  // The rows down to each selected layer open, so a press on the canvas shows its row.
  const parents = useMemo(() => {
    const map = new Map<string, string>()
    for (const layer of Object.values(tree.layers)) {
      if (layer.kind === 'element') for (const child of layer.children) map.set(child, layer.id)
    }
    return map
  }, [tree])
  useEffect(() => {
    const ancestors: string[] = []
    for (const id of selection) {
      for (let parent = parents.get(id); parent !== undefined; parent = parents.get(parent)) ancestors.push(parent)
    }
    if (ancestors.length === 0) return
    setOpened((current) => (ancestors.every((id) => current.has(id)) ? current : new Set([...current, ...ancestors])))
    setClosed((current) => (ancestors.some((id) => current.has(id)) ? new Set([...current].filter((id) => !ancestors.includes(id))) : current))
  }, [selection, parents])

  const rows = useMemo(() => {
    const list: Row[] = []
    const visit = (ids: readonly string[], depth: number) => {
      for (const id of ids) {
        const layer = tree.layers[id]
        if (layer === undefined) continue
        const parent = layer.kind === 'element' && layer.children.length > 0
        list.push({ id, depth, title: layerTitle(tree, id), kind: kindOf(layer), parent })
        const open = !closed.has(id) && (depth < OPEN_DEPTH || opened.has(id))
        if (parent && open) visit(layer.children, depth + 1)
      }
    }
    visit(tree.roots, 0)
    return list
  }, [tree, closed, opened])

  const toggle = (id: string, open: boolean) => {
    setClosed((current) => {
      const next = new Set(current)
      if (open) next.delete(id)
      else next.add(id)
      return next
    })
    if (open) setOpened((current) => new Set([...current, id]))
  }

  const list = useRef<HTMLDivElement>(null)
  const primary = selection.at(-1)
  useEffect(() => {
    if (primary === undefined) return
    list.current?.querySelector(`[data-layer-row="${CSS.escape(primary)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [primary, rows])

  return (
    <div ref={list} role="tree" aria-label="Layers" aria-multiselectable="true" className="flex min-h-0 flex-col overflow-y-auto px-1.5 py-1.5" onPointerLeave={() => onHover(null)}>
      {rows.map((row) => {
        const isOpen = row.parent && !closed.has(row.id) && (row.depth < OPEN_DEPTH || opened.has(row.id))
        const selected = selection.includes(row.id)
        return (
          <div
            key={row.id}
            role="treeitem"
            aria-label={row.title}
            aria-selected={selected}
            aria-level={row.depth + 1}
            {...(row.parent ? { 'aria-expanded': isOpen } : {})}
            data-layer-row={row.id}
            onPointerEnter={() => onHover(row.id)}
            onClick={(event) => onSelect(row.id, event.shiftKey)}
            className={`flex h-7 shrink-0 cursor-default items-center gap-1 rounded-md pr-2 text-label ${
              selected ? 'bg-user-bg text-text' : hovered === row.id ? 'bg-tree-hover text-text' : 'text-muted'
            }`}
            style={{ paddingLeft: 4 + row.depth * INDENT }}
          >
            {row.parent ? (
              <button
                type="button"
                aria-label={isOpen ? 'Collapse' : 'Expand'}
                onClick={(event) => {
                  event.stopPropagation()
                  toggle(row.id, !isOpen)
                }}
                className="grid size-4 shrink-0 cursor-pointer place-items-center border-0 bg-transparent p-0 text-dim hover:text-text"
              >
                <Icon icon={ArrowRight01Icon} size={11} className={`transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`} />
              </button>
            ) : <span className="size-4 shrink-0" />}
            <Icon icon={KIND_ICON[row.kind]} size={12} className="shrink-0 text-dim" />
            <span className="min-w-0 truncate">{row.title}</span>
          </div>
        )
      })}
    </div>
  )
}

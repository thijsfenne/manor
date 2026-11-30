import { CANVAS_LIMITS, importHtml, setLayerText } from '@manor/canvas'
import { useState } from 'react'
import { CanvasFrameView } from '../canvas/CanvasFrameView'
import { FormField, formHintClass, formInputClass, formLabelClass } from '../components/ui/FormField'

const ICON_STYLE = 'width: 20px; height: 20px; flex: none; color: #2f6f5e'

const row = (path: string, title: string, detail: string) => `      <li style="display: flex; align-items: center; gap: 12px; padding: 12px 0; border-top: 1px solid #e6e1d8">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="${ICON_STYLE}">
          <path d="${path}" />
        </svg>
        <span style="flex: 1">${title}</span>
        <small style="color: #77716a">${detail}</small>
      </li>`

/** Also tries a few things a frame may not do, so the Dropped list has something to show. */
const SAMPLE = `<body style="margin: 0; padding: 24px 20px; background: #f6f3ee; color: #1f1d1a; font-family: system-ui, sans-serif">
  <header style="margin-bottom: 20px">
    <h1 style="margin: 0; font-size: 28px">Weekend plan</h1>
    <p style="margin: 4px 0 0; color: #77716a">Three things left before Sunday</p>
  </header>

  <section style="--brand: #2f6f5e; padding: 18px; border-radius: 16px; background: #ffffff; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.06)">
    <p style="margin: 0 0 14px; font-size: 15px; line-height: 1.5">The market opens at nine. Leave early to find a table outside.</p>
    <button onclick="alert(1)" style="width: 100%; padding: 12px; border: 0; border-radius: 10px; background: var(--brand); color: #ffffff">Add to calendar</button>
  </section>

  <section style="margin-top: 20px">
    <ul style="margin: 0; padding: 0; list-style: none">
${row('M5 12l4 4L19 6', 'Buy flowers', 'Sat')}
${row('M12 5v14M5 12h14', 'Call the bakery', 'Sat')}
${row('M4 12h16M14 6l6 6-6 6', 'Cycle to the lake', 'Sun')}
    </ul>
  </section>

  <div style="position: fixed; right: 20px; bottom: 20px; padding: 10px 16px; border-radius: 999px; background: #1f1d1a; color: #ffffff">3 open</div>
  <div style="margin-top: 16px; height: 8px; border-radius: 4px; background: #e6e1d8; background-image: url(https://example.com/x.png)"></div>
  <script>alert(1)</script>
</body>`

export function CanvasPlayground() {
  const [html, setHtml] = useState(SAMPLE)
  // The tree is state of its own: a text edit changes it in place, so layer ids survive.
  const [design, setDesign] = useState(() => importHtml(SAMPLE))
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  function changeHtml(next: string) {
    setHtml(next)
    try {
      setDesign(importHtml(next))
      setSelectedId(null)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const selected = selectedId === null ? undefined : design.tree.layers[selectedId]
  const onlyChildId = selected?.kind === 'element' && selected.children.length === 1 ? selected.children[0] : undefined
  const onlyChild = onlyChildId === undefined ? undefined : design.tree.layers[onlyChildId]

  return (
    <div className="flex h-full bg-bg text-text">
      <aside aria-label="Design source" className="flex w-[420px] flex-none flex-col gap-4 overflow-y-auto border-r border-line p-5">
        <header className="flex flex-col gap-1">
          <h1 className="text-[16px] font-medium">Canvas playground</h1>
          <p className={formHintClass}>Nothing here is saved.</p>
        </header>
        <FormField label="HTML">
          <textarea
            className={`${formInputClass} resize-y font-mono`}
            rows={20}
            spellCheck={false}
            value={html}
            onChange={(event) => changeHtml(event.currentTarget.value)}
          />
        </FormField>
        <section aria-label="Dropped" className="flex flex-col gap-1.5">
          <h2 className={formLabelClass}>Dropped</h2>
          {design.dropped.length === 0 ? (
            <p className={formHintClass}>Nothing dropped</p>
          ) : (
            <ul className="flex flex-col gap-1 text-label text-muted">
              {design.dropped.map((reason, index) => <li key={index} className="break-words">{reason}</li>)}
            </ul>
          )}
        </section>
        <section aria-label="Selected layer" className="flex flex-col gap-3 border-t border-line pt-4">
          <h2 className={formLabelClass}>Selected layer</h2>
          {selected === undefined ? (
            <p className={formHintClass}>Press a layer in the frame to select it.</p>
          ) : (
            <p className="font-mono text-label break-all">
              {selected.id} · {selected.kind === 'element' ? selected.tag : 'text'}
            </p>
          )}
          {onlyChild?.kind === 'text' ? (
            <FormField label="Text">
              <input
                className={formInputClass}
                maxLength={CANVAS_LIMITS.textChars}
                value={onlyChild.text}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  setDesign({ ...design, tree: setLayerText(design.tree, onlyChild.id, value) })
                }}
              />
            </FormField>
          ) : null}
        </section>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        {error === null ? null : <p role="alert" title={error} className="flex-none truncate px-5 py-2 text-label text-danger">{error}</p>}
        <div className="flex min-h-0 flex-1 overflow-auto p-6">
          {/* Auto margins centre the frame and still let a small window scroll to all of it. */}
          <div className="m-auto flex-none">
            <CanvasFrameView
              frame={{ width: 390, height: 844, style: design.frameStyle, tree: design.tree }}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </div>
        </div>
      </main>
    </div>
  )
}

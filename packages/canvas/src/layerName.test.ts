import { describe, expect, it } from 'vitest'
import { importHtml } from './importHtml'
import { nameLayer } from './layerName'

function load(html: string) {
  let next = 0
  return importHtml(html, { newId: () => `id${(next += 1)}` }).tree
}

describe('nameLayer', () => {
  it('names a layer by its tag, and anything inside a drawing as the drawing', () => {
    const tree = load('<h2>Plans</h2><button>Buy</button><a>More</a><img alt="x"><ul><li>One</li></ul><p>Hi</p><section></section><svg><g><path d="M0 0"></path></g></svg>')
    const labels = Object.keys(tree.layers).map((id) => [id, nameLayer(tree, id)?.label])
    expect(labels).toEqual([
      ['id1', 'Heading'], ['id2', 'Text'], ['id3', 'Button'], ['id4', 'Text'], ['id5', 'Link'], ['id6', 'Text'], ['id7', 'Image'],
      ['id8', 'List'], ['id9', 'List item'], ['id10', 'Text'], ['id11', 'Text'], ['id12', 'Text'], ['id13', 'Box'],
      ['id14', 'Drawing'], ['id15', 'Drawing'], ['id16', 'Drawing'],
    ])
  })

  it('reads the words of the layer and its descendants in order, white space collapsed and cut', () => {
    const tree = load('<div><h1>Choose <strong>Pro</strong>.</h1>\n  <p>Fits   every<br>team</p></div><p>Other</p>')
    expect(nameLayer(tree, 'id1')).toEqual({ label: 'Box', text: 'Choose Pro. Fits every team' })
    expect(nameLayer(load('<img alt="x">'), 'id1')).toEqual({ label: 'Image', text: '' })
    expect(nameLayer(load(`<p>${'word '.repeat(300)}</p>`), 'id1')?.text).toHaveLength(1000)
  })

  it('answers undefined for an id the tree does not hold', () => {
    expect(nameLayer(load('<p>a</p>'), 'zz')).toBeUndefined()
  })
})

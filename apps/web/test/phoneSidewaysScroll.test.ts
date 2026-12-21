import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const components = path.resolve(import.meta.dirname, '../../mobile/src/components')
/** Files whose scroll views sit inside a message box that sizes to its content. */
const MESSAGE_SCROLLERS = ['Markdown.tsx', 'FoldedBody.tsx']

/** The style names in `file` whose object sets `flexGrow: 0`. */
function noGrowStyles(file: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) {
      const still = node.initializer.properties.some((property) =>
        ts.isPropertyAssignment(property) && property.name.getText(file) === 'flexGrow' && property.initializer.getText(file) === '0')
      if (still) names.add(node.name.getText(file))
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names
}

/** The line of every `ScrollView` in `source` whose own style does not stop it growing. */
function growingScrollers(source: string): number[] {
  const file = ts.createSourceFile('Scrollers.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const still = noGrowStyles(file)
  const lines: number[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(file) === 'ScrollView') {
      const attribute = (name: string) => node.attributes.properties.find((each) => ts.isJsxAttribute(each) && each.name.getText(file) === name)
      const style = attribute('style')?.getText(file) ?? ''
      if (![...still].some((name) => new RegExp(`\\bstyles\\.${name}\\b`).test(style))) {
        lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return lines
}

describe('scrollers in phone messages', () => {
  // A scroll view grows by default. In a bubble, which sizes to its content, Yoga then
  // gives the bubble a height several times its text: the fill runs on below the last line
  // and under the messages after it. A table did this once the style that stops the growth
  // sat on the mask around its scroll view, and an opened long message did it while its
  // fold's scroll view only had a cap when closed. Only a device shows the wrong height, so
  // this holds the style in place. This test sits with the web tests because the phone
  // package has no Node types to read files with.
  it.each(MESSAGE_SCROLLERS)('never lets a scroller in %s grow', (name) => {
    expect(growingScrollers(readFileSync(path.join(components, name), 'utf8'))).toEqual([])
  })

  it('finds a scroller whose wrapper carries the style instead', () => {
    const wrapped = `
      const view = (
        <MaskedView style={[styles.still, { marginLeft: 0 }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>{rows}</ScrollView>
        </MaskedView>
      )
      const fine = <ScrollView horizontal style={[styles.still, wash]} />
      const upright = <ScrollView style={open ? styles.plain : { maxHeight: 40 }} />
      const capped = <ScrollView style={[styles.still, !open && { maxHeight: 40 }]} />
      const styles = StyleSheet.create({ still: { flexGrow: 0 }, plain: { flex: 1 } })
    `
    expect(growingScrollers(wrapped)).toEqual([4, 8])
  })
})

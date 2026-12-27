// @vitest-environment jsdom
import { FileTree } from '@pierre/trees'
import { expect, it } from 'vitest'
import { relist } from '../src/components/RepoFileTree'

it('keeps the folders open that were, through a new listing', () => {
  const model = new FileTree({ paths: ['src/a/x.ts', 'src/b/y.ts', 'README.md'], initialExpansion: 0, flattenEmptyDirectories: true })
  const folder = (path: string) => model.getItem(path) as unknown as { expand(): void; isExpanded(): boolean }
  folder('src/').expand()
  folder('src/a/').expand()
  const next = ['src/a/x.ts', 'src/a/new.ts', 'src/b/y.ts', 'README.md']
  relist(model, next)
  expect(['src/', 'src/a/', 'src/b/'].map((path) => folder(path).isExpanded())).toEqual([true, true, false])
})

it('leaves a folder folded that the tree itself had opened', () => {
  const model = new FileTree({ paths: ['one/x.ts', 'two/y.ts'], initialExpansion: 1, flattenEmptyDirectories: true })
  const folder = (path: string) => model.getItem(path) as unknown as { collapse(): void; isExpanded(): boolean }
  folder('one/').collapse()
  relist(model, ['one/x.ts', 'one/new.ts', 'two/y.ts'])
  expect(['one/', 'two/'].map((path) => folder(path).isExpanded())).toEqual([false, true])
})

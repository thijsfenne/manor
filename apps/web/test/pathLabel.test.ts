import { expect, it } from 'vitest'
import { middlePath, tildePath } from '../src/pathLabel'

const LONG = '~/Library/Mobile Documents/iCloud~md~obsidian/Documents/MyMind'

it('writes the home folder as ~ and leaves every other path alone', () => {
  expect(tildePath('/Users/someone/Notes')).toBe('~/Notes')
  expect(tildePath('/Users/someone')).toBe('~')
  expect(tildePath('/Volumes/Data/Notes')).toBe('/Volumes/Data/Notes')
  expect(tildePath('/srv/Users/someone/Notes')).toBe('/srv/Users/someone/Notes')
  expect(tildePath('/Users/Shared/Notes')).toBe('/Users/Shared/Notes')
  expect(tildePath('/Users/Sharedfolder/Notes')).toBe('~/Notes')
})

it('shows a path that fits whole, however little room is left over', () => {
  expect(middlePath('~/Notes', 40)).toBe('~/Notes')
  expect(middlePath(LONG, LONG.length)).toBe(LONG)
})

it('cuts a long path in the middle and keeps the start and the folder name', () => {
  expect(middlePath(LONG, 30)).toBe('~/Library/…/Documents/MyMind')
  expect(middlePath('/Volumes/Data/archive/2026/clients/Notes', 24)).toBe('/Volumes/Data/…/Notes')
})

it('shows more of the path the more room there is', () => {
  expect(middlePath(LONG, 12)).toBe('~/…/MyMind')
  expect(middlePath(LONG, 20)).toBe('~/Library/…/MyMind')
  expect(middlePath(LONG, 50)).toBe('~/Library/Mobile Documents/…/Documents/MyMind')
  for (const room of [12, 20, 30, 50]) expect(middlePath(LONG, room).length).toBeLessThanOrEqual(room)
})

it('keeps both ends where even they do not fit, and a path with nothing between them whole', () => {
  expect(middlePath(LONG, 4)).toBe('~/…/MyMind')
  expect(middlePath('~/A very long folder name', 10)).toBe('~/A very long folder name')
  expect(middlePath('/Notes', 3)).toBe('/Notes')
})

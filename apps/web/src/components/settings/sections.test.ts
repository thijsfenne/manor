import { describe, expect, it } from 'vitest'
import { filterSettingsGroups, pageAfterSearch, SETTINGS_GROUPS } from './sections'

const ids = (query: string) => filterSettingsGroups(SETTINGS_GROUPS, query).flatMap((group) => group.sections.map((entry) => entry.id))

describe('the settings nav search', () => {
  it('keeps every group for an empty or blank query', () => {
    expect(filterSettingsGroups(SETTINGS_GROUPS, '')).toBe(SETTINGS_GROUPS)
    expect(filterSettingsGroups(SETTINGS_GROUPS, '   ')).toBe(SETTINGS_GROUPS)
  })

  it('matches a page title without regard to case', () => {
    expect(ids('STOR')).toEqual(['storage'])
  })

  it('matches a row label from a page the title does not name', () => {
    expect(ids('Forget this Mac')).toEqual(['phone'])
    expect(ids('backups')).toEqual(['storage'])
  })

  it('hides a group with no matching page', () => {
    const groups = filterSettingsGroups(SETTINGS_GROUPS, 'theme')

    expect(groups.map((group) => group.label)).toEqual(['Personal'])
    expect(groups[0]?.sections.map((entry) => entry.id)).toEqual(['appearance'])
  })

  it('returns nothing when no page matches', () => {
    expect(filterSettingsGroups(SETTINGS_GROUPS, 'zzzz')).toEqual([])
  })

  it('moves the open page to the first match only once it stops matching', () => {
    expect(pageAfterSearch(SETTINGS_GROUPS, 'keep awake', 'general')).toBeUndefined()
    expect(pageAfterSearch(SETTINGS_GROUPS, 'dictation', 'general')).toBe('voice')
    expect(pageAfterSearch(SETTINGS_GROUPS, 'zzzz', 'general')).toBeUndefined()
  })

  it('finds the model rules by any of their readers', () => {
    for (const query of ['model rules', 'auto mode', 'session cards']) expect(ids(query)).toEqual(['auto'])
  })

  it('finds the Simulator and the default agent on their own pages', () => {
    expect(pageAfterSearch(SETTINGS_GROUPS, 'simulator', 'general')).toBe('panels')
    expect(pageAfterSearch(SETTINGS_GROUPS, 'default agent', 'general')).toBe('agents')
  })
})

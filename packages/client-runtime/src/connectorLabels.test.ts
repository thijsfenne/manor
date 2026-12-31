import { describe, expect, it } from 'vitest'
import { currentLabel, settledLabel, workSummary } from './turnLabels'
import { groupLabel, stepDetail, stepLabel, traceRows } from './turnTrace'
import type { ToolStep } from './transcriptState'

const step = (tool: string, extra: Partial<ToolStep> = {}): ToolStep =>
  ({ kind: 'tool', key: tool, tool, status: 'done', startedAt: 1, ...extra })

describe('connector call labels', () => {
  it.each([
    ['mcp__computer__get_window_state', 'Looking at a window', 'Looked at a window'],
    ['mcp__browser__browser_fill_login', 'Filling in a saved login', 'Filled in a saved login'],
    ['mcp__canvas__write_frame', 'Drawing on the canvas', 'Drew on the canvas'],
    ['mcp__mail__mail_search', 'Searching mail', 'Searched mail'],
    ['mcp__icloud-calendar__list_events', 'Checking the calendar', 'Checked the calendar'],
    ['mcp__apple-reminders__create_reminder', 'Adding a reminder', 'Added a reminder'],
    ['mcp__paper__write_html', 'Designing in Paper', 'Designed in Paper'],
    ['mcp__figma__get_design_context', 'Reading a Figma design', 'Read a Figma design'],
    ['mcp__supabase__execute_sql', 'Running a database query', 'Ran a database query'],
    ['mcp__composio__COMPOSIO_REMOTE_BASH_TOOL', 'Running a command in Composio', 'Ran a command in Composio'],
    ['mcp__work__plan_track', 'Planning a Track', 'Planned a Track'],
    // Codex can hand over the name without the prefix.
    ['computer__zoom', 'Looking closer at a window', 'Looked closer at a window'],
    ['computer.zoom', 'Looking closer at a window', 'Looked closer at a window'],
  ])('says what %s does, running and finished', (tool, running, finished) => {
    expect(currentLabel(step(tool, { status: 'running' }))).toBe(running)
    expect(settledLabel(step(tool))).toBe(finished)
  })

  it.each([
    ['mcp__linear__list_issues', 'Used Linear: list issues'],
    ['mcp__google-drive__searchFiles', 'Used Google Drive: search files'],
    ['mcp__my_home-server__lights.turn-on', 'Used My Home Server: lights turn on'],
    ['mcp__notion__notion-update-page', 'Used Notion: update page'],
    ['mcp__plugin-playwright-playwright__browser_resize', 'Used Playwright: browser resize'],
    // A tool that a known connector gained later, and names that sound like the shell or a file search.
    ['mcp__computer__read_mcp_resource', 'Used Computer: read resource'],
    ['mcp__desktop-commander__execute_command', 'Used Desktop Commander: execute command'],
    ['mcp__github__search_code', 'Used GitHub: search code'],
    ['readwise.search', 'Used Readwise: search'],
    ['MCP lookup_order', 'Used a connector: lookup order'],
    ['MCP', 'Used a connector'],
    ['use_tool', 'Used a connector'],
  ])('builds a readable line for the unknown %s', (tool, finished) => {
    expect(settledLabel(step(tool))).toBe(finished)
    expect(currentLabel(step(tool, { status: 'running' }))).toBe(finished.replace('Used', 'Using'))
  })

  it('keeps a failure in words, and the exact tool in the opened row', () => {
    const failed = step('mcp__computer__get_window_state', { status: 'error', error: 'No such window' })
    expect(stepLabel(failed, false)).toBe('Looked at a window, failed')
    expect(stepLabel(failed, true)).toBe('Looked at a window, failed')
    expect(stepDetail(failed)).toEqual({ tool: 'mcp__computer__get_window_state', error: 'No such window' })
    expect(stepDetail(step('mcp__mail__mail_search', { detail: 'from:sage' }))).toEqual({ tool: 'mcp__mail__mail_search', query: 'from:sage' })
    expect(stepDetail(step('mcp__skills__read_skill', { subject: 'skill dataviz' }))).toEqual({ tool: 'mcp__skills__read_skill', query: 'skill dataviz' })
  })

  it('groups only calls that read the same, and never a failed one', () => {
    const rows = traceRows([
      step('mcp__computer__get_window_state', { key: 'a' }),
      step('mcp__computer__get_window_state', { key: 'b' }),
      step('mcp__computer__get_window_state', { key: 'c', status: 'error' }),
      step('mcp__mail__mail_search', { key: 'd' }),
      step('mcp__github__search_code', { key: 'e' }),
      step('Grep', { key: 'f' }),
    ])
    expect(rows.map((row) => row.kind === 'group' ? `${groupLabel(row)} ×${row.steps.length}` : row.key)).toEqual(['Looked at a window ×2', 'c', 'd', 'e', 'f'])
  })

  it('keeps calls with other input or another tool on their own row', () => {
    const rows = traceRows([
      step('mcp__supabase__execute_sql', { key: 'a', detail: 'select 1' }),
      step('mcp__supabase__execute_sql', { key: 'b', detail: 'delete from notes' }),
      step('mcp__supabase__execute_sql', { key: 'c', detail: 'delete from notes' }),
    ])
    expect(rows.map((row) => row.kind === 'group' ? row.steps.length : row.key)).toEqual(['a', 2])
  })

  it('names one call on the closed line, and never calls a connector a command', () => {
    expect(workSummary([step('mcp__computer__get_window_state')]).label).toBe('Looked at a window')
    expect(workSummary([step('Read'), step('mcp__desktop-commander__execute_command')]).label).toBe('Read files, used tools')
  })
})

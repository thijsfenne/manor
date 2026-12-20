import { describe, expect, it } from 'vitest'
import type { ToolStep } from '../src/state'
import { browsingSite, currentLabel, settledLabel } from '../src/turnLabels'

const step = (tool: string, detail?: string): ToolStep => ({
  kind: 'tool',
  key: tool,
  tool,
  ...(detail === undefined ? {} : { detail }),
  status: 'done',
  startedAt: 1,
})

describe('browser activity labels', () => {
  it('describes browser MCP navigation without exposing its technical tool name', () => {
    const activity = step('mcp__browser__browser_navigate', 'https://www.example.com/')
    expect(currentLabel(activity)).toBe('Opening example.com…')
    expect(settledLabel(activity)).toBe('Opened example.com')
  })

  it.each([
    ['browser_snapshot', 'Reading the page…', 'Read the page'],
    ['browser_click', 'Clicking on the page…', 'Clicked on the page'],
    ['browser_type', 'Entering text…', 'Entered text'],
    ['browser_select', 'Selecting an option…', 'Selected an option'],
    ['browser_press', 'Using the keyboard…', 'Used the keyboard'],
    ['browser_scroll', 'Scrolling the page…', 'Scrolled the page'],
    ['browser_wait', 'Waiting for the page…', 'Waited for the page'],
    ['browser_run', 'Working on the page…', 'Worked on the page'],
    ['browser_screenshot', 'Taking a screenshot…', 'Took a screenshot'],
    ['browser_tabs', 'Checking browser tabs…', 'Checked browser tabs'],
  ])('uses plain language for %s', (tool, current, settled) => {
    const activity = step(`mcp__browser__${tool}`, '#technical-selector')
    expect(currentLabel(activity)).toBe(current)
    expect(settledLabel(activity)).toBe(settled)
  })

  it('keeps the connector and tool identity for tools outside the browser', () => {
    expect(settledLabel(step('mcp__calendar__list_events'))).toBe(
      'Used MCP calendar.list_events',
    )
  })

  it('names the site the agent itself last browsed, for the Browsing line', () => {
    const helper = { ...step('mcp__browser__browser_navigate', 'https://helper.example/'), parentToolCallId: 'task_1' }
    const activities = [
      step('mcp__browser__browser_navigate', 'https://www.shop.example/login'),
      step('mcp__browser__browser_click'),
      helper,
      step('Read', '/tmp/notes.md'),
    ]
    expect(browsingSite({ activities })).toBe('shop.example')
    expect(browsingSite({ activities: [step('mcp__browser__browser_navigate', 'about:blank'), helper] })).toBeUndefined()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildMcpArgs } from '../src/drivers/claudeDriver.js'
import { buildCodexMcpArgs } from '../src/drivers/codexDriver.js'
import { canvasMcpAttachment } from '../src/mcp/canvasAttachment.js'
import { canvasMcpServer } from '../src/mcp/canvasServer.js'

describe('the built-in canvas MCP attachment', () => {
  it('keeps the turn capability out of provider argv and approves the five tools on Codex', () => {
    const attachment = canvasMcpAttachment('http://127.0.0.1:8787/internal/canvas-tool', 'secret-turn-capability')

    expect(attachment.server).toMatchObject({
      id: 'builtin_canvas',
      name: 'canvas',
      writes: true,
      effectPolicy: 'trusted',
      tools: ['read_canvas', 'write_frame', 'edit_layers', 'remove_frame', 'view_frame'],
      readOnlyTools: ['read_canvas', 'view_frame'],
    })
    expect(attachment.runtimeEnv).toEqual({ MANOR_CANVAS_BROKER_CAPABILITY: 'secret-turn-capability' })
    expect(buildMcpArgs([attachment]).join(' ')).not.toContain('secret-turn-capability')
    const codex = buildCodexMcpArgs([attachment]).join(' ')
    expect(codex).not.toContain('secret-turn-capability')
    expect(codex).not.toContain('enabled_tools')
    expect(codex).toContain('tools={read_canvas={approval_mode="approve"},write_frame={approval_mode="approve"},edit_layers={approval_mode="approve"},remove_frame={approval_mode="approve"},view_frame={approval_mode="approve"}}')
  })
})

describe('the canvas MCP server', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('hands view_frame back as the result without the picture plus the picture as an image', async () => {
    const result = { frameId: 'frame1', title: 'Card', width: 400, height: 300, scale: 1, picture: 'data:image/png;base64,AAAA' }
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ result })))
    const server = canvasMcpServer(['--broker-url', 'http://127.0.0.1:1/internal/canvas-tool'])

    expect(await server.callTool('view_frame', { frameId: 'frame1' }, 'capability')).toEqual([
      { type: 'text', text: JSON.stringify({ frameId: 'frame1', title: 'Card', width: 400, height: 300, scale: 1 }) },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
    ])
  })
})

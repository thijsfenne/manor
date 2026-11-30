import { CANVAS_LIMITS } from '@manor/canvas'
import { imageContent, isRecord, option, type JsonRecord, type McpToolServer } from './stdio.js'
import { CANVAS_TOOL_NAMES, type CanvasToolName } from '../canvasTool.js'

/**
 * Every driver sends the tool text on every turn, so each rule is said once, on the tool
 * where it changes what the model does.
 */
const VIEW = 'The user sees the frames in the Canvas panel; look at yours with view_frame before you call a design done.'
const FRAME_RULES = [
  'A frame is static HTML with inline styles only: no scripts, no style blocks, no external pictures or fonts.',
  'Use the canvas when the user will keep shaping a layout with you; when the result is finished, deliver it as a file.',
].join(' ')

const tools = [
  {
    name: 'read_canvas',
    description:
      `List the frames on this conversation's canvas, or read one frame as an outline of its layers with their ids. Read the outline before editing, the ids come from there. Give a layerId to read that part in full.`,
    inputSchema: {
      type: 'object',
      properties: {
        frameId: { type: 'string', description: 'The frame to read; omit to list the frames.' },
        layerId: { type: 'string', description: 'Read only this layer and what it holds, in full. Needs frameId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'write_frame',
    description:
      `Draw a frame from HTML, or replace a frame's content, title and size by giving its frameId. Replacing gives every layer a new id, so read the outline again before editing; for small changes use edit_layers. The result lists what the canvas left out. ${FRAME_RULES} ${VIEW}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the frame, at most 80 characters.' },
        width: { type: 'integer', minimum: 1, maximum: 8000, description: 'Frame width in pixels.' },
        height: { type: 'integer', minimum: 1, maximum: 8000, description: 'Frame height in pixels.' },
        html: { type: 'string', description: `The frame as HTML with inline styles, at most ${CANVAS_LIMITS.sourceBytes} characters. The body's style is the frame's own style.` },
        frameId: { type: 'string', description: 'An existing frame to replace; omit to draw a new one.' },
      },
      required: ['title', 'width', 'height', 'html'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_layers',
    description:
      `Change layers of one frame in place, keeping their ids: set the text of a text layer, set or remove style properties of an element (null removes one), or remove a layer with everything inside it. The edits apply in order and all or nothing.`,
    inputSchema: {
      type: 'object',
      properties: {
        frameId: { type: 'string', description: 'The frame to edit.' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: {
            type: 'object',
            description: 'One layer change with exactly one of text, style and remove.',
            properties: {
              layerId: { type: 'string', description: 'The id from the outline.' },
              text: { type: 'string', description: 'The new text of a text layer.' },
              style: { type: 'object', additionalProperties: { anyOf: [{ type: 'string' }, { type: 'null' }] }, description: 'CSS properties to set; null removes one.' },
              remove: { type: 'boolean', enum: [true], description: 'Remove the layer and what it holds.' },
            },
            required: ['layerId'],
            additionalProperties: false,
          },
        },
      },
      required: ['frameId', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_frame',
    description: 'Remove a frame from this conversation\'s canvas.',
    inputSchema: {
      type: 'object',
      properties: { frameId: { type: 'string', description: 'The frame to remove.' } },
      required: ['frameId'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_frame',
    description: 'See a frame as a picture, the way the user sees it. Needs an open Manor window.',
    inputSchema: {
      type: 'object',
      properties: { frameId: { type: 'string', description: 'The frame to look at.' } },
      required: ['frameId'],
      additionalProperties: false,
    },
  },
] as const

const toolNames = new Set<string>(CANVAS_TOOL_NAMES)

async function callBroker(
  brokerUrl: string,
  capability: string,
  tool: CanvasToolName,
  arguments_: JsonRecord,
): Promise<unknown> {
  const response = await fetch(brokerUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-manor-canvas-capability': capability,
    },
    body: JSON.stringify({ tool, arguments: arguments_ }),
    signal: AbortSignal.timeout(15_000),
  })
  const payload: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string'
      ? payload.error
      : `Canvas broker returned HTTP ${response.status}.`
    throw new Error(message)
  }
  return isRecord(payload) ? payload.result : undefined
}

export function canvasMcpServer(argv: readonly string[]): McpToolServer {
  const brokerUrl = option('--broker-url', argv)
  return {
    name: 'manor-canvas',
    tools,
    failureMessage: 'The canvas action failed.',
    instructions: [
      'The canvas holds static design frames that belong to the current conversation.',
      FRAME_RULES,
      'Read the outline for layer ids before editing.',
      VIEW,
    ].join(' '),
    async callTool(rawName, arguments_, capability) {
      const name = typeof rawName === 'string' ? rawName : ''
      if (!toolNames.has(name)) throw new Error(`Unknown canvas tool ${name}.`)
      const result = await callBroker(brokerUrl, capability, name as CanvasToolName, arguments_)
      return name === 'view_frame' ? imageContent(result, 'picture') : [{ type: 'text', text: JSON.stringify(result) }]
    },
  }
}

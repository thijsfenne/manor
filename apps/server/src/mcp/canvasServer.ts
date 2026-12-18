import { CANVAS_LIMITS } from '@manor/canvas'
import { imageContent, option, type JsonRecord, type McpToolServer } from './stdio.js'
import { CANVAS_TOOL_NAMES, type CanvasToolName } from '../canvasTool.js'
import { isRecord } from '../isRecord.js'

/**
 * Every driver sends the tool text on every turn, so each rule is said once, on the tool
 * where it changes what the model does.
 */
const VIEW = 'The user sees the designs in the Design panel; look at yours with view_frame before you call a design done.'
const FRAME_RULES = [
  'A design is a file of one or more frames (screens) on one canvas. A frame is static HTML with inline styles only: no scripts, no style blocks, no external pictures or fonts.',
  'Use the canvas when the user will keep shaping a layout with you; when the result is finished, deliver it as a file.',
].join(' ')
const DESIGN_ID = { type: 'string', description: 'The design, from read_canvas.' } as const
const FRAME_ID = { type: 'string', description: 'The frame inside the design; may be omitted when the design holds one frame.' } as const

const tools = [
  {
    name: 'read_canvas',
    description:
      `With no arguments, list this conversation's designs and the folders. A design in a folder is open to you from any conversation. Give a folderId to list its designs, a designId to read every frame of a design as an outline of its layers with their ids, or a designId and frameId for one frame. Read the outline before editing, the ids come from there. Add a layerId to read that part in full.`,
    inputSchema: {
      type: 'object',
      properties: {
        folderId: { type: 'string', description: 'List the designs in this folder.' },
        designId: { type: 'string', description: 'The design to read.' },
        frameId: { type: 'string', description: 'Read only this frame. Needs designId.' },
        layerId: { type: 'string', description: 'Read only this layer and what it holds, in full. Needs frameId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'write_frame',
    description:
      `Draw a frame from HTML. Without designId it makes a new design that holds this frame; with a designId it adds the frame beside the others, or with a frameId replaces that frame's content, title and size where it stands. Replacing gives every layer a new id, so read the outline again before editing; for small changes use edit_layers. The result lists what the canvas left out. ${FRAME_RULES} ${VIEW}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short name of the frame, at most 80 characters.' },
        width: { type: 'integer', minimum: 1, maximum: 8000, description: 'Frame width in pixels.' },
        height: { type: 'integer', minimum: 1, maximum: 8000, description: 'Frame height in pixels.' },
        html: { type: 'string', description: `The frame as HTML with inline styles, at most ${CANVAS_LIMITS.sourceBytes} characters. The body's style is the frame's own style.` },
        designId: { type: 'string', description: 'The design to add the frame to; omit to make a new design.' },
        frameId: { type: 'string', description: 'An existing frame of the design to replace. Needs designId.' },
        x: { type: 'integer', description: 'Where the frame sits on the design canvas; omit to place it beside the others.' },
        y: { type: 'integer', description: 'Where the frame sits on the design canvas; omit to place it beside the others.' },
        design: { type: 'string', description: 'Name of a new design, at most 80 characters; defaults to the frame title.' },
        folderId: { type: 'string', description: "Folder of a new design; defaults to this conversation's project folder." },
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
        designId: DESIGN_ID,
        frameId: FRAME_ID,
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
      required: ['designId', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: 'remove_frame',
    description: 'Remove one frame from a design, or the whole design when no frameId is given or it is the last frame.',
    inputSchema: {
      type: 'object',
      properties: { designId: DESIGN_ID, frameId: { type: 'string', description: 'The frame to remove; omit to remove the design.' } },
      required: ['designId'],
      additionalProperties: false,
    },
  },
  {
    name: 'view_frame',
    description: 'See one frame of a design as a picture, the way the user sees it. Needs an open Manor window.',
    inputSchema: {
      type: 'object',
      properties: { designId: DESIGN_ID, frameId: FRAME_ID },
      required: ['designId'],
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
      'The canvas holds designs: this conversation\'s own, and every design in a folder.',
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

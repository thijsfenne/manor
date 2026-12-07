/**
 * The glow behind the new-session stage: soft light from the top edge, drawn as a field
 * of dots. Where the light is stronger more dots are on, chosen against an 8×8 Bayer
 * matrix, so it reads as a gradient without ever being one. WebGL, because the field
 * moves: one small shader costs far less than walking every dot in JavaScript.
 */

const VERTEX = `
attribute vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }
`

const FRAGMENT = `
precision highp float;
uniform vec2 size;    // the canvas in CSS pixels
uniform float ratio;  // device pixels per CSS pixel
uniform float time;   // seconds
uniform vec3 tint;
uniform float strength;

const float CELL = 2.0;   // CSS pixels from one dot to the next

float hash(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y);
}

float bayer2(vec2 p) { p = floor(p); return fract(p.x * 0.5 + p.y * p.y * 0.75); }
float bayer4(vec2 p) { return bayer2(p * 0.5) * 0.25 + bayer2(p); }
float bayer8(vec2 p) { return bayer4(p * 0.5) * 0.25 + bayer2(p); }

float blob(vec2 p, vec2 at, float radius) {
  vec2 d = (p - at * size) / (radius * length(size));
  return exp(-dot(d, d));
}

// How strong the light is at a point, 0 to 1.
float light(vec2 p) {
  vec2 at = p / size;
  float glow = 0.75 * blob(p, vec2(0.16, -0.05), 0.3)
             + 0.3 * blob(p, vec2(0.52, -0.1), 0.25)
             + 1.0 * blob(p, vec2(0.86, 0.0), 0.28);
  // Drifting patches break the glow up, tilted so they never line up with the dots.
  vec2 q = mat2(0.825, 0.565, -0.565, 0.825) * p;
  float cloud = 0.65 * noise(q / 240.0 + time * vec2(0.04, -0.025))
              + 0.35 * noise(q / 95.0 + time * vec2(-0.07, 0.035));
  return min(glow, 1.0) * mix(0.15, 1.0, smoothstep(0.22, 0.8, cloud)) * (1.0 - smoothstep(0.0, 1.0, at.y));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x / ratio, size.y - gl_FragCoord.y / ratio);
  vec2 cell = floor(p / CELL);
  vec2 centre = (cell + 0.5) * CELL;
  float level = light(centre);
  float threshold = bayer8(cell) + 1.0 / 128.0;
  // A dot also dims with its light, down to nothing: the last sparse ones would draw a grid.
  float spot = step(threshold, level * 0.65) * smoothstep(0.0, 0.75, level)
             * (1.0 - smoothstep(0.7, 1.1, distance(p, centre)));
  // A wash between the dots, jittered by the same matrix so 8-bit steps never show as bands.
  float wash = light(p) * 0.14 + (threshold - 0.5) / 255.0;
  float alpha = clamp(max(spot * 0.8, wash), 0.0, 1.0) * strength;
  gl_FragColor = vec4(tint * alpha, alpha);
}
`

export interface DitherGlow {
  /** Draws the field as it stands at `seconds`, at the canvas's present size. */
  draw(seconds: number): void
  /** Gives the context back; the canvas cannot be drawn on again. */
  dispose(): void
}

const channels = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}

/** Null where WebGL is missing or refuses, which leaves the stage its plain background. */
export function createDitherGlow(canvas: HTMLCanvasElement, tint: string, strength: number): DitherGlow | null {
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, powerPreference: 'low-power' })
  const program = gl?.createProgram()
  if (!gl || !program) return null
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)
    if (shader === null) return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.bindAttribLocation(program, 0, 'corner')
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)

  // One triangle that covers the canvas.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.uniform3f(gl.getUniformLocation(program, 'tint'), ...channels(tint))
  gl.uniform1f(gl.getUniformLocation(program, 'strength'), strength)
  const size = gl.getUniformLocation(program, 'size')
  const ratio = gl.getUniformLocation(program, 'ratio')
  const time = gl.getUniformLocation(program, 'time')

  return {
    draw(seconds) {
      const scale = window.devicePixelRatio
      const width = Math.round(canvas.clientWidth * scale)
      const height = Math.round(canvas.clientHeight * scale)
      if (width === 0 || height === 0) return
      // Setting either one clears the canvas, so only a real resize may.
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      gl.viewport(0, 0, width, height)
      gl.uniform2f(size, width / scale, height / scale)
      gl.uniform1f(ratio, scale)
      gl.uniform1f(time, seconds)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    // A page may hold only so many contexts, and a dropped canvas keeps its own until collected.
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

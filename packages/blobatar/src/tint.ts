/**
 * Writes a texture's palette in a head's own colours.
 *
 * A baked texture is a picture of sixteen heights with the palette left out (see
 * `scripts/bake-textures.mjs`). Filling it in costs 88 bytes of arithmetic, so every head
 * wears the same few kilobytes in its own colours, with no filter and no blend mode.
 */
import type { Texture } from "./textures";

const HEIGHTS = 16;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const word = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** One PNG chunk: its length, its name, its bytes and their checksum. */
function chunk(name: string, bytes: number[]) {
  const named = [...[...name].map((c) => c.charCodeAt(0)), ...bytes];
  const crc = named.reduce((c, byte) => CRC[(c ^ byte) & 255]! ^ (c >>> 8), 0xffffffff);
  return [...word(bytes.length), ...named, ...word((crc ^ 0xffffffff) >>> 0)];
}

/** Whole groups of three only, which is what the gap in a texture is. */
function encode(bytes: number[]) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    for (const shift of [18, 12, 6, 0]) out += BASE64[(n >> shift) & 63];
  }
  return out;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** What the two ends of a texture are drawn in, and how strongly; the middle is clear. */
export interface Dye {
  shade: string;
  light: string;
  /** Opacity of the deepest shade and of the brightest light. */
  shadeAt: number;
  lightAt: number;
}

const KEPT = 64;
const dyed = new Map<Texture, Map<string, string>>();

/** The texture as a data URI in these colours. The latest ones are kept, because a list draws the same few again and again. */
export function tint(texture: Texture, { shade, light, shadeAt, lightAt }: Dye): string {
  const known = dyed.get(texture) ?? new Map<string, string>();
  dyed.set(texture, known);
  const key = `${shade} ${light} ${shadeAt} ${lightAt}`;
  const hit = known.get(key);
  if (hit !== undefined) return hit;
  const heights = Array.from({ length: HEIGHTS }, (_, i) => (2 * i) / (HEIGHTS - 1) - 1);
  const palette = chunk("PLTE", heights.flatMap((v) => rgb(v < 0 ? shade : light)));
  const alphas = chunk("tRNS", heights.map((v) => Math.round(255 * Math.min(1, v < 0 ? -v * shadeAt : v * lightAt))));
  // The two zeros start the length of what follows, which completes the last group.
  const uri = `data:image/png;base64,${texture.before}${encode([...palette, ...alphas, 0, 0])}${texture.after}`;
  if (known.size >= KEPT) known.delete(known.keys().next().value!);
  known.set(key, uri);
  return uri;
}

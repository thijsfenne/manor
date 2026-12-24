/**
 * Manor's finishes over the flat head: clay, fluffy and glass.
 *
 * Opt-in through `shading`, so the default output stays exactly what it was. A finish is
 * a list of layers (`finishOf`), and the string renderer (`dress`) and the phone draw the
 * same list, so a number is stated here once.
 *
 * Every layer is something a browser and react-native-svg draw the same way, and none of
 * it is a filter: a full box, the head's own parts, a path along its outline, or a baked
 * texture. What lies over the head sits inside one clip of all its parts, so a head built
 * from several is shaded as one silhouette with no seams. Nothing is drawn outside the
 * slot and there is no shadow on the ground.
 *
 * A soft edge is made without a blur by `ladder`: the edge colour is laid over the whole
 * head, and the head is drawn again on top a few times, each a step smaller and nearer
 * the light.
 *
 * All colours are the head's own, moved in OKLCh, because black and white over a saturated
 * head dull it. A still face has them written into its markup. An animated one reads them
 * from custom properties beside `--mo-head`, which the adapter sets (`toneVars`), so the
 * markup under the root does not vary with the expression. The texture is the exception:
 * it is a picture, so on an animated face it keeps the resting colours under a tinting pose.
 *
 * Three optical sizes: all of it on a large face, fewer steps, coarser hairs and a smaller
 * texture on a list face (`MID`), and on a small one (`SMALL`) only what survives at a pixel.
 */
import { fromHex, toHex } from "./color";
import { HAIR_REACH, edgePath, type Edge, type Part } from "./outline";
import { COAT, COAT_LIST, WORKED, WORKED_LIST, type Texture } from "./textures";
import { tint } from "./tint";

export type Shading = "clay" | "fluffy" | "glass";

/** At this size and under, a face wears the least a finish can be told by, and its eyes are drawn larger. */
export const SMALL = 28;
/** At this size and under, a face is on a list. */
export const MID = 40;

/** The eyes at `SMALL`: grown about their own centres, spread about the pair's. */
export const SMALL_EYES = { grow: 1.34, spread: 1.16 } as const;

// ── Colours ─────────────────────────────────────────────────────────────────────────────

const WHITE = "#ffffff";

/** A finish's colours by name: `head`, `white`, and what the finish makes of the head. */
export type Tones = Readonly<Record<string, string>>;

/** What a head's lightness asks of a finish. It sets opacities, which may not move with an expression. */
export interface Depth {
  /** A dark head, whose light is raised because there is little to darken. */
  dark: boolean;
  /** A head near white, whose shade has to be strong enough to see. */
  pale: boolean;
}

export const depthOf = (head: string): Depth => {
  const { l } = fromHex(head);
  return { dark: l < 0.45, pale: l > 0.9 };
};

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

/** The head with its lightness moved by `light` and its colour multiplied by `colour`. */
const relit = (head: string, light: number, colour: number) => {
  const o = fromHex(head);
  return toHex({ l: clamp(o.l + light, 0.04, 0.985), c: o.c * colour, h: o.h });
};

/** Moves a hue toward a target along the short arc, by at most `by` degrees. */
const toward = (h: number, target: number, by: number) => {
  const d = ((target - h + 540) % 360) - 180;
  return (h + clamp(d, -by, by) + 360) % 360;
};

/** Light leans to yellow and shade to violet, the way daylight does on a matte thing. */
const leant = (head: string, light: number, colour: number, target: number, by: number) => {
  const o = fromHex(head);
  return toHex({ l: clamp(o.l + light, 0.05, 0.98), c: Math.max(0, o.c + colour), h: toward(o.h, target, by) });
};

const mix = (a: string, b: string, t: number) => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const to = rgb(b);
  return "#" + rgb(a).map((v, i) => Math.round(v + (to[i]! - v) * t).toString(16).padStart(2, "0")).join("");
};

const shadeOf = (head: string) => leant(head, -0.26, 0.01, 285, 24);

const TONES: Record<Shading, (head: string, depth: Depth) => Tones> = {
  clay: (head, { dark, pale }) => {
    const hi = dark ? relit(head, 0.2, 0.9) : pale ? relit(head, 0.05, 0.9) : leant(head, 0.1, -0.01, 95, 14);
    const deep = pale ? relit(head, -0.2, 1.6) : shadeOf(head);
    return {
      hi,
      lo: pale ? relit(head, -0.12, 1.4) : leant(head, -0.13, 0.02, 285, 18),
      deep,
      /** The thin line of light that closes the shaded edge. */
      rim: mix(deep, hi, dark ? 0.55 : 0.4),
      gloss: mix(hi, WHITE, 0.55),
    };
  },
  fluffy: (head, { dark, pale }) => {
    const deep = pale ? relit(head, -0.17, 1.7) : dark ? relit(head, -0.13, 1.06) : mix(relit(head, -0.19, 1.08), shadeOf(head), 0.5);
    return {
      tip: relit(head, dark ? 0.26 : pale ? 0.05 : 0.12, dark ? 1 : 0.92),
      deep,
      /** The two passes of hairs, each from where the light falls to where it does not. */
      fringe: relit(head, dark ? 0.1 : 0.05, 0.98),
      fringeLow: mix(head, deep, 0.55),
      tipLow: mix(head, deep, 0.15),
    };
  },
  glass: (head, { dark, pale }) => {
    const lit = relit(head, dark ? 0.3 : pale ? 0.05 : 0.13, dark ? 1.5 : 1.12);
    const deep = relit(head, pale ? -0.2 : dark ? -0.1 : -0.2, pale ? 2 : 1.1);
    return { lit, deep, top: mix(head, deep, 0.5), low: mix(head, lit, 0.7) };
  },
};

/** A finish's colours on this head. */
export const tonesOf = (shading: Shading, head: string): Tones => ({ head, white: WHITE, ...TONES[shading](head, depthOf(head)) });

const variable = (tone: string) => (tone === "head" ? "--mo-head" : `--mo-tone-${tone.toLowerCase()}`);

/** The colours as the custom properties an animated face reads them from. `--mo-head` is the adapter's own. */
export const toneVars = (shading: Shading, head: string) =>
  Object.fromEntries(Object.entries(TONES[shading](head, depthOf(head))).map(([tone, hex]) => [variable(tone), hex]));

/** Whether an eye in this ink wears the sheen: dark ink only, since white on light ink is nothing. */
export const sheenInk = (eye: string) => fromHex(eye).l < 0.5;

// ── Layers ──────────────────────────────────────────────────────────────────────────────

/** A gradient stop: offset, tone and opacity. */
export type Stop = readonly [offset: number, tone: string, opacity: number];

/** A gradient in user space: along a line, or an ellipse about a centre, turned by `turn` degrees. */
export type Glow = { stops: readonly Stop[] } & (
  | { line: readonly [x1: number, y1: number, x2: number, y2: number] }
  | { at: readonly [cx: number, cy: number]; radii: readonly [rx: number, ry: number]; turn?: number }
);

export interface Layer {
  /** The whole slot, the head's parts, the line of its outline, a path along it, or a texture over the slot. */
  draw: "box" | "parts" | "line" | "texture" | Exclude<Edge, "line">;
  /** What it is drawn in: a tone, or a gradient by its name. A line is stroked with it, a texture has its own. */
  tone?: string;
  glow?: string;
  /** The width of a line. */
  width?: number;
  opacity?: number;
  /** Parts drawn at `scale` from the slot's corner, then moved. */
  move?: { x: number; y: number; scale: number };
}

/** A layer under an eye: the eye's own shape, `grow` wider all round and moved. */
export interface EyeLayer {
  grow: number;
  dx: number;
  dy: number;
  tone: string;
  opacity: number;
}

export interface Finish {
  glows: Readonly<Record<string, Glow>>;
  /** Drawn ahead of the head's fill, which hides their inner ends. */
  under: readonly Layer[];
  /** The furthest any of it stands off the outline, which a move has to leave room for. */
  reach: number;
  /** Drawn over the head, inside its clip. */
  over: readonly Layer[];
  texture?: string;
  /** Drawn under each eye. */
  socket: readonly EyeLayer[];
  /** Whether a dark eye wears `SHEEN`. */
  sheen: boolean;
}

/** The soft light inside a dark eye, in the eye's own box. Centred, so it never points a gaze the way a catchlight would. */
export const SHEEN = { cx: 0.5, cy: 0.28, r: 0.5, opacity: 0.34 } as const;

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The head again in `steps`, down to `scale` and moved toward the light. Step `k` of `n`
 * covers `1 / (n - k)` of what is left, so what lies under it falls off evenly from the edge.
 */
const ladder = (steps: number, scale: number, dx: number, dy: number): Layer[] =>
  Array.from({ length: steps }, (_, k) => {
    const share = (k + 1) / steps;
    const s = 1 - (1 - scale) * share;
    return {
      draw: "parts",
      tone: "head",
      opacity: r2(1 / (steps - k)),
      move: { x: r2(50 * (1 - s) + dx * share), y: r2(50 * (1 - s) + dy * share), scale: Math.round(s * 1000) / 1000 },
    };
  });

/** Light from the top left fading out by 0.45 of the radius, then shade toward the far edge. */
const light = (at: readonly [number, number], r: number, hi: Stop, lo: Stop): Glow => ({
  at,
  radii: [r, r],
  stops: [hi, [0.45, hi[1], 0], [0.45, lo[1], 0], lo],
});

/** From the lit side of the head to the far one. */
const fall = (from: string, to: string): Glow => ({ line: [38, 14, 62, 90], stops: [[0.25, from, 1], [1, to, 1]] });

interface Size {
  small: boolean;
  mid: boolean;
}

/** Matte and a little worked by hand: a soft form shade, a thin lit line on the far edge, eyes pressed in. */
function clay(tones: Tones, { dark }: Depth, { small, mid }: Size): Finish {
  return {
    glows: {
      light: light([35, 26], 70, [0, "hi", 1], [1, "lo", 0.95]),
      ...(small ? {} : { gloss: { at: [36, 27], radii: [24, 14], turn: -20, stops: [[0, "gloss", dark ? 0.34 : 0.42], [1, "hi", 0]] } as Glow }),
    },
    under: [],
    reach: 0,
    over: [
      { draw: "box", tone: "rim", opacity: small ? 0.4 : 0.75 },
      ...(small ? [] : [{ draw: "parts", tone: "deep", opacity: 0.66, move: { x: 0.35, y: 0.1, scale: 0.982 } } as Layer]),
      ...ladder(small ? 2 : mid ? 3 : 6, 0.95, -3.6, -5),
      { draw: "box", glow: "light" },
      ...(small ? [] : [{ draw: "box", glow: "gloss" }, { draw: "texture" }] as Layer[]),
    ],
    ...(small ? {} : { texture: tint(mid ? WORKED_LIST : WORKED, { shade: tones.deep!, light: tones.hi!, shadeAt: 0.42, lightAt: 0.5 }) }),
    // The lit lower lip and the dark upper wall of the hole each eye is pressed into.
    socket: small ? [] : [
      { grow: 0.5, dx: 0.4, dy: 0.8, tone: "hi", opacity: 0.7 },
      { grow: 0.5, dx: -0.3, dy: -0.45, tone: "deep", opacity: 0.5 },
    ],
    sheen: !small,
  };
}

/** A teddy bear's coat: long soft strands from the crown, hairs that break the outline, eyes set into the pile. */
function fluffy(tones: Tones, { dark }: Depth, { small, mid }: Size): Finish {
  return {
    glows: {
      light: light([36, 14], 84, [0, "tip", 0.5], [1, "deep", 1]),
      fringe: fall("fringe", "fringeLow"),
      ...(small ? {} : { tips: fall("tip", "tipLow") }),
    },
    under: small
      ? [{ draw: "tufts", glow: "fringe" }]
      : [{ draw: mid ? "fringeMid" : "fringe", glow: "fringe" }, { draw: mid ? "tipsMid" : "tips", glow: "tips" }],
    reach: HAIR_REACH,
    over: [
      { draw: "box", tone: "tip", opacity: 0.5 },
      ...ladder(small ? 2 : mid ? 3 : 5, 0.84, -1.6, -2.4),
      { draw: "box", glow: "light" },
      { draw: "texture", ...(small ? { opacity: 0.55 } : {}) },
    ],
    texture: tint(small || mid ? COAT_LIST : COAT, { shade: tones.deep!, light: tones.tip!, shadeAt: dark ? 0.72 : 0.58, lightAt: 0.72 }),
    socket: small ? [] : [
      { grow: 1.3, dx: 0, dy: 0.3, tone: "deep", opacity: 0.28 },
      { grow: 0.6, dx: 0, dy: 0, tone: "deep", opacity: 0.45 },
    ],
    sheen: !small,
  };
}

/**
 * Solid coloured glass. It is lit the other way round from clay: light enters at the top
 * left, crosses the body and gathers low on the far side, so the lit side is the deep one.
 * The highlights stay on the edge, clear of the eyes wherever a move takes them.
 */
function glass(_: Tones, { dark }: Depth, { small, mid }: Size): Finish {
  // One line stroked wider and fainter each time, of which the clip keeps the inner half.
  const steps = small ? 2 : mid ? 4 : 9;
  const deepest = small ? 10 : 22;
  const depth = Array.from({ length: steps }, (_, i): Layer => ({
    draw: "line",
    glow: "edge",
    width: Math.round(deepest * ((i + 1) / steps) ** 1.25 * 10) / 10,
    opacity: r2(small ? 0.28 : 0.78 * (mid ? 0.2 + 0.25 * (1 - i / steps) : 0.07 + 0.17 * (1 - i / steps))),
  })).reverse();
  const shine = dark ? 0.71 : 0.95;
  return {
    glows: {
      body: { line: [28, 10, 68, 92], stops: [[0, "top", 1], [0.55, "head", 1], [1, "low", 1]] },
      edge: { line: [20, 10, 76, 92], stops: [[0, "deep", 1], [1, "deep", 0.4]] },
      gather: { at: [60, 82], radii: [42, 27], turn: -18, stops: [[0, "lit", 0.95], [0.5, "lit", 0.43], [1, "lit", 0]] },
    },
    under: [],
    reach: 0,
    over: [
      { draw: "box", glow: "body" },
      { draw: "box", glow: "gather" },
      ...depth,
      { draw: small ? "glintSmall" : "glint", tone: "white", opacity: shine },
      ...(small ? [] : [
        { draw: "echo", tone: "white", opacity: r2(shine * 0.6) },
        { draw: "line", tone: "white", width: 1.1, opacity: dark ? 0.28 : 0.36 },
      ] as Layer[]),
    ],
    socket: small ? [] : [{ grow: 0.5, dx: 0.3, dy: 0.7, tone: "lit", opacity: 0.75 }],
    sheen: false,
  };
}

const FINISHES = { clay, fluffy, glass };

/** What a head of these colours wears at this size. `tones` colour the texture alone; the layers name theirs. */
export const finishOf = (shading: Shading, tones: Tones, depth: Depth, size?: number): Finish =>
  FINISHES[shading](tones, depth, {
    small: size !== undefined && size <= SMALL,
    mid: size !== undefined && size > SMALL && size <= MID,
  });

// ── The string renderer ─────────────────────────────────────────────────────────────────

/** One finish, as the renderer asks for it: `id` prefixes everything it defines. */
export interface Dress {
  id: string;
  shading: Shading;
  size?: number;
}

/**
 * A finish around one head as markup, in the places it goes.
 *
 * `shapes` is the markup of the same parts, unfilled. `defs` holds them twice, as the clip
 * and as the template every layer that repeats the head uses, both marked `data-parts`. A
 * path along the outline is marked `data-edge` with its name, and `under` carries `data-reach`. That is how the busy morph
 * finds everything that has to follow the outline.
 *
 * `under` and `over` belong inside the head's own group, on either side of its parts: the
 * busy melt scales that group as one. They are groups, never bare paths, so the parts are
 * still that group's only paths. `live` is an animated face, which reads its colours from
 * custom properties.
 */
export function dress({ id, shading, size }: Dress, head: string, parts: readonly Part[], shapes: string, live: boolean) {
  const tones = tonesOf(shading, head);
  const finish = finishOf(shading, tones, depthOf(head), size);
  const paint = (property: string, tone: string) =>
    live && tone !== "white" ? `style="${property}:var(${variable(tone)})"` : `${property}="${tones[tone]}"`;
  const ink = (property: string, { tone, glow }: Pick<Layer, "tone" | "glow">) =>
    glow === undefined ? paint(property, tone!) : `${property}="url(#${id}${glow})"`;
  const gradient = ([name, glow]: [string, Glow]) => {
    const kind = "line" in glow ? "linearGradient" : "radialGradient";
    const place = "line" in glow
      ? glow.line.map((v, i) => `${["x1", "y1", "x2", "y2"][i]}="${v}"`).join(" ")
      : `cx="0" cy="0" r="1" gradientTransform="${placed(glow)}"`;
    return `<${kind} id="${id}${name}" gradientUnits="userSpaceOnUse" ${place}>` +
      glow.stops.map(([offset, tone, opacity]) => `<stop offset="${offset}" ${paint("stop-color", tone)}${opacity === 1 ? "" : ` stop-opacity="${opacity}"`}/>`).join("") +
      `</${kind}>`;
  };
  const layer = (each: Layer) => {
    const faint = each.opacity === undefined ? "" : ` opacity="${each.opacity}"`;
    if (each.draw === "box") return `<rect width="100" height="100" ${ink("fill", each)}${faint}/>`;
    if (each.draw === "texture") return `<image href="${finish.texture}" width="100" height="100" preserveAspectRatio="none"${faint}/>`;
    if (each.draw === "line") return `<use href="#${id}line" fill="none" ${ink("stroke", each)} stroke-width="${each.width}"${faint}/>`;
    if (each.draw === "parts") return `<use href="#${id}parts" ${ink("fill", each)}${faint}${each.move === undefined ? "" : ` transform="${moved(each.move)}"`}/>`;
    return `<path data-edge="${each.draw}" d="${edgePath(each.draw, parts)}" ${ink("fill", each)}${faint}/>`;
  };
  const all = [...finish.under, ...finish.over];
  return {
    finish,
    /** The colour of a layer under an eye, and the fill of its sheen. */
    paint,
    sheen: `url(#${id}sheen)`,
    defs:
      `<defs><clipPath id="${id}clip" data-parts="">${shapes}</clipPath>` +
      (all.some(({ draw }) => draw === "parts") ? `<g id="${id}parts" data-parts="">${shapes}</g>` : "") +
      (all.some(({ draw }) => draw === "line") ? `<path id="${id}line" data-edge="line" d="${edgePath("line", parts)}" stroke-linecap="round" stroke-linejoin="round"/>` : "") +
      Object.entries(finish.glows).map(gradient).join("") +
      (finish.sheen
        ? `<radialGradient id="${id}sheen" cx="${SHEEN.cx}" cy="${SHEEN.cy}" r="${SHEEN.r}"><stop offset="0" stop-color="${WHITE}" stop-opacity="${SHEEN.opacity}"/><stop offset="1" stop-color="${WHITE}" stop-opacity="0"/></radialGradient>`
        : "") +
      `</defs>`,
    under: finish.under.length === 0 ? "" : `<g data-reach="${finish.reach}">${finish.under.map(layer).join("")}</g>`,
    over: `<g clip-path="url(#${id}clip)">${finish.over.map(layer).join("")}</g>`,
  };
}

/** The transform that makes a unit circle at the origin this gradient's ellipse. */
export const placed = ({ at: [cx, cy], radii: [rx, ry], turn }: Extract<Glow, { at: unknown }>) =>
  `translate(${cx} ${cy})${turn === undefined ? "" : ` rotate(${turn})`} scale(${rx} ${ry})`;

export const moved = ({ x, y, scale }: NonNullable<Layer["move"]>) => `translate(${x} ${y}) scale(${scale})`;

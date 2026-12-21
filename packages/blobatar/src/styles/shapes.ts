/**
 * The private silhouette vocabulary.
 *
 * A shape is everything the layout needs to draw one silhouette and nothing
 * about when to draw it: how much of the frame its core body takes, how it
 * patches that body, what room it leaves the eyes, what it decorates with, and
 * which path primitive traces it. What it deliberately does *not* carry is its
 * threshold — how often it comes up is a property of the package major's band
 * table, not of the silhouette itself. See `blob.ts`.
 *
 * Shapes that are parameterizations of another share its implementation rather
 * than restating it: `round` and `boxy` are the default path at a different `n`, and
 * the lobed shapes are one function with different numbers. They share it by naming the same function (`path: spline`), never by spreading the parent
 * value — `{ ...round, core: 0.86 }` reads better and defeats tree-shaking
 * completely, measured at ~920 B for a single shape. See ADR-0007.
 *
 * The first ten are Blobatar 2's silhouettes, which a name can come out as. The
 * five after them are Manor's own and only ever chosen by name; see `blob.ts`.
 */
import { blobPath, polygon, stadium, superellipse, taper } from "../shape";
import type { Traits } from "../traits";

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface Body {
  cx: number; cy: number; rx: number; ry: number;
  n: number; rot: number; radii: number[];
  /** Polygon-only, set by the shapes that draw one. */
  sides?: number; round?: number;
}
export interface Ellipse { cx: number; cy: number; rx: number; ry: number }
/**
 * The region a silhouette gives its eyes. `seated` holds the pair at the height of its
 * centre, with no gaze up or down, for a silhouette with one right height for them.
 * They still glance sideways.
 */
export interface Face extends Ellipse { seated?: boolean }
export interface Deco {
  petals: { cx: number; cy: number; r: number }[];
  /** Extra outlines unioned with the core body, already traced. */
  extra: string[];
}

export interface Shape {
  name: string;
  /**
   * How much of the frame the core body takes. Set per silhouette so they all look
   * equally big beside each other, not so they measure the same: a circle fills more
   * of its box than a triangle and looks larger at the same width. The measure is the
   * ink's area and its bounding box, weighted three to two; `blobShapes.test` holds
   * every silhouette near the others on it. The eyes are sized from the body, so they
   * follow.
   */
  core: number;
  /** Patches the body before the face is measured. */
  body?(t: Traits, b: Body): void;
  /**
   * The region the eyes must fit inside. Omitted, it is the body itself —
   * which is what every silhouette that is convex around its own centre wants,
   * and half the roster is. It must not follow anything the name varies in the outline,
   * or two heads of one silhouette get different eyes.
   */
  face?(b: Body): Face;
  decorate?(t: Traits, b: Body, out: Deco): void;
  /**
   * The core path. Omitted, `superellipse`. It must hold the eyes: a working face
   * clips its moving eyes to this path alone.
   */
  path?(b: Body): string;
}

// ---------------------------------------------------------------------------
// The shared implementations.

const poly = (b: Body) => polygon(b as Body & { sides: number; round: number });
const spline = (b: Body) => blobPath(b.cx, b.cy, b.rx, b.ry, b.radii, b.rot);

const shrunk = (k: number) => (b: Body): Ellipse => ({
  cx: b.cx, cy: b.cy, rx: b.rx * k, ry: b.ry * k,
});
const polyFace = (b: Body): Ellipse => shrunk(0.84)(b);
const pill = (b: Body) => stadium(b.cx, b.cy, b.rx, b.ry);

// ---------------------------------------------------------------------------

/** A true circle, whatever proportion and squareness the traits ask of a body. */
export const round: Shape = {
  name: "round", core: 0.94,
  body: (_t, b) => { b.ry = b.rx; b.n = 2; },
};

/** The face is sized for the deepest dent a name can put in the outline, 0.16 of it. */
export const organic: Shape = {
  name: "organic", core: 0.89, path: spline, face: shrunk(0.84 * 0.95),
};

/** The default path, squared off and tilted. */
export const boxy: Shape = {
  name: "boxy", core: 0.83,
  body: (t, b) => {
    b.n = t.num("body.n", 3.4, 6);
    b.rot = t.num("body.rot", -20, 20);
  },
};

/** The face is sized for the flattest capsule a name can come out as. */
export const capsule: Shape = {
  name: "capsule", core: 1.1,
  body: (t, b) => { b.ry *= t.num("capsule.squat", 0.55, 0.68); },
  face: b => ({ cx: b.cx, cy: b.cy, rx: b.rx * 0.94, ry: b.rx * 0.55 }),
  path: pill,
};

export const nub: Shape = {
  name: "nub", core: 0.87,
  decorate: (t, b, out) => {
    const count = t.int("nub.n", 1, 2);
    for (let i = 0; i < count; i++) {
      const a = t.num(`nub.a${i}`, 0, 2 * Math.PI);
      out.petals.push({
        cx: b.cx + Math.cos(a) * b.rx * 0.88,
        cy: b.cy + Math.sin(a) * b.rx * 0.88,
        r: b.rx * t.num(`nub.r${i}`, 0.24, 0.4),
      });
    }
  },
};

/**
 * A flat-bottomed pill with three puffs on top, the eyes sitting low in the middle
 * of it. Manor's own drawing: the library's lobed blob read as a lump.
 */
export const cloud: Shape = {
  name: "cloud", core: 0.95,
  body: (_t, b) => { b.ry *= 0.66; b.cy += b.ry * 0.3; },
  face: b => ({ cx: b.cx, cy: b.cy - b.ry * 0.2, rx: b.rx * 0.7, ry: b.ry * 0.7 }),
  decorate: (_t, b, out) => {
    out.petals.push(
      { cx: b.cx - b.rx * 0.45, cy: b.cy - b.ry * 0.55, r: b.rx * 0.45 },
      { cx: b.cx + b.rx * 0.12, cy: b.cy - b.ry * 0.95, r: b.rx * 0.58 },
      { cx: b.cx + b.rx * 0.62, cy: b.cy - b.ry * 0.35, r: b.rx * 0.4 },
    );
  },
  path: pill,
};

/**
 * The one silhouette smaller than the others look: its point comes as close to the top of
 * the slot as a head turn, the phone's bob and the fluffy fringe allow.
 */
export const droplet: Shape = {
  name: "droplet", core: 0.78,
  // Shifted down by what the taper adds above, so the whole silhouette — head
  // and point together — sits centred in the frame rather than the head alone.
  // `n` is pinned to a true ellipse, which is the curve the taper is tangent to.
  body: (_t, b) => { b.cy += 0.22 * b.ry; b.n = 2; },
  face: b => ({ cx: b.cx, cy: b.cy + b.ry * 0.05, rx: b.rx * 0.88, ry: b.ry * 0.88 }),
  decorate: (t, b, out) => {
    out.extra.push(taper(b.cx, b.cy, b.rx, b.ry, t.num("droplet.tip", 1.4, 1.65)));
  },
};

export const hexagon: Shape = {
  name: "hexagon", core: 0.99, path: poly, face: polyFace,
  body: (t, b) => {
    b.sides = 6;
    b.rot = t.num("body.rot", -12, 12);
    b.round = t.num("poly.round", 0.24, 0.5);
  },
};

export const sun: Shape = {
  name: "sun", core: 0.8,
  decorate: (t, b, out) => {
    const count = t.int("sun.n", 6, 9);
    const dist = b.rx * t.num("sun.dist", 1.0, 1.08);
    const pr = b.rx * t.num("sun.r", 0.2, 0.26);
    const off = t.num("sun.rot", 0, 2 * Math.PI);
    for (let i = 0; i < count; i++) {
      const a = off + (2 * Math.PI * i) / count;
      out.petals.push({ cx: b.cx + Math.cos(a) * dist, cy: b.cy + Math.sin(a) * dist, r: pr });
    }
  },
};

/** How much of the triangle's body, which sizes its eyes, the outline fills. */
const DRAWN = 0.92 / 0.88;

/**
 * A triangle with two straight flanks and a flat base, its three corners eased in
 * early and then turned tightly, the way a squircle corner is, so the points stay
 * pointy without a hard edge. It reads as a triangle at a small size and stays
 * friendly. The eyes are seated a little over four tenths of the way down from the
 * apex, where it is wide enough to hold them.
 *
 * The eyes are sized from the body, so the body here is larger than the outline,
 * which is drawn at `DRAWN` of it: the eyes come out slightly smaller than the round
 * faces' rather than shrinking with the small triangle. The face region is wide and
 * tall enough to hold them at that size.
 *
 * The numbers are fitted to the outline of the drawing it follows, on a grid whose
 * widest point lies 38.1 from the centre, with a vertical unit of 1.08 of that, the
 * body's pinned proportion. The grid is then scaled to the body, so a squashed body
 * squashes the triangle like every other silhouette.
 */
export const triangle: Shape = {
  name: "triangle", core: 1,
  face: b => ({ cx: b.cx, cy: b.cy - b.ry * 0.1, rx: b.rx * 0.9, ry: b.ry * 0.6, seated: true }),
  path: ({ cx, cy, rx: wide, ry: tall }) => {
    const [rx, ry] = [wide * DRAWN, tall * DRAWN];
    const [half, base] = [46.58, 32.82];
    // Apex first, then clockwise. `cut` is how far a corner's curve starts back along
    // each edge, `pull` how far of that its handles reach toward the sharp vertex.
    const corners = [
      { x: 0, y: -47.63, cut: 29.97, pull: 0.586 },
      { x: half, y: base, cut: 26.1, pull: 0.683 },
      { x: -half, y: base, cut: 26.1, pull: 0.683 },
    ];
    const p = (x: number, y: number) => `${r2(cx + (x * rx) / 38.1)} ${r2(cy + (y * ry) / 41.15)}`;
    // The point `d` from `from` toward `to`.
    const toward = (from: { x: number; y: number }, to: { x: number; y: number }, d: number) => {
      const len = Math.hypot(to.x - from.x, to.y - from.y);
      return { x: from.x + ((to.x - from.x) / len) * d, y: from.y + ((to.y - from.y) / len) * d };
    };
    let d = "";
    corners.forEach((here, i) => {
      const start = toward(here, corners[(i + 2) % 3]!, here.cut);
      const end = toward(here, corners[(i + 1) % 3]!, here.cut);
      const [c1, c2] = [toward(start, here, here.cut * here.pull), toward(end, here, here.cut * here.pull)];
      d += `${i === 0 ? "M" : "L"}${p(start.x, start.y)}C${p(c1.x, c1.y)} ${p(c2.x, c2.y)} ${p(end.x, end.y)}`;
    });
    return d + "Z";
  },
};

// ---------------------------------------------------------------------------
// Manor's own, reached only by name. Every path is absolute M, L, C, Q, H and V,
// closed with Z: the commands the phone and the gesture fit read back out of the markup.

/**
 * `count` round lobes about a smaller core, drawn at `k` of the body. The eyes are
 * sized from the body and then fitted into `face`, so a small face shrinks them.
 * The face sits inside the core, which is what a working face clips its eyes to.
 */
const lobed = (name: string, core: number, count: number, k: number, dist: number, r: number, face: number): Shape => ({
  name, core, face: shrunk(face),
  path: b => superellipse({ ...b, rx: b.rx * k, ry: b.ry * k, n: 2 }),
  decorate: (_t, b, out) => {
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / count;
      out.petals.push({ cx: b.cx + Math.cos(a) * b.rx * dist, cy: b.cy + Math.sin(a) * b.rx * dist, r: b.rx * r });
    }
  },
});

/** Five round petals, one pointing up. */
export const flower: Shape = lobed("flower", 1.08, 5, 0.6, 0.59, 0.36, 0.6);

/** Six shallow puffs, a scalloped round. */
export const clover: Shape = lobed("clover", 1.06, 6, 0.76, 0.51, 0.42, 0.75);

/** A soft five-pointed star: the spline through alternating long and short radii. */
export const star: Shape = {
  name: "star", core: 1.06, face: shrunk(0.5),
  path: b => blobPath(b.cx, b.cy, b.rx, b.ry, [1, 0.66, 1, 0.66, 1, 0.66, 1, 0.66, 1, 0.66], -90),
};

export const heart: Shape = {
  name: "heart", core: 0.99,
  face: b => ({ cx: b.cx, cy: b.cy - b.ry * 0.12, rx: b.rx * 0.62, ry: b.ry * 0.5 }),
  path: ({ cx: x, cy: y, rx: w, ry: h }) => {
    const p = (dx: number, dy: number) => `${r2(x + w * dx)} ${r2(y + h * dy)}`;
    return `M${p(0, 0.95)}C${p(-0.35, 0.7)} ${p(-1.05, 0.25)} ${p(-1, -0.3)}` +
      `C${p(-0.95, -0.85)} ${p(-0.25, -1)} ${p(0, -0.5)}` +
      `C${p(0.25, -1)} ${p(0.95, -0.85)} ${p(1, -0.3)}` +
      `C${p(1.05, 0.25)} ${p(0.35, 0.7)} ${p(0, 0.95)}Z`;
  },
};

/** A dome over straight sides and a hem of three scallops. */
export const ghost: Shape = {
  name: "ghost", core: 0.97,
  face: b => ({ cx: b.cx, cy: b.cy - b.ry * 0.15, rx: b.rx * 0.7, ry: b.ry * 0.55 }),
  path: b => {
    const w = b.rx * 0.88, top = b.cy - b.ry * 0.1, hem = b.cy + b.ry * 0.85, wave = b.ry * 0.28;
    const k = 0.5523 * w;
    const [l, r] = [b.cx - w, b.cx + w];
    let d = `M${r2(l)} ${r2(hem)}V${r2(top)}` +
      `C${r2(l)} ${r2(top - k)} ${r2(b.cx - k)} ${r2(top - w)} ${r2(b.cx)} ${r2(top - w)}` +
      `C${r2(b.cx + k)} ${r2(top - w)} ${r2(r)} ${r2(top - k)} ${r2(r)} ${r2(top)}V${r2(hem)}`;
    const step = (2 * w) / 3;
    for (let i = 0; i < 3; i++) {
      const at = r - i * step;
      d += `Q${r2(at - step / 4)} ${r2(hem - wave)} ${r2(at - step / 2)} ${r2(hem)}` +
        `Q${r2(at - (3 * step) / 4)} ${r2(hem + wave)} ${r2(at - step)} ${r2(hem)}`;
    }
    return d + "Z";
  },
};

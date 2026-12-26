/**
 * What a finish draws along a head's outline: the hairs that stand on it, the line of it,
 * and the streaks of light a glass edge holds.
 *
 * A head is one path or several overlapping parts, so all of these follow the edge of
 * their union: a stretch of one part that lies inside another draws nothing. Each comes
 * out as the data of one path, so a client fills it once whatever the head is made of.
 */

/** One of a head's shapes: path data, or a circle. */
export type Part = string | { cx: number; cy: number; r: number };

type Point = readonly [x: number, y: number];
/** A point on the outline and the direction that leads straight out of the head there. */
interface Brink {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Steps a curve is flattened in. */
const CURVE = 24;
const CIRCLE = 90;
const SIZE = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6 } as const;

/** One part as a closed polygon. Reads the commands the library writes, all of them absolute. */
function polygon(part: Part): Point[] {
  if (typeof part !== "string") {
    return Array.from({ length: CIRCLE }, (_, i): Point => {
      const angle = (i / CIRCLE) * Math.PI * 2;
      return [part.cx + part.r * Math.cos(angle), part.cy + part.r * Math.sin(angle)];
    });
  }
  const points: Point[] = [];
  let at: Point = [0, 0];
  for (const [, command, args = ""] of part.matchAll(/([MLHVQC])([^MLHVQCZ]*)/g)) {
    const values = (args.match(/-?[\d.]+/g) ?? []).map(Number);
    const size = SIZE[command as keyof typeof SIZE];
    for (let i = 0; i + size <= values.length; i += size) {
      const controls: Point[] = command === "H" ? [[values[i]!, at[1]]] : command === "V" ? [[at[0], values[i]!]] : [];
      if (size > 1) for (let j = i; j < i + size; j += 2) controls.push([values[j]!, values[j + 1]!]);
      const end = controls[controls.length - 1]!;
      if (command === "Q" || command === "C") {
        for (let step = 1; step < CURVE; step++) {
          const t = step / CURVE;
          let hull = [at, ...controls];
          while (hull.length > 1) hull = hull.slice(1).map(([x, y], k): Point => [hull[k]![0] + (x - hull[k]![0]) * t, hull[k]![1] + (y - hull[k]![1]) * t]);
          points.push(hull[0]!);
        }
      }
      at = end;
      points.push(at);
    }
  }
  return points;
}

/**
 * A test for whether a point lies inside a polygon. Every point of an outline asks it of every
 * other part, so the edges are sorted by the rows they cross and a point reads its own row alone.
 */
function insideOf(polygon: readonly Point[]) {
  const rows = new Map<number, number[]>();
  polygon.forEach(([, y1], i) => {
    const y2 = polygon[(i || polygon.length) - 1]![1];
    for (let row = Math.floor(Math.min(y1, y2)); row <= Math.max(y1, y2); row++) {
      const edges = rows.get(row);
      if (edges === undefined) rows.set(row, [i]);
      else edges.push(i);
    }
  });
  return (x: number, y: number) => {
    let within = false;
    for (const i of rows.get(Math.floor(y)) ?? []) {
      const [xi, yi] = polygon[i]!;
      const [xj, yj] = polygon[(i || polygon.length) - 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
    }
    return within;
  };
}

/** Every part running the same way round, so where one stretch of the outline ends the next one starts. */
const clockwise = (points: Point[]) => {
  const area = points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    return sum + x * ny - nx * y;
  }, 0);
  return area < 0 ? points.reverse() : points;
};

/** Points every `step` along the edge of the parts' union. */
function brinks(parts: readonly Part[], step: number): Brink[] {
  const polygons = parts.map((part) => clockwise(polygon(part)));
  const covers = polygons.length > 1 ? polygons.map(insideOf) : [];
  const out: Brink[] = [];
  polygons.forEach((points, own) => {
    let carry = 0;
    points.forEach(([x0, y0], i) => {
      const [x1, y1] = points[(i + 1) % points.length]!;
      const length = Math.hypot(x1 - x0, y1 - y0);
      if (length < 1e-6) return;
      const [nx, ny] = [(y1 - y0) / length, -(x1 - x0) / length];
      for (; carry < length; carry += step) {
        const x = x0 + ((x1 - x0) * carry) / length;
        const y = y0 + ((y1 - y0) * carry) / length;
        // Just outside its own part, so a point where two parts touch is still judged by the other one.
        if (!covers.some((covered, k) => k !== own && covered(x + nx * 0.15, y + ny * 0.15))) out.push({ x, y, nx, ny });
      }
      carry -= length;
    });
  });
  return out;
}

/** Hairs on the outline, in viewBox units. */
export interface Hairs {
  /** The distance from one root to the next. */
  step: number;
  /** Shortest and longest; most are nearer the short end. */
  length: readonly [number, number];
  width: number;
  /** How far a hair leans from straight out, and how far it bends along its length. */
  stray: number;
  bend: number;
  /** Hairs in a lock, which lean the same way. Absent, each stands by itself. */
  lock?: number;
  seed: number;
}

/** The slot a face is drawn in, less a sliver: nothing is drawn outside it. */
const SLOT = [0.6, 99.4] as const;
/** How far under the outline a hair is rooted, so the head's fill hides its cut end. */
const ROOT = 1.1;
/** Weight pulls every hair down a little. */
const DROOP = 0.18;
/** The room every fringe below needs outside the outline, a little more than its longest hair. */
export const HAIR_REACH = 5;

function hairs(parts: readonly Part[], look: Hairs) {
  let seed = look.seed;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  let lean = 0;
  let d = "";
  brinks(parts, look.step).forEach(({ x, y, nx, ny }, i) => {
    if (look.lock !== undefined && i % look.lock === 0) lean = (random() - 0.5) * 1.5;
    const angle = Math.atan2(ny, nx) + lean + (random() - 0.5) * look.stray;
    const length = look.length[0] + random() ** 1.6 * (look.length[1] - look.length[0]);
    const half = (look.width * (0.7 + 0.6 * random())) / 2;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle) + DROOP];
    const bend = (random() - 0.5) * look.bend * length;
    const [bx, by] = [x - nx * ROOT, y - ny * ROOT];
    const [tx, ty] = [clamp(x + dx * length, ...SLOT), clamp(y + dy * length, ...SLOT)];
    const [mx, my] = [(bx + tx) / 2 - dy * bend, (by + ty) / 2 + dx * bend];
    const [wx, wy] = [dy * half, dx * half];
    d += `M${r1(bx - wx)} ${r1(by + wy)}Q${r1(mx - wx)} ${r1(my + wy)} ${r1(tx)} ${r1(ty)}Q${r1(mx + wx)} ${r1(my - wy)} ${r1(bx + wx)} ${r1(by - wy)}Z`;
  });
  return d;
}

/** An unbroken stretch of the outline, its directions evened out along it. */
interface Run {
  points: Brink[];
  closed: boolean;
}

const RUN_STEP = 0.7;
/** The most points two parts share where they touch. */
const OVERLAP = 14;
/** The line of a glass head and both its streaks read the same stretches. */
const found = new WeakMap<readonly Part[], Run[]>();

function runs(parts: readonly Part[]): Run[] {
  let known = found.get(parts);
  if (known === undefined) found.set(parts, (known = stretches(parts)));
  return known;
}

function stretches(parts: readonly Part[]): Run[] {
  const found: Brink[][] = [];
  let last: Brink | undefined;
  for (const point of brinks(parts, RUN_STEP)) {
    if (last === undefined || Math.hypot(point.x - last.x, point.y - last.y) > RUN_STEP * 3) found.push([]);
    found[found.length - 1]!.push(point);
    last = point;
  }
  const meets = (a: Brink, b: Brink) => Math.hypot(a.x - b.x, a.y - b.y) < RUN_STEP * 3 && a.nx * b.nx + a.ny * b.ny > 0.5;
  // Two parts that touch without a corner both count as the outline for a little way, so a
  // stretch may start a few points before another ends. Those points are left out.
  const joint = (own: Brink[], next: Brink[]) => next.slice(0, OVERLAP).findIndex((point) => meets(own[own.length - 1]!, point));
  // A stretch that starts where another ends is one stretch, cut where its part's path begins.
  for (let i = 0; i < found.length; i++) {
    for (let j = 0; j < found.length; j++) {
      const [own, next] = [found[i]!, found[j]!];
      if (i === j || own.length === 0 || next.length === 0) continue;
      const from = joint(own, next);
      if (from < 0) continue;
      found[i] = [...own, ...next.slice(from)];
      found[j] = [];
    }
  }
  return found.filter((points) => points.length > 5).map((whole) => {
    // A stretch this short is a tip, not a way round: its first points reach its own end, which would meet itself.
    const from = whole.length > OVERLAP * 2 ? joint(whole, whole) : -1;
    const closed = from >= 0;
    const points = closed ? whole.slice(from) : whole;
    const count = points.length;
    return {
      closed,
      points: points.map((point, i) => {
        let [nx, ny] = [0, 0];
        for (let k = -4; k <= 4; k++) {
          const near = points[closed ? (i + k + count) % count : clamp(i + k, 0, count - 1)]!;
          nx += near.nx;
          ny += near.ny;
        }
        const length = Math.hypot(nx, ny) || 1;
        return { x: point.x, y: point.y, nx: nx / length, ny: ny / length };
      }),
    };
  });
}

/** Every other point is enough to draw a stretch smoothly; its end always counts. */
const thin = <T>(items: readonly T[]) => items.filter((_, i) => i % 2 === 0 || i === items.length - 1);

const line = (parts: readonly Part[]) =>
  runs(parts).map(({ points, closed }) => `M${thin(points).map(({ x, y }) => `${r1(x)} ${r1(y)}`).join("L")}${closed ? "Z" : ""}`).join("");

/** A streak of light just inside the outline. */
export interface Streak {
  /** Where it lies: how far in from the edge, and how wide at its widest. */
  inset: number;
  width: number;
  /** The way it faces, in degrees clockwise from the right, and how squarely the edge must face it: 1 is exactly. */
  faces: number;
  from: number;
}

/** Samples over which a streak dies out ahead of a corner, where glass turns too sharply to hold one. */
const CORNER = 12;

/** Smooth from nothing to its full width and back, at both ends and ahead of every corner. */
function streak(parts: readonly Part[], look: Streak) {
  const angle = (look.faces * Math.PI) / 180;
  const [ax, ay] = [Math.cos(angle), Math.sin(angle)];
  const ease = (v: number) => {
    const t = clamp(v, 0, 1);
    return t * t * (3 - 2 * t);
  };
  let d = "";
  for (const { points, closed } of runs(parts)) {
    const count = points.length;
    const at = (i: number) => (closed ? (i + count) % count : clamp(i, 0, count - 1));
    const corner = points.map((_, i) => {
      const [a, b] = [points[at(i - 4)]!, points[at(i + 4)]!];
      return a.nx * b.nx + a.ny * b.ny < 0.74;
    });
    const room = (i: number) => {
      for (let k = 0; k < CORNER; k++) {
        if (corner[at(i + k)] || corner[at(i - k)] || (!closed && (i - k < 0 || i + k >= count))) return k / CORNER;
      }
      return 1;
    };
    const wide = points.map(({ nx, ny }, i) => ease((nx * ax + ny * ay - look.from) / (1 - look.from)) * ease(room(i)));
    let lit: number[] = [];
    const flush = () => {
      if (lit.length > 8) {
        const kept = thin(lit);
        const side = (i: number, way: number) => {
          const { x, y, nx, ny } = points[i]!;
          const deep = look.inset + (look.width * (1 + way * wide[i]!)) / 2;
          return `${r2(x - nx * deep)} ${r2(y - ny * deep)}`;
        };
        d += `M${kept.map((i) => side(i, -1)).join("L")}L${[...kept].reverse().map((i) => side(i, 1)).join("L")}Z`;
      }
      lit = [];
    };
    // From a dark point, so a streak across the start of a closed stretch stays whole.
    const start = closed ? Math.max(0, wide.findIndex((v) => v <= 0.01)) : 0;
    for (let k = 0; k < count; k++) {
      const i = (k + start) % count;
      if (wide[i]! > 0.01) lit.push(i);
      else flush();
    }
    flush();
  }
  return d;
}

/** Everything a finish draws along an outline, by the name its layer asks for it. */
const EDGES = {
  line,
  /** A large fluffy face: a dense short fringe, and longer paler tips over it. */
  fringe: (parts: readonly Part[]) => hairs(parts, { step: 0.5, length: [0.9, 2.7], width: 0.7, stray: 1, bend: 0.6, lock: 5, seed: 11 }),
  tips: (parts: readonly Part[]) => hairs(parts, { step: 0.85, length: [1.4, 3.5], width: 0.46, stray: 1.2, bend: 0.8, lock: 4, seed: 7 }),
  /** The same on a list face, where fewer and thicker hairs draw the same edge. */
  fringeMid: (parts: readonly Part[]) => hairs(parts, { step: 0.95, length: [1, 2.8], width: 1.15, stray: 1, bend: 0.6, lock: 4, seed: 11 }),
  tipsMid: (parts: readonly Part[]) => hairs(parts, { step: 1.5, length: [1.5, 3.5], width: 0.8, stray: 1.2, bend: 0.8, lock: 3, seed: 7 }),
  /** A small face: a few coarse tufts that survive at one pixel. */
  tufts: (parts: readonly Part[]) => hairs(parts, { step: 2.1, length: [1.6, 3.2], width: 2.5, stray: 0.9, bend: 0.4, seed: 3 }),
  /** Glass: the light on the edge that faces it, and what comes back from the far side. */
  glint: (parts: readonly Part[]) => streak(parts, { inset: 2.6, width: 3.6, faces: 225, from: 0.62 }),
  glintSmall: (parts: readonly Part[]) => streak(parts, { inset: 2.2, width: 4.4, faces: 225, from: 0.62 }),
  echo: (parts: readonly Part[]) => streak(parts, { inset: 2, width: 1.8, faces: 54, from: 0.6 }),
};

export type Edge = keyof typeof EDGES;

const KEPT = 256;
const drawn = new Map<string, string>();

/** The path data of one edge around these parts. The latest are kept: a list draws the same heads again and again. */
export function edgePath(edge: Edge, parts: readonly Part[]): string {
  const key = `${edge} ${JSON.stringify(parts)}`;
  const hit = drawn.get(key);
  if (hit !== undefined) return hit;
  const d = EDGES[edge](parts);
  if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
  drawn.set(key, d);
  return d;
}

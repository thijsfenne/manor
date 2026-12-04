/**
 * Manor's fluffy finish: a head in short, dense plush.
 *
 * Opt-in through `shading: "fluffy"`. It is built from what a browser and react-native-svg
 * both draw the same way, with no filter at all:
 *
 *  1. A fringe. The head's own outline is stroked a few times under the fill. The first
 *     passes are whole strokes, each wider and fainter, which feather the edge the way down
 *     does. The rest are dashed: a dash on a wide stroke is a fibre standing square on the
 *     outline, so those passes are short hairs that thin out away from the body. They repeat
 *     the head's own shapes, so they follow whatever the outline does.
 *  2. The flat head fill, which hides the inner half of every pass.
 *  3. Light, inside one clip of all the head's parts: a soft light and shade in the head's
 *     relit colours, an inner shade that makes the head a cushion, and a pale rim where
 *     the pile catches light from behind.
 *  4. The pile: one shared texture of fine fibres with alpha (`PILE`), laid over the head
 *     inside the same clip. It is white and black only, so the head tints it.
 *
 * The eyes are plain ink: on plush an eye is a flat dark bead, with nothing drawn round it.
 *
 * Three optical sizes, see `furPlan`. A large face wears all of it. A mid face drops the
 * loosest pass of hairs and takes fewer steps of shade. At `FUR.small` and under, only the
 * feathered edge and the light are drawn, because the rest is finer than a pixel there.
 *
 * Its colours travel the way the clay finish's do: a still face has them written in from
 * the palette it wears, and an animated face reads them from custom properties (`furVars`)
 * that the adapter sets beside `--mo-head`.
 *
 * The numbers live here once. The string renderer below is the web's; the phone draws
 * the same numbers with react-native-svg.
 */
import { fromHex, toHex } from "./color"
import { PILE } from "./pile"
import { clayTones } from "./shading"

/** One pass of the fringe: a stroke on the outline, dashed into fibres or whole. */
export interface Fringe {
  /** Stroke width in viewBox units. Half of it stands outside the outline. */
  width: number
  /** Fibre and gap lengths along the outline, in turn: an even count, uneven on purpose. Empty for a whole stroke. */
  dash: readonly number[]
  opacity: number
  /** How much of `FUR.comb` this pass is moved by, 0 to 1. */
  comb: number
}

export const FUR = {
  /** At this size and under, the finish is the feathered edge and the light alone. */
  small: 28,
  /** At this size and under, a face drops the loosest pass of hairs and takes `inner.stepsMid`. */
  mid: 40,
  /**
   * The fringe of a large face, shortest first. Two whole strokes feather the edge, then
   * three passes of fibres a fifth of a unit thick stand a little under a unit and a half
   * off it. The fibres are thinner than a pixel at most sizes a face is shown, so each pass
   * draws as a soft, uneven band and not as a comb. `comb` moves a pass down and to the
   * right, the way the coat is brushed: the long hairs hang past the body there and tuck
   * behind it at the top left.
   */
  fringe: [
    { width: 0.8, dash: [], opacity: 0.7, comb: 0 },
    { width: 1.6, dash: [], opacity: 0.34, comb: 0 },
    { width: 1.7, dash: [0.16, 0.1, 0.22, 0.14, 0.14, 0.08, 0.24, 0.12, 0.18, 0.16], opacity: 0.6, comb: 0.2 },
    { width: 2.3, dash: [0.14, 0.2, 0.2, 0.3, 0.16, 0.18, 0.18, 0.36, 0.2, 0.24], opacity: 0.42, comb: 0.6 },
    { width: 2.9, dash: [0.14, 0.44, 0.18, 0.7, 0.16, 0.34, 0.12, 0.58], opacity: 0.28, comb: 1 },
  ] as readonly Fringe[],
  /** The fringe of a small face: the feathered edge alone, wide enough to survive at one pixel. */
  fringeSmall: [
    { width: 2.2, dash: [], opacity: 0.55, comb: 0 },
    { width: 4.4, dash: [], opacity: 0.25, comb: 0 },
  ] as readonly Fringe[],
  /**
   * The hairs are one flat colour: the head, leant this far toward its shade. A flat stroke
   * is several times cheaper to draw than a gradient one, and the hairs are too thin for a
   * gradient to show. Leaning to the shade keeps the far edge from reading as a pale outline.
   */
  hair: { shade: 0.5 },
  /** How far a fully combed pass is moved, in viewBox units. */
  comb: { dx: 0.18, dy: 0.3 },
  /**
   * The light across the head, as a radial gradient in user space: the lit tone from above
   * left fading out by `from` of the radius, then the shade deepening to the far edge.
   */
  light: { cx: 36, cy: 18, r: 88, hi: 0.3, from: 0.4, lo: 0.9 },
  /**
   * The inner shade that makes the head a cushion: the crease tone laid over the whole head
   * at `opacity`, then the lit head drawn again on top in `steps`, each through the same
   * clip moved a step further toward the light by `dx`/`dy`. Step `k` of `n` covers
   * `1 / (n - k)` of what is left, so the shade falls off evenly from the far edge.
   */
  inner: { dx: -4, dy: -9, opacity: 0.46, steps: 5, stepsMid: 2 },
  /** The pale rim on the far side from the light: nothing until `from` of the radius, then up to `opacity`. */
  rim: { cx: 40, cy: 62, r: 56, from: 0.8, opacity: 0.14 },
  /** How strongly the pile shows: on a mid head, a dark one, and one near white, which it would grey. */
  pile: { opacity: 0.36, dark: 0.42, pale: 0.2 },
} as const

/**
 * The fur's own colours, all from the head. `hi`, `shade` and `deep` are the clay finish's
 * relit tones, so the shade leans the way clay's does and a yellow head deepens to gold
 * and not to olive. A hair's tip is paler because light scatters in it.
 */
export interface FurTones {
  head: string
  hi: string
  /** The head with less light on it, for the soft shade and the far side. */
  shade: string
  /** Darker again, for the inner shade. */
  deep: string
  /** A hair's tip: lighter and a little less saturated. */
  tip: string
  /** The colour of the fringe, see `FUR.hair`. */
  hair: string
  dark: boolean
  /** A head near white, whose pile is drawn fainter so it does not grey. */
  pale: boolean
}

const mix = (a: string, b: string, t: number) => {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [rgb(a), rgb(b)]
  return "#" + x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, "0")).join("")
}

export function furTones(head: string): FurTones {
  const o = fromHex(head)
  const { hi, lo: shade, deep, dark } = clayTones(head)
  return {
    head, hi, shade, deep,
    tip: toHex({ l: Math.max(0.04, Math.min(0.985, o.l + (dark ? 0.2 : 0.11))), c: o.c * 0.88, h: o.h }),
    hair: mix(head, shade, FUR.hair.shade),
    dark,
    pale: o.l > 0.9,
  }
}

/** Which tones an animated face reads from custom properties, and under which names. */
const VARS = { head: "--mo-head", hi: "--mo-hi", shade: "--mo-shade", deep: "--mo-crease", tip: "--mo-tip", hair: "--mo-hair" } as const

type FurTone = keyof typeof VARS

/** The fur's colours as the custom properties an animated face reads them from. */
export const furVars = (head: string) => {
  const t = furTones(head)
  return { [VARS.hi]: t.hi, [VARS.shade]: t.shade, [VARS.deep]: t.deep, [VARS.tip]: t.tip, [VARS.hair]: t.hair }
}

/** What a face of this size wears. The web and the phone both read it, so they draw the same layers. */
export function furPlan(size?: number) {
  const small = size !== undefined && size <= FUR.small
  const mid = !small && size !== undefined && size <= FUR.mid
  return {
    small,
    /** The passes of the fringe, shortest first. */
    fringe: small ? FUR.fringeSmall : mid ? FUR.fringe.slice(0, -1) : FUR.fringe,
    /** Steps of the inner shade; none on a small face. */
    steps: small ? 0 : mid ? FUR.inner.stepsMid : FUR.inner.steps,
  }
}

/** The pile's opacity on this head. */
export const pileOpacity = (t: Pick<FurTones, "dark" | "pale">) =>
  t.dark ? FUR.pile.dark : t.pale ? FUR.pile.pale : FUR.pile.opacity

const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * One fur finish, as the renderer asks for it. `tones` is what a still face is painted in;
 * absent, the face is animated and reads its colours from the custom properties. `flags`
 * are stated apart from the tones for that reason: they set opacities, which may not move
 * with an expression.
 */
export interface FurFinish {
  id: string
  size?: number
  tones?: FurTones
  flags: Pick<FurTones, "dark" | "pale">
}

/**
 * Paint properties as markup: attributes for a still face, one `style` for an animated
 * one, because an attribute cannot read a custom property.
 */
const ink = (props: ReadonlyArray<readonly [string, FurTone]>, t?: FurTones) =>
  t
    ? props.map(([k, tone]) => `${k}="${t[tone]}"`).join(" ")
    : `style="${props.map(([k, tone]) => `${k}:var(${VARS[tone]})`).join(";")}"`

/**
 * The fur around one head, as the places it goes.
 *
 * `shapes` is the head's parts, unfilled. `fringe` goes inside the head's group, ahead of
 * its parts, so the fill covers the inner half of every pass. Each pass is a group marked
 * `data-fringe` that repeats the parts in their order, which is how the busy morph finds
 * them to reshape with the outline. `overlays` goes after the parts, and is groups and
 * rects only, so the group's last path is still the silhouette.
 */
export function fur(finish: FurFinish, shapes: string) {
  const { id, tones: t } = finish
  const { small, fringe, steps } = furPlan(finish.size)
  const url = (k: string) => `url(#${id}${k})`
  const { light: L, rim: R, inner: I } = FUR
  const box = (fill: string, extra = "") => `<rect width="100" height="100" ${fill}${extra}/>`
  const passes = fringe
    .slice()
    .reverse() // longest first, so the short dense hairs lie over the long loose ones
    .map(
      (f) =>
        `<g data-fringe="" fill="none" ${ink([["stroke", "hair"]], t)} stroke-width="${f.width}"${f.dash.length ? ` stroke-dasharray="${f.dash.join(" ")}"` : ""} stroke-opacity="${f.opacity}"` +
        `${f.comb ? ` transform="translate(${r2(FUR.comb.dx * f.comb)} ${r2(FUR.comb.dy * f.comb)})"` : ""}>${shapes}</g>`,
    )
    .join("")
  // The lit head through the clip moved by this share of the shade's offset. The rects are
  // moved back, so the light stays where it is and only the cut travels.
  const lit = (share: number, cover: number) =>
    `<g opacity="${r2(cover)}" transform="translate(${r2(I.dx * share)} ${r2(I.dy * share)})"><g clip-path="${url("k")}">` +
    `<g transform="translate(${r2(-I.dx * share)} ${r2(-I.dy * share)})">${box(ink([["fill", "head"]], t))}${box(`fill="${url("l")}"`)}</g></g></g>`
  const shade =
    box(ink([["fill", "deep"]], t), ` opacity="${I.opacity}"`) +
    Array.from({ length: steps }, (_, k) => lit((k + 1) / steps, 1 / (steps - k))).join("")
  const stop = (offset: number, tone: FurTone, opacity: number) =>
    `<stop offset="${offset}" ${ink([["stop-color", tone]], t)} stop-opacity="${opacity}"/>`
  const defs =
    `<defs><clipPath id="${id}k">${shapes}</clipPath>` +
    `<radialGradient id="${id}l" gradientUnits="userSpaceOnUse" cx="${L.cx}" cy="${L.cy}" r="${L.r}">` +
    stop(0, "hi", L.hi) + stop(L.from, "hi", 0) + stop(L.from, "shade", 0) + stop(1, "shade", L.lo) +
    `</radialGradient>` +
    (small
      ? ""
      : `<radialGradient id="${id}r" gradientUnits="userSpaceOnUse" cx="${R.cx}" cy="${R.cy}" r="${R.r}">` +
        stop(R.from, "tip", 0) + stop(1, "tip", R.opacity) +
        `</radialGradient>`) +
    `</defs>`
  const overlays =
    `<g clip-path="${url("k")}">` +
    box(`fill="${url("l")}"`) +
    (small
      ? ""
      : shade +
        box(`fill="${url("r")}"`) +
        `<image href="${PILE}" width="100" height="100" preserveAspectRatio="none" opacity="${pileOpacity(finish.flags)}"/>`) +
    `</g>`
  return { defs, fringe: passes, overlays }
}

import { accentHue } from '@manor/client-runtime/accent-hue'
import { BLOB_FACE_TRAITS, DEFAULT_BLOB_TONE, WORKING_GAZE, blobShapeOf } from '@manor/client-runtime/blob-shapes'
import { DOT, DOTS_RATE, WAKE, eyeLayer, posedEye, workAction, type Dot as MeltDot, type DotsPlan, type EyePose, type Key, type WorkAction } from '@manor/client-runtime/busy-face'
import { BLINK_SPAN, EYE_MOVE_MS, FACE_LOOK, firstBlinkIn, towardStops, type FaceLook, type FaceState } from '@manor/client-runtime/face-activity'
import { frameOf, outlinePoints, plan, type GestureId } from '@manor/client-runtime/face-gesture'
import { SHEEN, depthOf, edgePath, finishOf, moved, palette, placed, sheenInk, tonesOf, traits as seedTraits, type Edge, type Finish, type Glow, type Layer as FinishLayer, type Part, type Tones } from '@manor/blobatar'
import { happy, sad, sleepy, unsure } from '@manor/blobatar/expression'
import { _parts } from '@manor/blobatar/internal'
import type { AvatarFinish } from '@manor/contracts'
import { Image } from 'expo-image'
import { memo, useEffect, useEffectEvent, useId, useMemo, useState, type ReactNode, type Ref } from 'react'
import { StyleSheet, View, type ColorValue, type ViewStyle } from 'react-native'
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  ReduceMotion,
  cancelAnimation,
  cubicBezier,
  runOnJS,
  runOnUI,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withTiming,
  type CSSAnimationKeyframes,
  type CSSAnimationTimingFunction,
  type CSSStyle,
  type SharedValue,
} from 'react-native-reanimated'
import Svg, { ClipPath, Defs, G, Image as SvgImage, LinearGradient, Path, RadialGradient, Rect, Stop, type PathProps } from 'react-native-svg'

import { useSeen } from '@/components/Seen'
import { keyOffsets } from '@/lib/busyFrames'
import { footOf, lowestOf, soleOf, standing, within, type Foot } from '@/lib/faceFoot'
import { eyeFrames, gestureFrames, type Layer } from '@/lib/faceFrames'
import { EYE_ITSELF, MORPH_STEPS, drawnAt, eyeBoxAt, held, meltAt, meltPlan, morphStep, placeAt, rigOf, stepKeys, topAt, walkTo, type EyeOffset, type Keys, type Melted, type Rig } from '@/lib/loopFrames'
import { createWorkPlayer, type Play, type WorkStage } from '@/lib/workPlayer'
import { colors } from '@/theme'

/** A block of CSS animation or transition settings, as the view's style takes them. */
type Motion = CSSStyle<ViewStyle>

/** The library draws in a hundred-unit box; every motion below is stated in those units. */
const BOX = 100

/** The library's poses a face state can name. */
const POSES = { sleepy, happy, sad }

/**
 * How the one fully moving face changes from one way of being drawn to the next: at
 * rest, at work, or in a moment with a look of its own. Each way is a component of its
 * own, and the ones with declared keyframes cannot be asked where they are. So the next
 * one fades in over the last, and the last leaves once it is covered. The working face
 * is the exception on its own side of the fade: it walks home first, so what is faded
 * over is the face at rest.
 */
const FACE_IN = FadeIn.duration(200).reduceMotion(ReduceMotion.System)
const FACE_OUT = FadeOut.delay(160).duration(120).reduceMotion(ReduceMotion.System)

/** How long the face takes to swell back out of the dots she wrote behind, and its curve. */
const DOTS_HOME_MS = 450
const dotsHome = cubicBezier(0.4, 0, 0.2, 1)

interface BlobatarProps {
  name: string
  color: string
  /** A `data:image/…` portrait, or absent for a persona who has none. */
  src?: string
  /** A chosen silhouette, or absent to let her name pick one. */
  shape?: string
  /** Chosen swatch position; absent keeps the existing deep tone. */
  tone?: number
  /** The finish her face wears, as she stores it; absent keeps clay. The phone only draws it. */
  finish?: AvatarFinish | undefined
  size: number
  /**
   * Her turn is running. On the face that moves fully (`animate`), her whole face plays
   * the working loop, body and eyes, and melts into three dots while she writes. Any
   * other face, a portrait, or a reader who asks for reduced motion gets the still
   * working face: a sideways gaze, with thought dots above it where it moves fully.
   */
  working?: boolean
  /**
   * How much of her moves, and what that costs.
   *
   * `true` is the face that shows her turn: the loop at work, seven views with the body
   * and each eye placed on the UI thread every frame, and a pose per eye for a moment.
   * At rest she only blinks. `'blink'` is the cheap living face for a resting persona:
   * three views and one animation. `false` is one still SVG and nothing else.
   *
   * Off by default. A list where every face moves fully is a list that stutters, so
   * only the face behind the latest reply, or a row whose turn runs, earns `true`;
   * every other face in a list takes `'blink'`.
   */
  animate?: boolean | 'blink'
  /**
   * What the turn behind this face is doing, where the caller knows more than that it
   * runs: she reads, writes, waits, needs the user, or has just finished. Only the face
   * that moves fully shows it, with her eyes, a pose and her body; the kind of work picks
   * the moves of the loop. Absent, a working face plays the moves of work in general. A
   * portrait, or a reader who asks for reduced motion, shows none of it.
   */
  face?: FaceState
  /**
   * She stands on something drawn under her (see `faceFootOf`). Her moves then keep her
   * lowest point near where it rests, so she neither lifts off it nor covers what it says.
   */
  foot?: Foot | undefined
}

/**
 * A persona's face, drawn from the same generator the web uses and moving the way
 * the web's stylesheet moves it. The library's string API is static markup, so the
 * face is taken apart at its seams: the body is one SVG, each eye is its own layer,
 * and the blink of `blobatar/motion.css` keeps the library's own seeded beat. At rest
 * nothing runs between two blinks, on any face. Only a face at work costs more; see
 * `WorkFace`.
 */
export const Blobatar = memo(function Blobatar({ name, color, src, shape, tone = DEFAULT_BLOB_TONE, finish = 'clay', size, working = false, animate = false, face: state, foot }: BlobatarProps) {
  const still = useReducedMotion()
  const full = animate === true
  const hue = accentHue(color)
  const square = { width: size, height: size }
  const portrait = src !== undefined && src !== ''
  // Only a face that moves fully, and may, shows what its turn is doing.
  const look = state === undefined || !full || portrait || still ? undefined : FACE_LOOK[state]
  // Work plays the loop and writing the dots. A state with a look of its own takes the face over.
  const own = look === undefined || look.eyes === 'loop' || look.eyes === 'dots' ? undefined : look
  const asked: Play | undefined = !working || !full || portrait || still || own !== undefined ? undefined : look?.eyes === 'dots' ? 'dots' : 'loop'
  // A face whose turn just ended stays at work a moment longer, to walk home from
  // wherever the loop had it. It says when it is there.
  const [last, setLast] = useState(asked)
  const [homing, setHoming] = useState(false)
  if (last !== asked) {
    setLast(asked)
    setHoming(asked === undefined)
  }
  const playing: Play | undefined = asked ?? (homing ? 'home' : undefined)
  const plays = playing !== undefined

  const worn = blobShapeOf(name, shape)
  // The working face wears her resting traits, so a turn starting moves the face she has
  // rather than drawing a new one.
  const rest = useMemo(() => (portrait ? null : faceOf({ name, size, tone, hue, shape, finish })), [finish, hue, name, portrait, shape, size, tone])
  // A face the loop cannot measure works the still way.
  const rig = useMemo(() => (plays && rest !== null ? rigFor(rest) : undefined), [plays, rest])
  const work = rig === undefined || playing === undefined || rest === null ? undefined : { rig, play: playing, face: rest }
  // The still working face pins its own gaze; a moment waits until the walk home is over.
  const showingWork = working && state !== 'needs' && state !== 'waiting'
  const pinned = showingWork && own === undefined && work === undefined
  const moment = work === undefined ? own : undefined
  const pose = moment?.pose
  const face = useMemo(
    () => (rest === null || (pose === undefined && !pinned) ? rest : faceOf({ name, size, tone, hue, shape, finish, pinned, pose })),
    [finish, hue, name, pinned, pose, rest, shape, size, tone],
  )

  if (portrait || face === null) {
    return (
      <View style={square}>
        <Image contentFit="cover" source={{ uri: src }} style={[square, { borderRadius: size / 2 }]} />
        {showingWork && full ? <ThoughtDots color={color} size={size} /> : null}
      </View>
    )
  }

  // A silhouette that draws its ink high in its viewBox gets a lift to level it with a name.
  const lift = worn?.lift === undefined ? 0 : (worn.lift / 100) * size

  const chosen = work !== undefined ? (
    // Another size or shape is another face at work: it starts over, so one never plays across two rigs.
    <WorkFace action={workAction(state)} face={work.face} foot={foot} key={`${size} ${name} ${shape}`} onHome={() => setHoming(false)} play={work.play} rig={work.rig} size={size} />
  ) : moment !== undefined ? (
    <StateFace face={face} look={moment} size={size} />
  ) : full ? (
    <LiveFace face={face} size={size} />
  ) : animate ? (
    <BlinkFace face={face} size={size} />
  ) : (
    <StillFace face={face} size={size} />
  )
  // The body gesture of the moment moves whichever face is drawn, so the whole figure moves as one.
  const drawn = moment?.gesture === undefined ? chosen : (
    <GestureLayers face={face} foot={foot} gesture={moment.gesture} size={size} {...(moment.passes === undefined ? {} : { passes: moment.passes })}>
      {chosen}
    </GestureLayers>
  )
  // Which way she is drawn, and for a state which look: a change of either is a fade.
  // The loop and the dots are one way: the working face hands over between them itself.
  const way = work !== undefined ? 'work' : moment !== undefined ? `state ${state}` : 'live'

  return (
    <View style={[square, lift === 0 ? null : { transform: [{ translateY: lift }] }]}>
      {full || work !== undefined ? (
        // A face that has just come on screen is simply there; only a change fades.
        <LayoutAnimationConfig skipEntering>
          <Animated.View entering={FACE_IN} exiting={FACE_OUT} key={way} style={StyleSheet.absoluteFill}>
            {drawn}
          </Animated.View>
        </LayoutAnimationConfig>
      ) : drawn}
      {pinned && full ? <ThoughtDots color={workingDot(name, hue, tone)} size={size} /> : null}
    </View>
  )
})

const MAX_CACHED_FACES = 256
const faceCache = new Map<string, Face | null>()
const rigCache = new WeakMap<Face, Rig | null>()

/** A face taken apart: at rest, in a pose of the library, or pinned to the still working gaze. */
function faceOf({ name, size, tone, hue, shape, finish, pinned = false, pose }: {
  name: string
  size: number
  tone: number
  hue: number | undefined
  shape: string | undefined
  finish: AvatarFinish
  pinned?: boolean
  pose?: keyof typeof POSES | undefined
}) {
  const key = `${name}\0${size}\0${tone}\0${hue ?? ''}\0${shape ?? ''}\0${finish}\0${pinned ? 1 : 0}\0${pose ?? ''}`
  const cached = faceCache.get(key)
  if (cached !== undefined) {
    faceCache.delete(key)
    faceCache.set(key, cached)
    return cached
  }
  const built = takeApart(
    _parts(name, {
      size,
      tone,
      animate: 'always',
      ...(hue === undefined ? {} : { hue }),
      traits: { ...BLOB_FACE_TRAITS, ...(pinned ? WORKING_GAZE : {}) },
      ...(shape === undefined ? {} : { shape }),
      ...(pose !== undefined ? { expression: POSES[pose] } : pinned ? { expression: unsure } : {}),
    }),
    size,
    finish,
  )
  if (faceCache.size >= MAX_CACHED_FACES) {
    const oldest = faceCache.keys().next().value
    if (oldest !== undefined) faceCache.delete(oldest)
  }
  faceCache.set(key, built)
  return built
}

/** A portrait fills its slot as a circle. */
const PORTRAIT: readonly Part[] = [{ cx: BOX / 2, cy: BOX / 2, r: BOX / 2 }]
const footCache = new WeakMap<readonly Part[], Foot | undefined>()

/** Where this face stands on something drawn under it, in hundredths of its slot; see `footOf`. */
export function faceFootOf({ name, color, src, shape, tone = DEFAULT_BLOB_TONE, finish = 'clay', size }: Pick<BlobatarProps, 'name' | 'color' | 'src' | 'shape' | 'tone' | 'finish' | 'size'>): Foot | undefined {
  const portrait = src !== undefined && src !== ''
  const body = portrait ? PORTRAIT : faceOf({ name, size, tone, hue: accentHue(color), shape, finish })?.body
  if (body === undefined) return undefined
  if (!footCache.has(body)) footCache.set(body, footOf(body))
  const foot = footCache.get(body)
  const lift = portrait ? 0 : (blobShapeOf(name, shape)?.lift ?? 0)
  return foot === undefined || lift === 0 ? foot : { ...foot, seam: foot.seam + lift }
}

/** The loop's rig for a face: its shapes in the library's order, and its eyes from left to right. */
function rigFor(face: Face): Rig | undefined {
  const cached = rigCache.get(face)
  if (cached !== undefined) return cached ?? undefined
  const [left, right, more] = [...face.eyes].sort((a, b) => a.cx - b.cx)
  const rig = left === undefined || right === undefined || more !== undefined
    ? null
    : (rigOf(face.body, [left.d, right.d], face.silhouette, face.worn?.finish.reach) ?? null)
  rigCache.set(face, rig)
  return rig ?? undefined
}

/** Match the dots to the colour the library resolved for this face. */
function workingDot(name: string, hue: number | undefined, tone: number): ColorValue {
  const degrees = hue ?? seedTraits(name)('hue') * 360
  return palette(degrees, true, tone).head ?? colors.muted
}

interface Eye {
  d: string
  /** The layers her finish lays under the eye, in the order of its `socket`. */
  under: string[]
  /** Which side she is on, -1 or 1; the pose mirrors across it. */
  wrap: number
  /** Her resting tilt in degrees; every scale happens along it. */
  lean: number
  /** Her centre in box units, the origin of everything that moves her. */
  cx: number
  cy: number
}

/** The pose the stylesheet reads off custom properties, resolved to the numbers it uses. */
interface Pose {
  esx: number
  esy: number
  tilt: number
  edy: number
  edx: number
  esx2: number
  esy2: number
  tilt2: number
  edy2: number
  lock: number
}

const IDLE: Pose = { esx: 1, esy: 1, tilt: 0, edy: 0, edx: 0, esx2: 0, esy2: 0, tilt2: 0, edy2: 0, lock: 0 }

interface Face {
  bodyFill: string | undefined
  /** The head's shapes in the library's order. */
  body: Part[]
  /** The head's shapes for one path; see `silhouette`. */
  silhouette: string[]
  /** The library's ink for this face; absent leaves the path to its own default. */
  eyeFill: string | undefined
  eyes: Eye[]
  /** What the head wears, and the colours it is drawn in. A flat face wears nothing. */
  worn: Worn | undefined
  pose: Pose
  /** The seeded beat of the blink, in milliseconds, straight from the library. */
  blink: number
  blinkPhase: number
}

interface Worn {
  finish: Finish
  tones: Tones
  /** Whether the eyes wear the sheen: the finish has one, and the ink is dark. */
  sheen: boolean
}

const EYE = /<g class="mo-eye" style="([^"]*)">(.*?)<\/g>/g
const PART = /<(path|circle)\s([^>]*)\/>/g
const ATTR_D = /\bd="([^"]+)"/
const ATTR_CX = /\bcx="([^"]+)"/
const ATTR_CY = /\bcy="([^"]+)"/
const ATTR_R = /\br="([^"]+)"/

/**
 * The animated markup, split at its seams: the body group as paths and circles, and
 * each `mo-eye` group as path data plus the custom properties the stylesheet would
 * have read. Written against the markup `_parts` emits for this major of the
 * library, which its adapters also read; the shape is stable inside a major.
 */
function takeApart(parts: ReturnType<typeof _parts>, size: number, finish: AvatarFinish): Face | null {
  const inner = parts.inner
  const eyesTag = inner.indexOf('class="mo-eyes"')
  if (eyesTag < 0) return null
  const eyesStart = inner.lastIndexOf('<g ', eyesTag)
  const bodyStart = inner.indexOf('<g fill=')
  const bodyMarkup = inner.slice(bodyStart, eyesStart)
  const bodyFill = /^<g fill="([^"]+)"/.exec(bodyMarkup)?.[1]
  const body: Part[] = []
  for (const match of bodyMarkup.matchAll(PART)) {
    const attrs = match[2] ?? ''
    if (match[1] === 'path') {
      const d = ATTR_D.exec(attrs)?.[1]
      if (d !== undefined) body.push(d)
    } else {
      body.push({
        cx: Number(ATTR_CX.exec(attrs)?.[1] ?? 0),
        cy: Number(ATTR_CY.exec(attrs)?.[1] ?? 0),
        r: Number(ATTR_R.exec(attrs)?.[1] ?? 0),
      })
    }
  }
  const eyeFill = /fill="([^"]+)"/.exec(inner.slice(eyesStart, eyesTag))?.[1]
  const vars = parts.vars ?? {}
  const num = (key: string, fallback: number) => {
    const raw = vars[key]
    return raw === undefined ? fallback : Number.parseFloat(raw)
  }
  // The custom properties carry a tinting pose's colours; the markup keeps the resting pair.
  const head = vars['--mo-head'] ?? bodyFill
  const worn = finish === 'flat' || head === undefined ? undefined : wornBy(finish, bodyFill ?? head, head, eyeFill, size)
  const eyes: Eye[] = []
  for (const match of inner.slice(eyesStart).matchAll(EYE)) {
    const style = match[1] ?? ''
    const d = [...(match[2] ?? '').matchAll(/d="([^"]+)"/g)].map((path) => path[1]).join(' ')
    const origin = /transform-origin:([\d.-]+)px ([\d.-]+)px/.exec(style)
    eyes.push({
      d,
      under: worn?.finish.socket.map((layer) => eyeLayer(d, layer)) ?? [],
      wrap: Number(/--mo-wrap:([\d.-]+)/.exec(style)?.[1] ?? 1),
      lean: Number(/--mo-lean:([\d.-]+)/.exec(style)?.[1] ?? 0),
      cx: Number(origin?.[1] ?? BOX / 2),
      cy: Number(origin?.[2] ?? BOX / 2),
    })
  }
  return {
    bodyFill: head,
    body,
    silhouette: silhouette(body),
    eyeFill: vars['--mo-eye'] ?? eyeFill,
    eyes,
    worn,
    pose: {
      esx: num('--mo-esx', IDLE.esx),
      esy: num('--mo-esy', IDLE.esy),
      tilt: num('--mo-tilt', IDLE.tilt),
      edy: num('--mo-edy', IDLE.edy),
      edx: num('--mo-edx', IDLE.edx),
      esx2: num('--mo-esx2', IDLE.esx2),
      esy2: num('--mo-esy2', IDLE.esy2),
      tilt2: num('--mo-tilt2', IDLE.tilt2),
      edy2: num('--mo-edy2', IDLE.edy2),
      lock: num('--mo-lock', IDLE.lock),
    },
    blink: num('--mo-blink', 4800),
    blinkPhase: num('--mo-blink-phase', 0),
  }
}

/**
 * A finish on this head, from the list the web draws too. As on the web, what may not move
 * with an expression is read off the resting colours: the texture, how strong a layer is,
 * and whether the ink takes a sheen.
 */
function wornBy(finish: Exclude<AvatarFinish, 'flat'>, rest: string, head: string, ink: string | undefined, size: number): Worn {
  const list = finishOf(finish, tonesOf(finish, rest), depthOf(rest), size)
  return { finish: list, tones: tonesOf(finish, head), sheen: list.sheen && ink !== undefined && sheenInk(ink) }
}

/** Where `.mo-eye` ends up for a pose: the stylesheet's arithmetic, in box units and degrees. */
function eyeStance(eye: Eye, pose: Pose) {
  const sel = (eye.wrap + 1) / 2
  return {
    x: pose.esx + pose.esx2 * sel,
    y: pose.esy + pose.esy2 * sel,
    turn: (pose.tilt + pose.tilt2 * sel) * eye.wrap - eye.lean * pose.lock,
    dx: pose.edx * eye.wrap,
    dy: pose.edy + pose.edy2 * sel,
  }
}

/** The web's `ease-in-out`, by its CSS curve. */
const easeInOut = cubicBezier(0.42, 0, 0.58, 1)

/**
 * The face behind the latest reply while nothing runs: she holds still and blinks, like
 * every other resting face. Each eye keeps its own layer, so she eases into a pose and
 * out of it. Breathing, floating and glancing are for no resting face: they never end,
 * and on the phone they cost about a tenth of a core for as long as the chat is open.
 */
function LiveFace({ face, size }: { face: Face; size: number }) {
  const still = useReducedMotion()
  return (
    <View style={{ width: size, height: size }}>
      <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
        <Body face={face} />
      </Svg>
      {face.eyes.map((eye) => (
        <EyeLayer eye={eye} face={face} key={eye.wrap} size={size} still={still} />
      ))}
    </View>
  )
}

/**
 * The cheap living face: she holds still and blinks every few seconds, on the seeded
 * period the library gave her, so a list of faces never blinks in unison.
 *
 * Blink is the one idle motion worth spending anything on at avatar size. Breathing
 * and floating are stated as a fraction of the face and vanish under a point of
 * travel; an eye closing to a twelfth of its height is unmissable at any size, and
 * it is what makes a face read as a face rather than as an icon.
 *
 * The cost is a body SVG, one wrapper and an eye SVG: three views that move for the length
 * of a blink and not in between.
 * Both eyes ride that one wrapper, which closes them along a single horizontal line
 * through their centres rather than each across its own lean. On a leaned eye that shears
 * by a fraction of a point for the 140ms of a blink; the live face still does it properly,
 * per eye.
 */
function BlinkFace({ face, size }: { face: Face; size: number }) {
  const still = useReducedMotion()
  // Both eyes close toward the line through their centres. A scaleY needs only the
  // vertical origin, which is why one wrapper can carry a pair.
  const line = face.eyes.reduce((sum, eye) => sum + eye.cy, 0) / Math.max(face.eyes.length, 1)

  if (still) return <StillFace face={face} size={size} />

  return (
    <>
      <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
        <Body face={face} />
      </Svg>
      <Blink at={[50, line]} face={face}>
        <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
          <Eyes face={face} />
        </Svg>
      </Blink>
    </>
  )
}

/** How far a blink closes the eye; a scale of nothing would leave the layer no inverse. */
const SHUT = 0.08
const closing = Easing.bezier(0.42, 0, 1, 1)
const opening = Easing.bezier(0, 0, 0.58, 1)

/**
 * What a blink closes, about `at` in hundredths of the face and across the eye's own
 * `lean`. Each blink is one short animation that a timer starts on the face's seeded
 * beat, as on the Mac. As an endless animation it held still for 97% of its period, yet
 * Reanimated commits the whole screen on every frame an animation runs, so a list at
 * rest kept the phone busy. Between blinks nothing runs, and nobody blinks unseen.
 */
function Blink({ face, at, lean = 0, children }: { face: Face; at: [number, number]; lean?: number; children: ReactNode }) {
  const still = useReducedMotion()
  const seen = useSeen()
  const lid = useSharedValue(1)
  const { blink: period, blinkPhase: phase } = face
  useEffect(() => {
    if (still || !seen) return undefined
    const half = (period * BLINK_SPAN) / 2
    const blink = () => {
      lid.set(withSequence(withTiming(SHUT, { duration: half, easing: closing }), withTiming(1, { duration: half, easing: opening })))
      timer = setTimeout(blink, period)
    }
    let timer = setTimeout(blink, firstBlinkIn(period, phase))
    return () => {
      clearTimeout(timer)
      cancelAnimation(lid)
      lid.set(1)
    }
  }, [lid, period, phase, seen, still])
  const shut = useAnimatedStyle(() => ({ transform: [{ rotate: `${lean}deg` }, { scaleY: lid.get() }, { rotate: `${-lean}deg` }] }))
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, about(at), shut]}>{children}</Animated.View>
}

/** Holds declared keyframes where they are while nobody sees them. */
const HELD: Motion = { animationPlayState: 'paused' }

/** `HELD` while this face is out of sight, and nothing under Reduce Motion, which has no keyframes to hold. */
function useHeld(): Motion | undefined {
  const still = useReducedMotion()
  const seen = useSeen()
  return seen || still ? undefined : HELD
}

/** The face at rest, body and eyes in one SVG: nothing moves, nothing costs. */
function StillFace({ face, size }: { face: Face; size: number }) {
  return (
    <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
      <Body face={face} />
      <Eyes face={face} />
    </Svg>
  )
}

/** How much of the plate the figure takes, so the round crop iOS gives a sender keeps all of her. */
const PLATE_FIGURE = 0.62

/**
 * Her face at rest on the library's own plate, the picture an iOS notification shows as
 * its sender. The figure sits smaller than on a row because the system crops the picture
 * round. `svgRef` is how the picture is captured.
 */
export function PlatedFace({ name, color, shape, tone = DEFAULT_BLOB_TONE, finish = 'clay', size, svgRef }: Pick<BlobatarProps, 'name' | 'color' | 'shape' | 'tone' | 'finish' | 'size'> & { svgRef: Ref<Svg> }) {
  const hue = accentHue(color)
  const face = useMemo(() => faceOf({ name, size, tone, hue, shape, finish }), [finish, hue, name, shape, size, tone])
  const plate = useMemo(
    () => _parts(name, { tone, background: 'square', traits: BLOB_FACE_TRAITS, ...(hue === undefined ? {} : { hue }), ...(shape === undefined ? {} : { shape }) }).bg,
    [hue, name, shape, tone],
  )
  const lift = blobShapeOf(name, shape)?.lift ?? 0
  const inset = (BOX * (1 - PLATE_FIGURE)) / 2
  return (
    <Svg height={size} ref={svgRef} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
      {plate === undefined ? null : <Path d={plate.d} fill={plate.fill} />}
      {face === null ? null : (
        <G transform={`translate(${inset} ${inset + lift * PLATE_FIGURE}) scale(${PLATE_FIGURE})`}>
          <Body face={face} />
          <Eyes face={face} />
        </G>
      )}
    </Svg>
  )
}

/** Her eyes at rest, as the body's own SVG draws them. */
function Eyes({ face }: { face: Face }) {
  return (
    <G {...(face.eyeFill === undefined ? {} : { fill: face.eyeFill })}>
      {face.eyes.map((eye) => <EyeInk d={eye.d} face={face} key={eye.wrap} under={eye.under} />)}
    </G>
  )
}

/**
 * One eye as her finish draws it, inside whatever layer moves the eye, so every layer
 * of it poses and blinks with the eye. `fill` is the ink, absent where a group around
 * it carries the ink.
 */
function EyeInk({ d, under, face, fill }: { d: string; under: readonly string[]; face: Face; fill?: string | undefined }) {
  const { worn } = face
  return (
    <>
      {worn?.finish.socket.map(({ tone, opacity }, index) => <Path d={under[index]!} fill={worn.tones[tone]!} fillOpacity={opacity} key={index} />)}
      <Path d={d} {...(fill === undefined ? {} : { fill })} />
      {worn?.sheen === true ? <Sheen d={d} /> : null}
    </>
  )
}

/** The soft sheen inside a dark eye, in the box of whatever it fills. */
function SheenGlow({ id }: { id: string }) {
  return (
    <RadialGradient cx={SHEEN.cx} cy={SHEEN.cy} id={id} r={SHEEN.r}>
      <Stop offset={0} stopColor="white" stopOpacity={SHEEN.opacity} />
      <Stop offset={1} stopColor="white" stopOpacity={0} />
    </RadialGradient>
  )
}

function Sheen({ d }: { d: string }) {
  const id = useId().replace(/[^\w-]/g, '')
  return (
    <>
      <Defs>
        <SheenGlow id={id} />
      </Defs>
      <Path d={d} fill={`url(#${id})`} />
    </>
  )
}

/** Whether a path runs clockwise on screen, judged by the shoelace sum of its points. */
function clockwise(d: string) {
  const points: [number, number][] = []
  let [x, y] = [0, 0]
  for (const [, command, args = ''] of d.matchAll(/([MLCQHV])([^MLCQHVZ]*)/g)) {
    const values = args.trim().split(/[\s,]+/).filter(Boolean).map(Number)
    if (command === 'H') x = values.at(-1) ?? x
    else if (command === 'V') y = values.at(-1) ?? y
    else [x, y] = [values.at(-2) ?? x, values.at(-1) ?? y]
    points.push([x, y])
  }
  let area = 0
  points.forEach(([x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length] ?? [x1, y1]
    area += x1 * y2 - x2 * y1
  })
  return area > 0
}

/**
 * The head's parts for one path, every one running the same way round. That path fills
 * the head, repeats it in a finish and clips what lies over it, and it is filled by
 * winding, so a petal drawn against the outline's direction would cancel it where they
 * overlap. The library's outlines run either way, so each circle becomes an arc that
 * follows its head's outline.
 */
function silhouette(body: readonly Part[]) {
  const outline = body.find((part) => typeof part === 'string')
  const sweep = outline === undefined || clockwise(outline) ? 1 : 0
  return body.map((part) => {
    if (typeof part === 'string') return part
    const { cx, cy, r } = part
    return `M${cx + r} ${cy}A${r} ${r} 0 1 ${sweep} ${cx - r} ${cy}A${r} ${r} 0 1 ${sweep} ${cx + r} ${cy}Z`
  })
}

/** What a path is painted with. A path's own opacity costs no layer of its own here, unlike a group's. */
type Paint = Pick<PathProps, 'fill' | 'fillOpacity' | 'stroke' | 'strokeLinecap' | 'strokeLinejoin' | 'strokeOpacity' | 'strokeWidth'>

/**
 * The head in the finish she wears: the head fill alone, or with the layers of its finish
 * around it (see `finishOf`, which the web draws from as well). Every layer that repeats
 * the head is one path of all its parts, so a cloud is shaded as one silhouette. With
 * `morph`, whatever follows the outline draws the working face's step. The texture and the
 * light stay where they are, so the outline slides over them.
 */
function Body({ face, morph }: { face: Face; morph?: Morph }) {
  const id = useId().replace(/[^\w-]/g, '')
  const { worn } = face
  const whole = morph?.whole ?? [face.silhouette.join('')]
  const head = (paint: Paint) => <Outline morph={morph} paint={paint} steps={whole} />
  const filled = head({ fill: face.bodyFill ?? colors.muted })
  if (worn === undefined) return filled
  const { finish, tones } = worn
  const layer = (each: FinishLayer, index: number) => {
    const { draw, opacity } = each
    const colour = each.glow === undefined ? tones[each.tone!]! : `url(#${id}${each.glow})`
    const paint: Paint = { fill: colour, ...(opacity === undefined ? {} : { fillOpacity: opacity }) }
    if (draw === 'box') return <Rect height={BOX} key={index} width={BOX} {...paint} />
    if (draw === 'texture') return <SvgImage height={BOX} href={finish.texture} key={index} opacity={opacity ?? 1} preserveAspectRatio="none" width={BOX} />
    if (draw === 'parts') return <G key={index} {...(each.move === undefined ? {} : { transform: moved(each.move) })}>{head(paint)}</G>
    const steps = morph === undefined ? [edgePath(draw, face.body)] : edgeSteps(draw, face.body, morph.shapes)
    return (
      <Outline
        key={index}
        morph={morph}
        paint={draw === 'line'
          ? { fill: 'none', stroke: colour, strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: each.width!, ...(opacity === undefined ? {} : { strokeOpacity: opacity }) }
          : paint}
        steps={steps}
      />
    )
  }
  return (
    <>
      <Defs>
        <ClipPath id={`${id}k`}>{head({})}</ClipPath>
        {Object.entries(finish.glows).map(([name, glow]) => <Gradient glow={glow} id={`${id}${name}`} key={name} tones={tones} />)}
      </Defs>
      {finish.under.map(layer)}
      {filled}
      <G clipPath={`url(#${id}k)`} clipRule="nonzero">
        {finish.over.map(layer)}
      </G>
    </>
  )
}

/** One of a finish's gradients, in the units of the head and in this head's colours. */
function Gradient({ id, glow, tones }: { id: string; glow: Glow; tones: Tones }) {
  const stops = glow.stops.map(([offset, tone, opacity], index) => <Stop key={index} offset={offset} stopColor={tones[tone]!} stopOpacity={opacity} />)
  if ('line' in glow) {
    const [x1, y1, x2, y2] = glow.line
    return <LinearGradient gradientUnits="userSpaceOnUse" id={id} x1={x1} x2={x2} y1={y1} y2={y2}>{stops}</LinearGradient>
  }
  return <RadialGradient cx={0} cy={0} gradientTransform={placed(glow)} gradientUnits="userSpaceOnUse" id={id} r={1}>{stops}</RadialGradient>
}

/** A path that follows the head's outline: at rest, or at the step of the morph a working face is on. */
function Outline({ steps, morph, paint }: { steps: string[]; morph: Morph | undefined; paint: Paint }) {
  return morph === undefined ? <Path d={steps[0]!} {...paint} /> : <MorphPath paint={paint} step={morph.step} steps={steps} />
}

/** How often what a finish draws along the outline is worked out anew on the way into the top view: more is not seen. */
const EDGE_STEPS = 4

/** One edge of a finish per step of the morph, from the resting outline to the top view. */
function edgeSteps(edge: Edge, rest: readonly Part[], shapes: string[][]) {
  return Array.from({ length: EDGE_STEPS + 1 }, (_, index) =>
    edgePath(edge, index === 0 ? rest : shapes.map((steps) => steps[(index * MORPH_STEPS) / EDGE_STEPS]!)))
}

/** How long adopting an expression takes on the web, and its curve. */
const POSE_MS = 300
const poseEase = cubicBezier(0.45, 0.05, 0.5, 1)

function EyeLayer({ eye, face, size, still }: { eye: Eye; face: Face; size: number; still: boolean }) {
  const unit = size / BOX
  // The array form: RN reads the string form's decimals as a third, z component.
  const origin: (string | number)[] = [`${eye.cx}%`, `${eye.cy}%`, 0]
  const stance = eyeStance(eye, face.pose)
  const [d, ...under] = useMemo(() => [eye.d, ...eye.under].map((each) => posedEye(each, stance.x, stance.y)), [eye, stance.x, stance.y])
  // Each number eases from wherever it is to where the pose wants it, which is
  // what the stylesheet does with the custom properties this is derived from.
  const posed: Motion = {
    transform: [
      { translateX: stance.dx * unit },
      { translateY: stance.dy * unit },
      { rotate: `${stance.turn}deg` },
      { rotate: `${eye.lean}deg` },
      { scaleX: stance.x },
      { scaleY: stance.y },
      { rotate: `${-eye.lean}deg` },
    ],
    transitionProperty: 'transform',
    transitionDuration: still ? 0 : POSE_MS,
    transitionTimingFunction: poseEase,
  }

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: origin }, posed]}>
      <Blink at={[eye.cx, eye.cy]} face={face} lean={eye.lean}>
        <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
          <EyeInk d={d!} face={face} fill={face.eyeFill} under={under} />
        </Svg>
      </Blink>
    </Animated.View>
  )
}

const curves = new Map<string, CSSAnimationTimingFunction>()

/** The shared plan's CSS curve names, as Reanimated takes them. */
function curveOf(ease: string): CSSAnimationTimingFunction {
  const known = curves.get(ease)
  if (known !== undefined) return known
  const points = /^cubic-bezier\(([^)]+)\)$/.exec(ease)?.[1]?.split(',').map(Number)
  const curve = points?.length === 4
    ? cubicBezier(points[0]!, points[1]!, points[2]!, points[3]!)
    : ease as CSSAnimationTimingFunction
  curves.set(ease, curve)
  return curve
}

/** A scale of exactly zero leaves a native layer with no inverse; this is as gone. */
const GONE = 0.001

function busyMotion<V>(keys: readonly Key<V>[], total: number, duration: number, style: (value: V) => ViewStyle): Motion {
  const offsets = keyOffsets(keys.map((key) => key.t), total)
  const keyframes: Record<string, Omit<ViewStyle, 'animationTimingFunction'> & { animationTimingFunction: CSSAnimationTimingFunction }> = {}
  keys.forEach((key, index) => {
    keyframes[offsets[index]!] = { ...style(key.v), animationTimingFunction: curveOf(key.ease) }
  })
  return {
    // The style type narrows a block's curve to a name; a curve object is what the keyframes runtime reads.
    animationName: keyframes as unknown as CSSAnimationKeyframes<ViewStyle>,
    animationDuration: duration,
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear',
  }
}

/** The head's shapes on their way into the top view, apart and as one path, and the step of it the face is on; see `Rig`. */
interface Morph extends Pick<Rig, 'shapes' | 'whole'> {
  step: SharedValue<number>
}

const AnimatedPath = Animated.createAnimatedComponent(Path)
const AnimatedRect = Animated.createAnimatedComponent(Rect)

/**
 * An outline at the step of the morph the face is on. The outlines are sampled ahead, some
 * in fewer steps than the morph has, so a frame only picks one, and only a frame on which
 * the pick changes draws anything.
 */
function MorphPath({ steps, step, paint }: { steps: string[]; step: SharedValue<number>; paint?: Paint }) {
  const drawn = useAnimatedProps(() => ({ d: steps[Math.round((step.get() * (steps.length - 1)) / MORPH_STEPS)] ?? steps[0]! }))
  return <AnimatedPath animatedProps={drawn} {...paint} />
}

/**
 * One working eye: a pill in the head's own space, cut off at the edge of the core. It
 * is an SVG of its own, so a frame that moves the eyes redraws a few small rects and not
 * the shaded head under them.
 */
function WorkEye({ face, size, side, core, step, stage, clock }: {
  face: Face
  size: number
  side: 0 | 1
  /** The core outline per step of the morph, which the eye is cut off at. */
  core: string[]
  step: SharedValue<number>
  stage: SharedValue<Keys>
  clock: SharedValue<number>
}) {
  const id = useId().replace(/[^\w-]/g, '')
  const { worn } = face
  const layer = (offset: EyeOffset, paint: Paint, key: string) => <EyeRect clock={clock} key={key} offset={offset} paint={paint} side={side} stage={stage} />
  return (
    <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
      <Defs>
        <ClipPath id={`${id}c`}>
          <MorphPath step={step} steps={core} />
        </ClipPath>
        {worn?.sheen === true ? <SheenGlow id={`${id}s`} /> : null}
      </Defs>
      <G clipPath={`url(#${id}c)`} {...(face.eyeFill === undefined ? {} : { fill: face.eyeFill })}>
        {worn?.finish.socket.map((each, index) => layer(each, { fill: worn.tones[each.tone]!, fillOpacity: each.opacity }, `under ${index}`))}
        {layer(EYE_ITSELF, {}, 'ink')}
        {worn?.sheen === true ? layer(EYE_ITSELF, { fill: `url(#${id}s)` }, 'sheen') : null}
      </G>
    </Svg>
  )
}

/** One layer of a working eye, where the keys have the eye at this frame. */
function EyeRect({ stage, clock, side, offset, paint }: { stage: SharedValue<Keys>; clock: SharedValue<number>; side: 0 | 1; offset: EyeOffset; paint: Paint }) {
  const box = useAnimatedProps(() => eyeBoxAt(stage.get(), side, clock.get(), offset))
  return <AnimatedRect animatedProps={box} {...paint} />
}

const shrunk = (scale: number): ViewStyle => ({ transform: [{ scale: Math.max(scale, GONE) }] })
const dotted = (dot: MeltDot, unit: number): ViewStyle => ({
  transform: [{ translateX: dot.x * unit }, { translateY: dot.y * unit }, { scale: Math.max(dot.s, GONE) }],
})
const sunk = (pose: EyePose, unit: number): ViewStyle => ({
  transform: [{ translateX: pose.x * unit }, { translateY: pose.y * unit }, { scaleX: Math.max(pose.sx, GONE) }, { scaleY: Math.max(pose.sy, GONE) }],
})

/** The shared melt as native keyframes: the body's scale, the three dots, and each eye's way into the middle. */
function meltMotion(melt: DotsPlan, unit: number) {
  const duration = (melt.seconds * 1000) / DOTS_RATE
  return {
    body: busyMotion(melt.body, melt.seconds, duration, shrunk),
    dots: melt.dots.map((keys) => busyMotion(keys, melt.seconds, duration, (dot) => dotted(dot, unit))),
    eyes: melt.eyes.map((stops) => busyMotion(stops.map((stop) => ({ t: stop.t, v: stop.pose, ease: stop.ease })), melt.seconds, duration, (pose) => sunk(pose, unit))),
  }
}

/** The way back out of the dots, once, from where they were: the body swells, the dots run into it, the eyes pop out. */
function leaveMotion(from: Melted, unit: number) {
  const home = (start: ViewStyle, end: ViewStyle): Motion => ({
    animationName: { from: start, to: end } as CSSAnimationKeyframes<ViewStyle>,
    animationDuration: DOTS_HOME_MS,
    animationTimingFunction: dotsHome,
    animationFillMode: 'forwards',
  })
  return {
    body: home(shrunk(from.body), shrunk(1)),
    dots: from.dots.map((dot) => home(dotted(dot, unit), dotted({ x: 0, y: 0, s: 0 }, unit))),
    eyes: from.eyes.map((pose) => home(sunk(pose, unit), sunk({ x: 0, y: 0, sx: 1, sy: 1 }, unit))),
  }
}

/** Runs the clock through `seconds` of keys from their start, and says when it has got there. */
function roll(clock: SharedValue<number>, seconds: number, over: () => void) {
  'worklet'
  clock.set(0)
  clock.set(withTiming(seconds, { duration: seconds * 1000, easing: Easing.linear }, (finished) => {
    'worklet'
    if (finished === true) runOnJS(over)()
  }))
}

/** The stage a working face's player moves: the keys it draws from, and the clock that runs through them. */
function stageOn(keys: SharedValue<Keys>, clock: SharedValue<number>, rig: Rig): WorkStage {
  return {
    walk: (to, arrived) => {
      const end = rig[to]
      runOnUI(() => {
        'worklet'
        keys.set(walkTo(drawnAt(keys.get(), clock.get()), end, WAKE))
        roll(clock, WAKE, arrived)
      })()
    },
    play: (step, over) => {
      const track = stepKeys(rig, step)
      runOnUI(() => {
        'worklet'
        keys.set(track)
        roll(clock, track.seconds, over)
      })()
    },
    hold: () => cancelAnimation(clock),
  }
}

/**
 * Her face at work: the shared loop (see the client runtime's `busyFace`), and the dots
 * she writes behind.
 *
 * The loop is not declared keyframes, because it has to be cut short anywhere: for other
 * work, for the dots when she starts to write, and for the walk home when her turn ends.
 * One clock runs on the UI thread through the keys of the step being played. The body's
 * place is read off them as a view transform, each eye as the geometry of a rect, and the
 * outline as a step of its morph, every frame, by worklets. A change of plan is a walk
 * from what the keys draw at that moment, made on the same thread, so nothing jumps.
 * The JS thread only says what comes next, once every few seconds (see `createWorkPlayer`).
 * It may be late, because every step ends in the working pose and holds it.
 *
 * The dots stay the declared keyframes they were, on layers inside the body's
 * transform: the body's scale about its middle, three dots, and a wrapper per eye that
 * sinks it into the middle. They start as the walk to the working pose starts, so a
 * step that is cut short runs straight into the melt. On the way back they are swapped
 * for one pass home from where the plan says they are by then (see `meltAt`), and only
 * when that is over does the loop go on, or the face say it is home.
 *
 * She does not breathe, bob, glance or blink here; the loop is all of it. While
 * nobody can see her (see `useSeen`), the loop and the dots stand still.
 */
function WorkFace({ face, rig, size, play, action, foot, onHome }: {
  face: Face
  rig: Rig
  size: number
  play: Play
  /** What her turn is doing, which picks the loop's moves. */
  action: WorkAction
  /** Where she stands, when something is drawn under her. */
  foot: Foot | undefined
  /** The face has walked home, and may be swapped for the one at rest. */
  onHome: () => void
}) {
  const unit = size / BOX
  const middle = rig.head.c
  const [mx, my] = rig.middle
  // The keys the face draws from, and how many seconds into them it is.
  const stage = useSharedValue<Keys>(held(rig.home))
  const clock = useSharedValue(0)
  // A derived value, so the paths that read the step are worked out after it, in the same frame as the eyes.
  const step = useDerivedValue(() => morphStep(topAt(stage.get(), clock.get())))
  const sole = useMemo(() => (foot === undefined ? undefined : soleOf(rig.head)), [foot, rig])
  const placed = useAnimatedStyle(() => {
    const place = placeAt(stage.get(), clock.get(), middle, unit)
    let y = place.y
    if (foot !== undefined && sole !== undefined) {
      // However she leans, ducks or shrinks, her lowest point stays near where it rests.
      const by = lowestOf(sole, topAt(stage.get(), clock.get()), y / unit, place.lean, place.scale) - lowestOf(sole, 0, 0, 0, 1)
      y += (within(by, foot.up, foot.down) - by) * unit
    }
    return { transform: [{ translateX: place.x }, { translateY: y }, { rotate: `${place.lean.toFixed(3)}deg` }, { scale: place.scale }] }
  })

  const live = useSeen()
  const [player] = useState(() => createWorkPlayer(stageOn(stage, clock, rig)))
  const home = useEffectEvent(onHome)
  useEffect(() => player.direct({ play, action, live, onHome: () => home() }), [action, live, play, player])
  useEffect(() => () => player.stop(), [player])

  // The dots: playing, or on their way out from where they were. They are declared
  // keyframes, which React has to draw: on when she starts to write, and out from where
  // the plan has them when she stops.
  const [melt, setMelt] = useState<'on' | Melted>()
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const played = player.dotsAt()
      if (play === 'dots' && played === undefined) {
        player.dotsOn()
        setMelt('on')
      } else if (play !== 'dots' && played !== undefined) {
        player.dotsOut()
        setMelt(meltAt(meltPlan(rig), (played / 1000) * DOTS_RATE))
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [play, player, rig])

  const layers = useMemo(
    () => (melt === undefined ? undefined : melt === 'on' ? meltMotion(meltPlan(rig), unit) : leaveMotion(melt, unit)),
    [melt, rig, unit],
  )
  // The dots stand still unseen; their way out does not, being one short pass the loop waits for.
  const dotsHeld = melt === 'on' && !live ? HELD : undefined

  useEffect(() => {
    if (melt === undefined) return undefined
    if (melt === 'on') {
      // The dots' keyframes start when they are drawn, which is a little after they were asked for.
      if (player.dotsAt() !== undefined) player.dotsOn()
      return undefined
    }
    const timer = setTimeout(() => {
      if (player.dotsGone()) setMelt(undefined)
    }, DOTS_HOME_MS)
    return () => clearTimeout(timer)
  }, [melt, player])

  const drop = DOT.r * unit
  const core = rig.shapes[rig.shapes.length - 1]!
  return (
    <Animated.View style={[StyleSheet.absoluteFill, placed]}>
      <Animated.View style={[StyleSheet.absoluteFill, about(rig.middle), layers?.body, dotsHeld]}>
        <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
          <Body face={face} morph={{ shapes: rig.shapes, whole: rig.whole, step }} />
        </Svg>
      </Animated.View>
      {layers?.dots.map((motion, index) => (
        <Animated.View
          // A dot on its way out is a new view, so its one pass home starts when it is drawn.
          key={`${melt === 'on' ? 'on' : 'out'} ${index}`}
          pointerEvents="none"
          style={[
            styles.busyDot,
            { left: mx * unit - drop, top: my * unit - drop, width: drop * 2, height: drop * 2, borderRadius: drop, backgroundColor: face.bodyFill ?? colors.muted },
            motion,
            dotsHeld,
          ]}
        />
      ))}
      {([0, 1] as const).map((side) => (
        <Animated.View key={side} pointerEvents="none" style={[StyleSheet.absoluteFill, about(rig.eyes[side]), layers?.eyes[side], dotsHeld]}>
          <WorkEye clock={clock} core={core} face={face} side={side} size={size} stage={stage} step={step} />
        </Animated.View>
      ))}
    </Animated.View>
  )
}

/** How long a layer takes to ease to the first key of its move, and home again. */
const REST_MS = 240

/**
 * One layer of a state, as the styles its two views take. The outer view rests at the
 * move's first key and eases there; the inner one plays the loop measured from that
 * key. `arrived` is false for the first frame, so a face that has just been drawn
 * eases into its rest instead of being born there. A loop that never leaves home is
 * not played at all: a face that only turns to the reader may hold that for hours.
 */
function layerMotion(layer: Layer | undefined, arrived: boolean): { rest: Motion | null; loop: Motion | null } {
  if (layer === undefined) return { rest: null, loop: null }
  const keyframes: Record<string, { transform: Layer['rest']; animationTimingFunction: CSSAnimationTimingFunction }> = {}
  for (const [at, key] of Object.entries(layer.loop.keyframes)) keyframes[at] = { transform: key.transform, animationTimingFunction: curveOf(key.ease ?? 'ease-in-out') }
  const home = JSON.stringify(layer.home)
  const idle = Object.values(layer.loop.keyframes).every((key) => JSON.stringify(key.transform) === home)
  return {
    rest: {
      // The frames are plain data, so one module plans for every client; a view's own type is narrower.
      transform: (arrived ? layer.rest : layer.home) as unknown as ViewStyle['transform'],
      transitionProperty: 'transform',
      transitionDuration: REST_MS,
      transitionTimingFunction: easeInOut,
    },
    loop: idle ? null : {
      // The style type narrows a block's curve to a name; a curve object is what the keyframes runtime reads.
      animationName: keyframes as unknown as CSSAnimationKeyframes<ViewStyle>,
      animationDuration: layer.loop.duration,
      animationIterationCount: layer.loop.passes,
      animationTimingFunction: 'linear',
    },
  }
}

/** Whether a face has been drawn for a frame yet, so a layer eases into its rest instead of being born there. */
function useArrived() {
  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setArrived(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  return arrived
}

const frameOfFace = (face: Face) => frameOf(outlinePoints(
  face.body.filter((part) => typeof part === 'string'),
  face.body.filter((part) => typeof part !== 'string'),
), face.worn?.finish.reach)

const about = ([x, y]: readonly [number, number]) => ({ transformOrigin: [`${x}%`, `${y}%`, 0] as (string | number)[] })

/**
 * The body gesture of a moment, from the shared plan and sized for her silhouette, as
 * the layers around whatever draws the figure: the pose with its added eye move, or
 * her working face.
 */
function GestureLayers({ face, size, gesture, passes, foot, children }: { face: Face; size: number; gesture: GestureId; passes?: number; foot: Foot | undefined; children: ReactNode }) {
  const unit = size / BOX
  const arrived = useArrived()
  // A gesture that ends by itself plays out unseen, so it does not greet whoever comes back.
  const hold = useHeld()
  const held = passes === undefined ? hold : undefined
  const layers = useMemo(() => {
    const frame = frameOfFace(face)
    const planned = plan(gesture, frame)
    const moves = foot === undefined ? planned : standing(planned, frame.foot, foot)
    return { body: gestureFrames(moves, unit, passes), foot: moves.foot, middle: moves.middle }
  }, [face, foot, gesture, passes, unit])
  const fig = layerMotion(layers.body.fig, arrived)
  const turn = layerMotion(layers.body.turn, arrived)
  return (
    <Animated.View style={[StyleSheet.absoluteFill, about(layers.foot), fig.rest]}>
      <Animated.View style={[StyleSheet.absoluteFill, about(layers.foot), fig.loop, held]}>
        <Animated.View style={[StyleSheet.absoluteFill, about(layers.middle), turn.rest]}>
          <Animated.View style={[StyleSheet.absoluteFill, about(layers.middle), turn.loop, held]}>
            {children}
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  )
}

/**
 * A face in a state with a look of its own: the pose the library gave her eyes and a
 * small eye move added on top; the body gesture is played around it. She does not
 * breathe, bob or glance here: the gesture is the body's motion, and it means something.
 */
function StateFace({ face, size, look }: { face: Face; size: number; look: FaceLook }) {
  const unit = size / BOX
  const arrived = useArrived()
  const held = useHeld()
  const move = look.eyes
  const eyes = useMemo(() => {
    // From the middle of the pair, where the resting gaze leaves it, to the middle of the face.
    const toMiddle = frameOfFace(face).middle[0] - face.eyes.reduce((sum, eye) => sum + eye.cx, 0) / Math.max(face.eyes.length, 1)
    return new Map(face.eyes.map((eye) => [eye.wrap, move === 'toward' ? eyeFrames(towardStops(toMiddle), unit, EYE_MOVE_MS.toward) : undefined]))
  }, [face, move, unit])

  return (
    <>
      <Svg height={size} viewBox={`0 0 ${BOX} ${BOX}`} width={size}>
        <Body face={face} />
      </Svg>
      {face.eyes.map((eye) => {
        const added = layerMotion(eyes.get(eye.wrap), arrived)
        return (
          <Animated.View key={eye.wrap} pointerEvents="none" style={[StyleSheet.absoluteFill, added.rest]}>
            <Animated.View style={[StyleSheet.absoluteFill, added.loop, held]}>
              <EyeLayer eye={eye} face={face} size={size} still={false} />
            </Animated.View>
          </Animated.View>
        )
      })}
    </>
  )
}

const DOT_SCALE = [0.125, 0.15625, 0.1875]
const DOT_DELAY_MS = [0, 180, 360]

function ThoughtDots({ color, size }: { color: ColorValue; size: number }) {
  return (
    <View pointerEvents="none" style={[styles.dots, { top: -size * 0.1875, left: size * 0.75, gap: size * 0.0625 }]}>
      {DOT_SCALE.map((scale, index) => (
        <Dot color={color} delay={DOT_DELAY_MS[index] ?? 0} face={size} key={scale} side={size * scale} />
      ))}
    </View>
  )
}

const drift = cubicBezier(0.3, 0.7, 0.3, 1)

function driftKeyframes(face: number): CSSAnimationKeyframes<ViewStyle> {
  return {
    '0%': { opacity: 0, transform: [{ translateY: face * 0.125 }, { scale: 0.5 }], animationTimingFunction: drift },
    '30%': { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }], animationTimingFunction: drift },
    '75%': { opacity: 1, animationTimingFunction: drift },
    '100%': { opacity: 0, transform: [{ translateY: -face * 0.15625 }, { scale: 0.7 }] },
  } as unknown as CSSAnimationKeyframes<ViewStyle>
}

function Dot({ color, delay, face, side }: { color: ColorValue; delay: number; face: number; side: number }) {
  const still = useReducedMotion()
  const held = useHeld()
  const rise = useMemo<Motion | null>(
    () =>
      still
        ? null
        : {
            animationName: driftKeyframes(face),
            animationDuration: 1500,
            animationDelay: delay,
            animationIterationCount: 'infinite' as const,
            animationFillMode: 'backwards' as const,
          },
    [delay, face, still],
  )

  return <Animated.View style={[{ width: side, height: side, borderRadius: side, backgroundColor: color }, rise, held]} />
}

const styles = StyleSheet.create({
  dots: { position: 'absolute', flexDirection: 'row', alignItems: 'flex-end' },
  busyDot: { position: 'absolute' },
})

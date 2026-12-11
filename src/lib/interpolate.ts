// Sample a manual track at time t. Easing is the curve on the keyframe being arrived at.

import { readId } from './gradient'

// Prototype preset springs. Motion keeps bounce = 1 − damping ratio, and caps the ratio at 1.
const SPRING_PRESET_PHYSICS = {
  GENTLE: { mass: 1, stiffness: 100, damping: 15 },
  QUICK: { mass: 1, stiffness: 300, damping: 20 },
  BOUNCY: { mass: 1, stiffness: 600, damping: 15 },
  SLOW: { mass: 1, stiffness: 80, damping: 20 },
} as const

// Position error left at the end of a segment. Figma's settle tolerance; the duration fit itself is not published.
const SPRING_REST = 0.001

// Prototype curves, used only when the keyframe does not carry easingFunctionCubicBezier.
// Ease in/out are the prototype panel curves. The back curves are the cubic-bezier presets.
const PRESET_BEZIER: Partial<Record<MotionEasing['type'], EasingFunctionBezier>> = {
  LINEAR: { x1: 0, y1: 0, x2: 1, y2: 1 },
  EASE_IN: { x1: 0.42, y1: 0, x2: 1, y2: 1 },
  EASE_OUT: { x1: 0, y1: 0, x2: 0.58, y2: 1 },
  EASE_IN_AND_OUT: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
  EASE_IN_BACK: { x1: 0.36, y1: 0, x2: 0.66, y2: -0.56 },
  EASE_OUT_BACK: { x1: 0.34, y1: 1.56, x2: 0.64, y2: 1 },
  EASE_IN_AND_OUT_BACK: { x1: 0.68, y1: -0.6, x2: 0.32, y2: 1.6 },
}

const OPERATIONS = ['SET', 'OFFSET', 'SCALE'] as const

export const MAX_FRAMES = 100_000

export const FRAME_LIMIT_TEXT = `This timeline would export more than ${MAX_FRAMES} frames. Lower the frame rate or shorten the timeline.`

export function frameCount(duration: number, fps: number): number {
  if (!Number.isFinite(duration) || !Number.isFinite(fps) || duration <= 0 || fps <= 0) return 0
  let count = 0
  while (count / fps < duration) {
    count += 1
    if (count > MAX_FRAMES) return count
  }
  return count
}

export function sampleTimes(duration: number, fps: number): number[] {
  const count = frameCount(duration, fps)
  if (count > MAX_FRAMES) throw new Error(FRAME_LIMIT_TEXT)
  const times: number[] = []
  for (let index = 0; index < count; index += 1) times.push(index / fps)
  return times
}

export function assertEasingSupported(easing: MotionEasing | VariableAlias, where: string): void {
  if (easing.type === 'VARIABLE_ALIAS') {
    throw new Error(`${where} uses a variable alias for easing. Export stopped.`)
  }
  if (isSpringType(easing.type)) {
    assertSpring(easing, where)
    return
  }
  if (easing.type === 'CUSTOM_CUBIC_BEZIER' && !easing.easingFunctionCubicBezier) {
    throw new Error(`${where} is a custom cubic bezier with no control points.`)
  }
  if (easing.type === 'HOLD' || easing.type in PRESET_BEZIER || easing.type === 'CUSTOM_CUBIC_BEZIER') {
    return
  }
  throw new Error(`${where} uses unsupported easing ${easing.type}.`)
}

export function sampleBinding(binding: KeyframeBinding, time: number, where: string): KeyframeValue {
  const segments = sequentialSegments(binding)
  if (segments) return sampleSegment(segments, binding.baseValue, time, where)
  let value = binding.baseValue
  for (const operation of OPERATIONS) {
    for (const track of binding.tracks) {
      if (track.keyframeOperation !== operation) continue
      value = combine(operation, value, sampleTrack(track, time, where), where)
    }
  }
  return value
}

export function expectFloat(value: KeyframeValue, where: string): number {
  if (value.type !== 'FLOAT') throw new Error(`${where} is ${value.type}, expected a number.`)
  return value.value
}

export function expectVector(value: KeyframeValue, where: string): Vector {
  if (value.type !== 'VECTOR') throw new Error(`${where} is ${value.type}, expected a vector.`)
  return value.value
}

export function expectColor(value: KeyframeValue, where: string): RGBA {
  if (value.type !== 'COLOR') throw new Error(`${where} is ${value.type}, expected a color.`)
  return value.value
}

// Tracks that meet end-to-start are one animation split into segments. Figma stores each
// segment's times from 0, so a later segment is shifted to start when the previous one ends.
// Stacking those (SCALE multiplies) plays every segment at once. Sample only the segment under t.
function sequentialSegments(binding: KeyframeBinding): PlacedSegment[] | null {
  const tracks = binding.tracks
  if (tracks.length < 2 || !Number.isFinite(binding.timelineDuration) || binding.timelineDuration <= 0) return null
  const frames = tracks.map(sortedFrames)
  if (frames.some((list) => list.length < 2)) return null
  for (let index = 0; index < frames.length - 1; index += 1) {
    const previous = frames[index]?.[frames[index].length - 1]
    const next = frames[index + 1]?.[0]
    if (!previous || !next || !sameKeyframeValue(previous.value, next.value)) return null
  }
  const placed: PlacedSegment[] = []
  let cursor = frames[0]?.[0]?.timelinePosition ?? 0
  for (let index = 0; index < tracks.length; index += 1) {
    const list = frames[index]
    const track = tracks[index]
    const localStart = list?.[0]?.timelinePosition
    const localEnd = list?.[list.length - 1]?.timelinePosition
    if (!track || localStart === undefined || localEnd === undefined) return null
    const offset = localStart < cursor - SEGMENT_GAP ? cursor - localStart : 0
    placed.push({ track, offset })
    cursor = Math.max(cursor, localEnd + offset)
  }
  if (cursor > binding.timelineDuration + SEGMENT_GAP) return null
  return placed
}

function sampleSegment(
  segments: PlacedSegment[],
  base: KeyframeValue,
  time: number,
  where: string,
): KeyframeValue {
  let active = segments[0]
  for (const segment of segments) {
    const start = sortedFrames(segment.track)[0]?.timelinePosition
    if (start === undefined || !active) continue
    if (time >= start + segment.offset - SEGMENT_GAP) active = segment
  }
  if (!active) throw new Error(`${where} has a track with no keyframes.`)
  return combine(active.track.keyframeOperation, base, sampleTrack(active.track, time - active.offset, where), where)
}

interface PlacedSegment {
  track: ManualKeyframeTrack
  offset: number
}

const SEGMENT_GAP = 1e-4

function sortedFrames(track: ManualKeyframeTrack): ManualKeyframe[] {
  return [...track.keyframes].sort((a, b) => a.timelinePosition - b.timelinePosition)
}

function sameKeyframeValue(a: KeyframeValue, b: KeyframeValue): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'FLOAT' && b.type === 'FLOAT') return near(a.value, b.value)
  if (a.type === 'VECTOR' && b.type === 'VECTOR') return near(a.value.x, b.value.x) && near(a.value.y, b.value.y)
  if (a.type === 'COLOR' && b.type === 'COLOR') return sameColor(a.value, b.value)
  if (a.type === 'LINE' && b.type === 'LINE') {
    return near(a.value.x, b.value.x) && near(a.value.y, b.value.y) && near(a.value.x2, b.value.x2) && near(a.value.y2, b.value.y2)
  }
  if (a.type === 'CIRCLE' && b.type === 'CIRCLE') {
    return near(a.value.x, b.value.x) && near(a.value.y, b.value.y) && near(a.value.radius, b.value.radius)
  }
  if (a.type === 'CIRCLE_POINT' && b.type === 'CIRCLE_POINT') {
    return (
      near(a.value.x, b.value.x) &&
      near(a.value.y, b.value.y) &&
      near(a.value.radius, b.value.radius) &&
      near(a.value.angle, b.value.angle)
    )
  }
  if (a.type === 'COLOR_POINT' && b.type === 'COLOR_POINT') {
    return near(a.value.x, b.value.x) && near(a.value.y, b.value.y) && sameColor(a.value.color, b.value.color) && readId(a.value) === readId(b.value)
  }
  if (a.type === 'BOOL' && b.type === 'BOOL') return a.value === b.value
  if (a.type === 'TEXT_DATA' && b.type === 'TEXT_DATA') return a.value === b.value
  return false
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= SEGMENT_GAP * Math.max(1, Math.abs(a), Math.abs(b))
}

function sampleTrack(track: ManualKeyframeTrack, time: number, where: string): KeyframeValue {
  const frames = sortedFrames(track)
  if (frames.length === 0) throw new Error(`${where} has a track with no keyframes.`)
  const first = frames[0]
  if (time <= first.timelinePosition) return first.value
  const last = frames[frames.length - 1]
  if (time >= last.timelinePosition) return last.value

  let nextIndex = 0
  while (nextIndex < frames.length && frames[nextIndex].timelinePosition <= time) nextIndex += 1
  const previous = frames[nextIndex - 1]
  const next = frames[nextIndex]
  if (!previous || !next) return (previous ?? first).value
  if (next.easing.type === 'HOLD') return previous.value

  const span = next.timelinePosition - previous.timelinePosition
  const u = span === 0 ? 0 : clamp(time - previous.timelinePosition, 0, span) / span
  return lerp(previous.value, next.value, applyEasing(next.easing, u), where)
}

function applyEasing(easing: MotionEasing | VariableAlias, u: number): number {
  assertEasingSupported(easing, 'Easing')
  if (easing.type === 'VARIABLE_ALIAS' || easing.type === 'HOLD') return 0
  if (isSpringType(easing.type)) return springProgress(springBounce(easing), u)
  const bezier = easing.easingFunctionCubicBezier ?? PRESET_BEZIER[easing.type]
  if (!bezier) return u
  return cubicBezierY(clamp(u, 0, 1), bezier)
}

type SpringPreset = keyof typeof SPRING_PRESET_PHYSICS

function isSpringType(type: string): type is SpringPreset | 'CUSTOM_SPRING' {
  return type === 'CUSTOM_SPRING' || type in SPRING_PRESET_PHYSICS
}

function assertSpring(easing: MotionEasing, where: string): void {
  const bounce = easing.easingFunctionSpring?.bounce
  if (bounce === undefined) {
    if (easing.type === 'CUSTOM_SPRING') throw new Error(`${where} is a custom spring with no bounce.`)
    return
  }
  if (!Number.isFinite(bounce) || bounce < 0 || bounce > 1) {
    throw new Error(`${where} has spring bounce ${bounce}, which must be from 0 to 1.`)
  }
}

function springBounce(easing: MotionEasing): number {
  const bounce = easing.easingFunctionSpring?.bounce
  if (bounce !== undefined) return bounce
  if (isSpringType(easing.type) && easing.type !== 'CUSTOM_SPRING') {
    return bounceFromPhysics(SPRING_PRESET_PHYSICS[easing.type])
  }
  throw new Error('Custom spring is missing bounce.')
}

function bounceFromPhysics(spring: { mass: number; stiffness: number; damping: number }): number {
  const ratio = spring.damping / (2 * Math.sqrt(spring.stiffness * spring.mass))
  return 1 - Math.min(ratio, 1)
}

// Unit spring from 0 to 1, released from rest. Overshoot is not clamped.
// Frequency makes the error envelope SPRING_REST at u = 1, so the shape depends only on bounce.
function springProgress(bounce: number, u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  const zeta = 1 - bounce
  if (zeta >= 1) return criticallyDamped(u)
  if (zeta <= 0) return 1 - Math.cos(2 * Math.PI * u)
  const omega = -Math.log(SPRING_REST * Math.sqrt(1 - zeta * zeta)) / zeta
  const damped = omega * Math.sqrt(1 - zeta * zeta)
  const decay = Math.exp(-zeta * omega * u)
  const offset = decay * (Math.cos(damped * u) + ((zeta * omega) / damped) * Math.sin(damped * u))
  return 1 - offset
}

const CRITICAL_OMEGA = solveCriticalOmega()

function criticallyDamped(u: number): number {
  return 1 - Math.exp(-CRITICAL_OMEGA * u) * (1 + CRITICAL_OMEGA * u)
}

function solveCriticalOmega(): number {
  let omega = 9
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const decay = Math.exp(-omega)
    const error = decay * (1 + omega) - SPRING_REST
    const slope = -omega * decay
    if (slope === 0) break
    omega -= error / slope
  }
  return omega
}

function combine(
  operation: (typeof OPERATIONS)[number],
  base: KeyframeValue,
  sample: KeyframeValue,
  where: string,
): KeyframeValue {
  if (operation === 'SET') return sample
  if (base.type !== sample.type) {
    throw new Error(`${where} cannot ${operation} ${base.type} with ${sample.type}.`)
  }
  if (base.type === 'FLOAT' && sample.type === 'FLOAT') {
    const value = operation === 'OFFSET' ? base.value + sample.value : base.value * sample.value
    return { type: 'FLOAT', value }
  }
  if (base.type === 'VECTOR' && sample.type === 'VECTOR') {
    return {
      type: 'VECTOR',
      value: {
        x: operation === 'OFFSET' ? base.value.x + sample.value.x : base.value.x * sample.value.x,
        y: operation === 'OFFSET' ? base.value.y + sample.value.y : base.value.y * sample.value.y,
      },
    }
  }
  if (base.type === 'COLOR' && sample.type === 'COLOR') {
    return { type: 'COLOR', value: mixColor(operation, base.value, sample.value) }
  }
  // Gradient values interpolate here. The export path does not write them; see sequence.ts.
  if (base.type === 'LINE' && sample.type === 'LINE') {
    return {
      type: 'LINE',
      value: {
        x: mix(operation, base.value.x, sample.value.x),
        y: mix(operation, base.value.y, sample.value.y),
        x2: mix(operation, base.value.x2, sample.value.x2),
        y2: mix(operation, base.value.y2, sample.value.y2),
      },
    }
  }
  if (base.type === 'CIRCLE' && sample.type === 'CIRCLE') {
    return {
      type: 'CIRCLE',
      value: {
        x: mix(operation, base.value.x, sample.value.x),
        y: mix(operation, base.value.y, sample.value.y),
        radius: mix(operation, base.value.radius, sample.value.radius),
      },
    }
  }
  if (base.type === 'CIRCLE_POINT' && sample.type === 'CIRCLE_POINT') {
    return {
      type: 'CIRCLE_POINT',
      value: {
        x: mix(operation, base.value.x, sample.value.x),
        y: mix(operation, base.value.y, sample.value.y),
        radius: mix(operation, base.value.radius, sample.value.radius),
        angle: mix(operation, base.value.angle, sample.value.angle),
      },
    }
  }
  if (base.type === 'COLOR_POINT' && sample.type === 'COLOR_POINT') {
    return {
      type: 'COLOR_POINT',
      value: {
        x: mix(operation, base.value.x, sample.value.x),
        y: mix(operation, base.value.y, sample.value.y),
        color: mixColor(operation, base.value.color, sample.value.color),
      },
    }
  }
  throw new Error(`${where} cannot ${operation} ${base.type} values.`)
}

function lerp(start: KeyframeValue, end: KeyframeValue, amount: number, where: string): KeyframeValue {
  if (start.type !== end.type) {
    throw new Error(`${where} keyframes mix ${start.type} and ${end.type}.`)
  }
  if (start.type === 'FLOAT' && end.type === 'FLOAT') {
    return { type: 'FLOAT', value: start.value + (end.value - start.value) * amount }
  }
  if (start.type === 'VECTOR' && end.type === 'VECTOR') {
    return {
      type: 'VECTOR',
      value: {
        x: start.value.x + (end.value.x - start.value.x) * amount,
        y: start.value.y + (end.value.y - start.value.y) * amount,
      },
    }
  }
  if (start.type === 'COLOR' && end.type === 'COLOR') {
    return { type: 'COLOR', value: lerpColor(start.value, end.value, amount) }
  }
  if (start.type === 'LINE' && end.type === 'LINE') {
    return {
      type: 'LINE',
      value: {
        x: lerpNumber(start.value.x, end.value.x, amount),
        y: lerpNumber(start.value.y, end.value.y, amount),
        x2: lerpNumber(start.value.x2, end.value.x2, amount),
        y2: lerpNumber(start.value.y2, end.value.y2, amount),
      },
    }
  }
  if (start.type === 'CIRCLE' && end.type === 'CIRCLE') {
    return {
      type: 'CIRCLE',
      value: {
        x: lerpNumber(start.value.x, end.value.x, amount),
        y: lerpNumber(start.value.y, end.value.y, amount),
        radius: lerpNumber(start.value.radius, end.value.radius, amount),
      },
    }
  }
  if (start.type === 'CIRCLE_POINT' && end.type === 'CIRCLE_POINT') {
    return {
      type: 'CIRCLE_POINT',
      value: {
        x: lerpNumber(start.value.x, end.value.x, amount),
        y: lerpNumber(start.value.y, end.value.y, amount),
        radius: lerpNumber(start.value.radius, end.value.radius, amount),
        angle: lerpNumber(start.value.angle, end.value.angle, amount),
      },
    }
  }
  if (start.type === 'COLOR_POINT' && end.type === 'COLOR_POINT') {
    return {
      type: 'COLOR_POINT',
      value: {
        x: lerpNumber(start.value.x, end.value.x, amount),
        y: lerpNumber(start.value.y, end.value.y, amount),
        color: lerpColor(start.value.color, end.value.color, amount),
      },
    }
  }
  if (
    (start.type === 'BOOL' && end.type === 'BOOL') ||
    (start.type === 'TEXT_DATA' && end.type === 'TEXT_DATA')
  ) {
    return amount >= 1 ? end : start
  }
  throw new Error(`${where} uses ${start.type}, which this step does not interpolate.`)
}

function mix(operation: 'OFFSET' | 'SCALE', base: number, sample: number): number {
  return operation === 'OFFSET' ? base + sample : base * sample
}

function mixColor(operation: 'OFFSET' | 'SCALE', base: RGBA, sample: RGBA): RGBA {
  return {
    r: mix(operation, base.r, sample.r),
    g: mix(operation, base.g, sample.g),
    b: mix(operation, base.b, sample.b),
    a: mix(operation, base.a, sample.a),
  }
}

function lerpNumber(start: number, end: number, amount: number): number {
  return start + (end - start) * amount
}

function lerpColor(start: RGBA, end: RGBA, amount: number): RGBA {
  return {
    r: lerpNumber(start.r, end.r, amount),
    g: lerpNumber(start.g, end.g, amount),
    b: lerpNumber(start.b, end.b, amount),
    a: lerpNumber(start.a, end.a, amount),
  }
}

function sameColor(a: RGBA, b: RGBA): boolean {
  return near(a.r, b.r) && near(a.g, b.g) && near(a.b, b.b) && near(a.a, b.a)
}

function cubicBezierY(u: number, bezier: EasingFunctionBezier): number {
  if (u <= 0) return 0
  if (u >= 1) return 1
  if (bezier.x1 === bezier.y1 && bezier.x2 === bezier.y2) return u
  return bezierComponent(solveBezierT(u, bezier.x1, bezier.x2), bezier.y1, bezier.y2)
}

function solveBezierT(u: number, x1: number, x2: number): number {
  let t = u
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const slope = bezierSlope(t, x1, x2)
    if (Math.abs(slope) < 1e-3) break
    const next = t - (bezierComponent(t, x1, x2) - u) / slope
    if (!Number.isFinite(next)) break
    t = next
    if (Math.abs(bezierComponent(t, x1, x2) - u) < 1e-7) return clamp(t, 0, 1)
  }
  if (t >= 0 && t <= 1 && Math.abs(bezierComponent(t, x1, x2) - u) < 1e-5) return t
  return bisectBezierT(u, x1, x2)
}

function bisectBezierT(u: number, x1: number, x2: number): number {
  let low = 0
  let high = 1
  let t = u
  for (let iteration = 0; iteration < 32; iteration += 1) {
    t = (low + high) / 2
    const x = bezierComponent(t, x1, x2)
    if (Math.abs(x - u) < 1e-7) return t
    if (x < u) low = t
    else high = t
  }
  return t
}

function bezierComponent(t: number, p1: number, p2: number): number {
  const a = 1 - 3 * p2 + 3 * p1
  const b = 3 * p2 - 6 * p1
  const c = 3 * p1
  return ((a * t + b) * t + c) * t
}

function bezierSlope(t: number, p1: number, p2: number): number {
  const a = 1 - 3 * p2 + 3 * p1
  const b = 3 * p2 - 6 * p1
  const c = 3 * p1
  return 3 * a * t * t + 2 * b * t + c
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

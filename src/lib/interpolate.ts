// Sample a manual track at time t. Easing is the curve on the keyframe being arrived at.

const SPRING = new Set(['GENTLE', 'QUICK', 'BOUNCY', 'SLOW', 'CUSTOM_SPRING'])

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
  if (SPRING.has(easing.type)) {
    throw new Error(`${where} uses spring easing (${easing.type}). Springs are not exported in this step.`)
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

function sampleTrack(track: ManualKeyframeTrack, time: number, where: string): KeyframeValue {
  const frames = [...track.keyframes].sort((a, b) => a.timelinePosition - b.timelinePosition)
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
  const bezier = easing.easingFunctionCubicBezier ?? PRESET_BEZIER[easing.type]
  if (!bezier) return u
  return cubicBezierY(clamp(u, 0, 1), bezier)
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
    return {
      type: 'COLOR',
      value: {
        r: operation === 'OFFSET' ? base.value.r + sample.value.r : base.value.r * sample.value.r,
        g: operation === 'OFFSET' ? base.value.g + sample.value.g : base.value.g * sample.value.g,
        b: operation === 'OFFSET' ? base.value.b + sample.value.b : base.value.b * sample.value.b,
        a: operation === 'OFFSET' ? base.value.a + sample.value.a : base.value.a * sample.value.a,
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
    return {
      type: 'COLOR',
      value: {
        r: start.value.r + (end.value.r - start.value.r) * amount,
        g: start.value.g + (end.value.g - start.value.g) * amount,
        b: start.value.b + (end.value.b - start.value.b) * amount,
        a: start.value.a + (end.value.a - start.value.a) * amount,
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

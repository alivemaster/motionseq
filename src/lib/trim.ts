// Cubic arc length by adaptive de Casteljau subdivision. Split while the control polygon
// is longer than the chord, then take their average. A fixed sample count is not the length.
// Segment tangents are offsets from their vertices, not absolute control points.

const CHORD_GAP = 1e-4
const MAX_DEPTH = 16

export interface TrimPoint {
  readonly x: number
  readonly y: number
  readonly strokeCap?: StrokeCap
  readonly strokeJoin?: StrokeJoin
  readonly cornerRadius?: number
  readonly handleMirroring?: HandleMirroring
}

export interface TrimSegment {
  readonly start: number
  readonly end: number
  readonly tangentStart?: TrimPoint
  readonly tangentEnd?: TrimPoint
}

export interface TrimNetwork {
  readonly vertices: readonly TrimPoint[]
  readonly segments: readonly TrimSegment[]
}

export interface TrimmedNetwork {
  vertices: {
    x: number
    y: number
    strokeCap?: StrokeCap
    strokeJoin?: StrokeJoin
    cornerRadius?: number
    handleMirroring?: HandleMirroring
  }[]
  segments: {
    start: number
    end: number
    tangentStart?: { x: number; y: number }
    tangentEnd?: { x: number; y: number }
  }[]
}

export interface TrimStep {
  segment: number
  from: number
  to: number
}

interface Cubic {
  p0: TrimPoint
  p1: TrimPoint
  p2: TrimPoint
  p3: TrimPoint
}

interface DirectedCubic extends Cubic {
  length: number
}

interface Link {
  segment: number
  other: number
}

interface Span {
  a: number
  b: number
}

const SPAN_GAP = 1e-4
const POINT_MATCH = 0.05

export function singleContour(network: TrimNetwork): { endpoints: number[] } | string {
  const { vertices, segments } = network
  if (segments.length === 0) return 'has no contour and cannot take path trim.'
  const degree = vertices.map(() => 0)
  const adjacent: number[][] = vertices.map(() => [])
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    if (!segment || !validIndex(segment.start, vertices.length) || !validIndex(segment.end, vertices.length)) {
      return 'has a segment that does not reference a vertex and cannot take path trim.'
    }
    // A loop segment counts twice at its only vertex. Read each side after the other write.
    degree[segment.start] = (degree[segment.start] ?? 0) + 1
    degree[segment.end] = (degree[segment.end] ?? 0) + 1
    adjacent[segment.start]?.push(index)
    adjacent[segment.end]?.push(index)
  }

  const seen = segments.map(() => false)
  let contours = 0
  let endpoints: number[] = []
  for (let index = 0; index < segments.length; index += 1) {
    if (seen[index]) continue
    contours += 1
    const local: number[] = []
    const visited = new Set<number>()
    const stack = [index]
    seen[index] = true
    while (stack.length > 0) {
      const current = stack.pop()
      const segment = current === undefined ? undefined : segments[current]
      if (!segment) continue
      for (const vertex of [segment.start, segment.end]) {
        if (!visited.has(vertex)) {
          visited.add(vertex)
          const count = degree[vertex] ?? 0
          if (count > 2) return 'has a branching contour and cannot take path trim.'
          if (count === 1) local.push(vertex)
        }
        for (const next of adjacent[vertex] ?? []) {
          if (seen[next]) continue
          seen[next] = true
          stack.push(next)
        }
      }
    }
    if (local.length !== 0 && local.length !== 2) return 'has a branching contour and cannot take path trim.'
    endpoints = local
  }
  if (contours > 1) {
    return `has ${contours} contours. Path trim on multiple contours stops until a preview shows whether each contour uses the same trim or the trim walks the whole network.`
  }
  return { endpoints }
}

// Direction follows vectorPaths. The first M is the start. The next command's endpoint picks
// which way to leave that vertex, so a closed loop does not depend on segment order.
export function trimOrder(network: TrimNetwork, pathData: string, where: string): TrimStep[] {
  const ends = pathEnds(pathData, where)
  const start = nearestVertex(network, ends.start, where)
  const next = nearestVertex(network, ends.next, where)
  const links = linksOf(network)
  const used = network.segments.map(() => false)
  const order: TrimStep[] = []
  let current = start
  for (let step = 0; step < network.segments.length; step += 1) {
    const choices = (links[current] ?? []).filter((link) => !used[link.segment])
    if (choices.length === 0) break
    let link: Link | undefined
    if (step === 0) link = choices.find((item) => item.other === next)
    else if (choices.length === 1) link = choices[0]
    if (!link) throw new Error(`${where} path order could not be read.`)
    used[link.segment] = true
    order.push({ segment: link.segment, from: current, to: link.other })
    current = link.other
  }
  if (order.length !== network.segments.length) throw new Error(`${where} path order could not be read.`)
  return order
}

// start and end are fractions of the path, already clamped, and end is not below start.
// Dashes are laid out on the whole path first. Figma scales an integer number of cycles to the
// length and leaves a half dash at each end. The window then clips those spans. Each span is its
// own subpath, so the caller clears dashPattern instead of dashing the pieces again.
export function trimStroke(
  network: TrimNetwork,
  order: readonly TrimStep[],
  start: number,
  end: number,
  dash: readonly number[],
  where: string,
): TrimmedNetwork | null {
  const cubics = order.map((step) => cubicThrough(network, step, where))
  const length = cubics.reduce((sum, cubic) => sum + cubic.length, 0)
  if (!(length > 0)) return null
  const from = start * length
  const to = end * length
  if (!(to - from > SPAN_GAP)) return null
  const spans = dashSpans(length, dash).flatMap((span) => {
    const a = Math.max(span.a, from)
    const b = Math.min(span.b, to)
    return b - a > SPAN_GAP ? [{ a, b }] : []
  })
  const chains = spans.map((span) => sliceSpan(cubics, span.a, span.b, where)).filter((chain) => chain.length > 0)
  if (chains.length === 0) return null
  return chainsToNetwork(chains)
}

function linksOf(network: TrimNetwork): Link[][] {
  const links: Link[][] = network.vertices.map(() => [])
  network.segments.forEach((segment, index) => {
    if (!segment || !validIndex(segment.start, network.vertices.length) || !validIndex(segment.end, network.vertices.length)) return
    links[segment.start]?.push({ segment: index, other: segment.end })
    if (segment.start !== segment.end) links[segment.end]?.push({ segment: index, other: segment.start })
  })
  return links
}

function pathEnds(data: string, where: string): { start: TrimPoint; next: TrimPoint } {
  const tokens = tokenizePath(data)
  let index = 0
  let command = ''
  let start: TrimPoint | null = null
  let next: TrimPoint | null = null
  const read = (): number => {
    const value = tokens[index]
    index += 1
    if (typeof value !== 'number') throw new Error(`${where} path order could not be read.`)
    return value
  }
  while (index < tokens.length && !next) {
    const token = tokens[index]
    if (typeof token === 'string') {
      command = token
      index += 1
    } else if (command === '') {
      throw new Error(`${where} path order could not be read.`)
    }
    if (command === 'M') {
      const point = { x: read(), y: read() }
      if (!start) start = point
      if (typeof tokens[index] === 'number') command = 'L'
      continue
    }
    if (command === 'L') {
      next = { x: read(), y: read() }
      continue
    }
    if (command === 'C') {
      read()
      read()
      read()
      read()
      next = { x: read(), y: read() }
      continue
    }
    if (command === 'Q') {
      read()
      read()
      next = { x: read(), y: read() }
      continue
    }
    if (command === 'Z') {
      command = ''
      continue
    }
    throw new Error(`${where} path order could not be read.`)
  }
  if (!start || !next) throw new Error(`${where} path order could not be read.`)
  return { start, next }
}

function tokenizePath(data: string): (string | number)[] {
  const tokens: (string | number)[] = []
  for (const match of data.matchAll(/([MLCQZ])|([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/g)) {
    const word = match[1]
    const number = match[2]
    if (word) tokens.push(word)
    else if (number) tokens.push(Number(number))
  }
  return tokens
}

function nearestVertex(network: TrimNetwork, point: TrimPoint, where: string): number {
  let best = -1
  let bestDistance = Infinity
  network.vertices.forEach((vertex, index) => {
    const gap = distance(vertex, point)
    if (gap < bestDistance) {
      best = index
      bestDistance = gap
    }
  })
  if (best < 0 || bestDistance > POINT_MATCH) throw new Error(`${where} path order could not be read.`)
  return best
}

function cubicThrough(network: TrimNetwork, step: TrimStep, where: string): DirectedCubic {
  const segment = network.segments[step.segment]
  if (!segment) throw new Error(`${where} path order could not be read.`)
  const from = vertexAt(network, step.from, where)
  const to = vertexAt(network, step.to, where)
  const forward = segment.start === step.from
  const backward = segment.end === step.from && segment.start !== step.from
  if (!forward && !backward) throw new Error(`${where} path order could not be read.`)
  const outgoing = offsetAt(forward ? segment.tangentStart : segment.tangentEnd, where)
  const incoming = offsetAt(forward ? segment.tangentEnd : segment.tangentStart, where)
  const cubic: Cubic = {
    p0: from,
    p1: { x: from.x + outgoing.x, y: from.y + outgoing.y },
    p2: { x: to.x + incoming.x, y: to.y + incoming.y },
    p3: to,
  }
  return { ...cubic, length: cubicLength(cubic, where, 0) }
}

function dashSpans(length: number, pattern: readonly number[]): Span[] {
  const doubled = pattern.length % 2 === 1 ? [...pattern, ...pattern] : [...pattern]
  const cycle = doubled.reduce((sum, value) => sum + value, 0)
  if (doubled.length === 0 || !(cycle > 0) || !(length > 0)) return [{ a: 0, b: length }]
  let copies = Math.floor(length / cycle + 1e-9)
  if (copies < 1) copies = 1
  const scale = length / (copies * cycle)
  const scaled = doubled.map((value) => value * scale)
  const raw: Span[] = []
  let cursor = 0
  for (let copy = 0; copy < copies; copy += 1) {
    for (let index = 0; index < scaled.length; index += 1) {
      const width = scaled[index] ?? 0
      if (index % 2 === 0 && width > SPAN_GAP) raw.push({ a: cursor, b: cursor + width })
      cursor += width
    }
  }
  const shift = (scaled[0] ?? 0) / 2
  const shifted = shift > SPAN_GAP ? shiftSpans(raw, shift, length) : raw
  return shifted.filter((span) => span.b - span.a > SPAN_GAP).sort((left, right) => left.a - right.a)
}

function shiftSpans(spans: readonly Span[], shift: number, length: number): Span[] {
  const out: Span[] = []
  for (const span of spans) {
    const a = span.a - shift
    const b = span.b - shift
    if (a >= 0) out.push({ a, b: Math.min(b, length) })
    else if (b <= 0) out.push({ a: a + length, b: b + length })
    else {
      out.push({ a: a + length, b: length })
      out.push({ a: 0, b })
    }
  }
  return out
}

function sliceSpan(cubics: readonly DirectedCubic[], a: number, b: number, where: string): DirectedCubic[] {
  const out: DirectedCubic[] = []
  let cursor = 0
  for (const cubic of cubics) {
    const next = cursor + cubic.length
    const from = Math.max(a, cursor)
    const to = Math.min(b, next)
    if (cubic.length > 0 && to - from > SPAN_GAP) {
      out.push(sliceCubic(cubic, (from - cursor) / cubic.length, (to - cursor) / cubic.length, where))
    }
    cursor = next
    if (cursor >= b - SPAN_GAP) break
  }
  return out
}

// A cubic with both handles collapsed is straight, but t is not arc length.
// t = 0.25 sits at 15.625% of that line, so a zero-tangent span is cut by geometry.
function sliceCubic(cubic: DirectedCubic, u0: number, u1: number, where: string): DirectedCubic {
  const start = Math.min(Math.max(u0, 0), 1)
  const end = Math.min(Math.max(u1, 0), 1)
  if (start <= 0 && end >= 1) return cubic
  if (isLine(cubic)) {
    const p0 = start <= 0 ? cubic.p0 : lerp(cubic.p0, cubic.p3, start)
    const p3 = end >= 1 ? cubic.p3 : lerp(cubic.p0, cubic.p3, end)
    return {
      p0,
      p1: { x: p0.x, y: p0.y },
      p2: { x: p3.x, y: p3.y },
      p3,
      length: Math.max(0, end - start) * cubic.length,
    }
  }
  const t0 = start <= 0 ? 0 : parameterAt(cubic, start, where)
  const t1 = end >= 1 ? 1 : parameterAt(cubic, end, where)
  const cut = t0 <= 0 ? cubic : splitAt(cubic, t0).right
  const span = t0 >= 1 ? 1 : (t1 - t0) / (1 - t0)
  const left = span >= 1 ? cut : splitAt(cut, span).left
  return {
    p0: t0 <= 0 ? cubic.p0 : left.p0,
    p1: left.p1,
    p2: left.p2,
    p3: t1 >= 1 ? cubic.p3 : left.p3,
    length: Math.max(0, end - start) * cubic.length,
  }
}

function isLine(cubic: Cubic): boolean {
  return distance(cubic.p0, cubic.p1) <= 1e-6 && distance(cubic.p2, cubic.p3) <= 1e-6
}

function parameterAt(cubic: DirectedCubic, fraction: number, where: string): number {
  const target = fraction * cubic.length
  let low = 0
  let high = 1
  for (let step = 0; step < 24; step += 1) {
    const mid = (low + high) / 2
    const measured = cubicLength(splitAt(cubic, mid).left, where, 0)
    if (measured < target) low = mid
    else high = mid
  }
  return (low + high) / 2
}

function splitAt(cubic: Cubic, t: number): { left: Cubic; right: Cubic } {
  const { p0, p1, p2, p3 } = cubic
  const q0 = lerp(p0, p1, t)
  const q1 = lerp(p1, p2, t)
  const q2 = lerp(p2, p3, t)
  const r0 = lerp(q0, q1, t)
  const r1 = lerp(q1, q2, t)
  const mid = lerp(r0, r1, t)
  return {
    left: { p0, p1: q0, p2: r0, p3: mid },
    right: { p0: mid, p1: r1, p2: q2, p3 },
  }
}

function lerp(a: TrimPoint, b: TrimPoint, t: number): TrimPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function chainsToNetwork(chains: DirectedCubic[][]): TrimmedNetwork {
  const vertices: TrimmedNetwork['vertices'] = []
  const segments: TrimmedNetwork['segments'] = []
  for (const chain of chains) {
    const first = chain[0]
    if (!first) continue
    let previous = vertices.push(placedVertex(first.p0)) - 1
    for (const cubic of chain) {
      const next = vertices.push(placedVertex(cubic.p3)) - 1
      const outgoing = { x: cubic.p1.x - cubic.p0.x, y: cubic.p1.y - cubic.p0.y }
      const incoming = { x: cubic.p2.x - cubic.p3.x, y: cubic.p2.y - cubic.p3.y }
      const segment: TrimmedNetwork['segments'][number] = { start: previous, end: next }
      if (Math.hypot(outgoing.x, outgoing.y) > 1e-6) segment.tangentStart = outgoing
      if (Math.hypot(incoming.x, incoming.y) > 1e-6) segment.tangentEnd = incoming
      segments.push(segment)
      previous = next
    }
  }
  return { vertices, segments }
}

function placedVertex(point: TrimPoint): TrimmedNetwork['vertices'][number] {
  const vertex: TrimmedNetwork['vertices'][number] = { x: point.x, y: point.y }
  if (point.strokeCap) vertex.strokeCap = point.strokeCap
  if (point.strokeJoin) vertex.strokeJoin = point.strokeJoin
  if (point.cornerRadius !== undefined) vertex.cornerRadius = point.cornerRadius
  if (point.handleMirroring) vertex.handleMirroring = point.handleMirroring
  return vertex
}

function vertexAt(network: TrimNetwork, index: number, where: string): TrimPoint {
  const vertex = network.vertices[index]
  if (!vertex || !Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) {
    throw new Error(`${where} has a vertex that is not a finite point.`)
  }
  return vertex
}

function offsetAt(point: TrimPoint | undefined, where: string): TrimPoint {
  if (!point) return { x: 0, y: 0 }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new Error(`${where} has a tangent that is not a finite offset.`)
  }
  return point
}

function cubicLength(cubic: Cubic, where: string, depth: number): number {
  const { p0, p1, p2, p3 } = cubic
  const chord = distance(p0, p3)
  const net = distance(p0, p1) + distance(p1, p2) + distance(p2, p3)
  if (net - chord <= CHORD_GAP) return (net + chord) / 2
  if (depth >= MAX_DEPTH) throw new Error(`${where} path is too detailed to measure.`)
  const [left, right] = splitCubic(cubic)
  return cubicLength(left, where, depth + 1) + cubicLength(right, where, depth + 1)
}

function splitCubic(cubic: Cubic): [Cubic, Cubic] {
  const { p0, p1, p2, p3 } = cubic
  const p01 = midpoint(p0, p1)
  const p12 = midpoint(p1, p2)
  const p23 = midpoint(p2, p3)
  const p012 = midpoint(p01, p12)
  const p123 = midpoint(p12, p23)
  const mid = midpoint(p012, p123)
  return [
    { p0, p1: p01, p2: p012, p3: mid },
    { p0: mid, p1: p123, p2: p23, p3 },
  ]
}

function midpoint(a: TrimPoint, b: TrimPoint): TrimPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function distance(a: TrimPoint, b: TrimPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function validIndex(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < length
}

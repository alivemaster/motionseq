export interface RestPose {
  x: number
  y: number
  rotation: number
  width: number
  height: number
  aspect: Vector | null
}

export interface FrameWrite {
  translation?: Vector
  rotation?: number
  width?: number
  height?: number
  opacity?: number
  fills?: { index: number; color: RGBA }[]
  strokes?: { index: number; color: RGBA }[]
}

const MIN_SIZE = 0.01

export function readRest(node: SceneNode, where: string): RestPose {
  if (!('x' in node) || !('rotation' in node) || !('width' in node)) {
    throw new Error(`${where} cannot take position or rotation.`)
  }
  return {
    x: node.x,
    y: node.y,
    rotation: node.rotation,
    width: node.width,
    height: node.height,
    aspect: readAspect(node),
  }
}

export function applyFrame(node: SceneNode, rest: RestPose | undefined, write: FrameWrite, where: string): void {
  const size = rest ? resolveSize(rest, write) : undefined
  const places = write.translation !== undefined || write.rotation !== undefined || size !== undefined
  if (places) {
    if (!rest || !('x' in node) || !('rotation' in node) || !('resize' in node)) {
      throw new Error(`${where} cannot take position, rotation, or size.`)
    }
    const width = size ? finiteSize(size.width, `${where} width`) : rest.width
    const height = size ? finiteSize(size.height, `${where} height`) : rest.height
    if (size) node.resize(width, height)
    const placed = placeTopLeft(rest, write.translation ?? { x: 0, y: 0 }, write.rotation ?? 0, width, height)
    node.rotation = placed.rotation
    node.x = placed.x
    node.y = placed.y
  }
  if (write.opacity !== undefined) {
    if (!('opacity' in node)) throw new Error(`${where} cannot take opacity.`)
    node.opacity = clampUnit(write.opacity, `${where} opacity`)
  }
  for (const fill of write.fills ?? []) writePaint(node, 'fills', fill.index, fill.color, where)
  for (const stroke of write.strokes ?? []) writePaint(node, 'strokes', stroke.index, stroke.color, where)
}

// Translation moves the top-left. Motion's default anchor is the center, and
// node.rotation pivots on the top-left, so x/y are solved from that center.
export function placeTopLeft(
  rest: RestPose,
  translation: Vector,
  spin: number,
  width: number,
  height: number,
): { x: number; y: number; rotation: number } {
  const rotation = wrapRotation(rest.rotation + spin)
  const offset = rotateLocal(rest.rotation, translation)
  const topLeft = { x: rest.x + offset.x, y: rest.y + offset.y }
  const unrotatedHalf = rotateLocal(rest.rotation, { x: width / 2, y: height / 2 })
  const center = { x: topLeft.x + unrotatedHalf.x, y: topLeft.y + unrotatedHalf.y }
  const rotatedHalf = rotateLocal(rotation, { x: width / 2, y: height / 2 })
  return { x: center.x - rotatedHalf.x, y: center.y - rotatedHalf.y, rotation }
}

export function resolveSize(rest: RestPose, write: FrameWrite): { width: number; height: number } | undefined {
  if (write.width === undefined && write.height === undefined) return undefined
  let width = rest.width
  let height = rest.height
  if (write.width !== undefined) width = write.width
  if (write.height !== undefined) height = write.height
  const aspect = rest.aspect
  if (aspect && aspect.x !== 0 && aspect.y !== 0) {
    if (write.width !== undefined && write.height === undefined) height = (width * aspect.y) / aspect.x
    if (write.height !== undefined && write.width === undefined) width = (height * aspect.x) / aspect.y
  }
  return { width, height }
}

export function wrapRotation(degrees: number): number {
  if (!Number.isFinite(degrees)) throw new Error(`Rotation is ${String(degrees)}.`)
  let value = degrees % 360
  if (value < -180) value += 360
  if (value > 180) value -= 360
  return value === 0 ? 0 : value
}

function writePaint(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  index: number,
  color: RGBA,
  where: string,
): void {
  if (collection === 'fills') {
    if (!('fills' in node)) throw new Error(`${where} has no fills.`)
    if (node.fills === figma.mixed) throw new Error(`${where} fills are mixed.`)
    node.fills = replacePaint(node.fills, index, color, where, collection)
    return
  }
  if (!('strokes' in node)) throw new Error(`${where} has no strokes.`)
  node.strokes = replacePaint(node.strokes, index, color, where, collection)
}

function replacePaint(
  paints: readonly Paint[],
  index: number,
  color: RGBA,
  where: string,
  collection: string,
): Paint[] {
  const paint = paints[index]
  if (!paint) throw new Error(`${where} has no ${collection}[${index}].`)
  if (paint.type !== 'SOLID') {
    throw new Error(`${where} ${collection}[${index}] is ${paint.type}. This step only writes solid colors.`)
  }
  const label = `${where} ${collection}[${index}]`
  const next = paints.slice()
  next[index] = {
    ...paint,
    color: {
      r: clampUnit(color.r, label),
      g: clampUnit(color.g, label),
      b: clampUnit(color.b, label),
    },
    opacity: clampUnit(color.a, label),
  }
  return next
}

function readAspect(node: SceneNode): Vector | null {
  if ('targetAspectRatio' in node && node.targetAspectRatio) return node.targetAspectRatio
  return null
}

function rotateLocal(degrees: number, point: Vector): Vector {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return { x: cos * point.x + sin * point.y, y: -sin * point.x + cos * point.y }
}

function finiteSize(value: number, where: string): number {
  if (!Number.isFinite(value) || value < MIN_SIZE) {
    throw new Error(`${where} is ${String(value)}. Figma requires at least ${MIN_SIZE}.`)
  }
  return value
}

function clampUnit(value: number, where: string): number {
  if (!Number.isFinite(value)) throw new Error(`${where} is ${String(value)}.`)
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

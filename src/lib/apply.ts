export interface RestPose {
  x: number
  y: number
  rotation: number
}

export interface FrameWrite {
  translation?: Vector
  rotation?: number
  opacity?: number
  fills?: { index: number; color: RGBA }[]
  strokes?: { index: number; color: RGBA }[]
}

export function readRest(node: SceneNode, where: string): RestPose {
  if (!('x' in node) || !('rotation' in node)) {
    throw new Error(`${where} cannot take position or rotation.`)
  }
  return { x: node.x, y: node.y, rotation: node.rotation }
}

export function applyFrame(node: SceneNode, rest: RestPose | undefined, write: FrameWrite, where: string): void {
  if (write.translation) {
    if (!rest || !('x' in node)) throw new Error(`${where} cannot take position.`)
    node.x = rest.x + write.translation.x
    node.y = rest.y + write.translation.y
  }
  if (write.rotation !== undefined) {
    if (!rest || !('rotation' in node)) throw new Error(`${where} cannot take rotation.`)
    node.rotation = wrapRotation(rest.rotation + write.rotation)
  }
  if (write.opacity !== undefined) {
    if (!('opacity' in node)) throw new Error(`${where} cannot take opacity.`)
    node.opacity = clampUnit(write.opacity, `${where} opacity`)
  }
  for (const fill of write.fills ?? []) writePaint(node, 'fills', fill.index, fill.color, where)
  for (const stroke of write.strokes ?? []) writePaint(node, 'strokes', stroke.index, stroke.color, where)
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

function clampUnit(value: number, where: string): number {
  if (!Number.isFinite(value)) throw new Error(`${where} is ${String(value)}.`)
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

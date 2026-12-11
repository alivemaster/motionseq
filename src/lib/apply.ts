export interface RestPose {
  x: number
  y: number
  rotation: number
  width: number
  height: number
  aspect: Vector | null
}

export interface EffectWrite {
  index: number
  offsetX?: number
  offsetY?: number
  radius?: number
  spread?: number
  color?: RGBA
}

export interface FrameWrite {
  translation?: Vector
  rotation?: number
  width?: number
  height?: number
  scaleX?: number
  scaleY?: number
  opacity?: number
  fills?: { index: number; color: RGBA }[]
  strokes?: { index: number; color: RGBA }[]
  cornerRadius?: number
  topLeftRadius?: number
  topRightRadius?: number
  bottomLeftRadius?: number
  bottomRightRadius?: number
  strokeWeight?: number
  strokeTopWeight?: number
  strokeBottomWeight?: number
  strokeLeftWeight?: number
  strokeRightWeight?: number
  itemSpacing?: number
  counterAxisSpacing?: number
  paddingLeft?: number
  paddingRight?: number
  paddingTop?: number
  paddingBottom?: number
  gridRowGap?: number
  gridColumnGap?: number
  effects?: EffectWrite[]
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

export function scaleBlock(node: SceneNode, where: string): string | null {
  if (node.type === 'TEXT') return `${where} is text and cannot take scale.`
  if (node.type === 'GROUP' || node.type === 'TRANSFORM_GROUP') return `${where} is a group and cannot take scale.`
  if ('layoutMode' in node && node.layoutMode !== 'NONE') {
    return `${where} is an auto-layout frame and cannot take scale.`
  }
  if (!('resize' in node)) return `${where} cannot take scale.`
  return null
}

export function applyFrame(node: SceneNode, rest: RestPose | undefined, write: FrameWrite, where: string): void {
  if (write.scaleX !== undefined || write.scaleY !== undefined) {
    const blocked = scaleBlock(node, where)
    if (blocked) throw new Error(blocked)
    if (!rest) throw new Error(`${where} cannot take scale.`)
  }
  const size = rest ? frameSize(rest, write, where) : undefined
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
  writeCorners(node, write, where)
  writeStrokes(node, write, where)
  writeLayout(node, write, where)
  writeEffects(node, write.effects, where)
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

// Scale multiplies the resolved size. It is not a pixel size, and it does not change stroke weight.
// The multiplied size then uses the same center solve as a width and height change.
function frameSize(
  rest: RestPose,
  write: FrameWrite,
  where: string,
): { width: number; height: number } | undefined {
  const resolved = resolveSize(rest, write)
  if (write.scaleX === undefined && write.scaleY === undefined) return resolved
  const sx = write.scaleX ?? 1
  const sy = write.scaleY ?? 1
  if (!(sx > 0) || !(sy > 0)) {
    throw new Error(`${where} has scale ${sx}, ${sy}. Scale must be greater than 0.`)
  }
  const base = resolved ?? { width: rest.width, height: rest.height }
  const width = finiteSize(base.width * sx, `${where} width`)
  const height = finiteSize(base.height * sy, `${where} height`)
  write.width = width
  write.height = height
  return { width, height }
}

export function wrapRotation(degrees: number): number {
  if (!Number.isFinite(degrees)) throw new Error(`Rotation is ${String(degrees)}.`)
  let value = degrees % 360
  if (value < -180) value += 360
  if (value > 180) value -= 360
  return value === 0 ? 0 : value
}

function writeCorners(node: SceneNode, write: FrameWrite, where: string): void {
  // Uniform radius sets every corner. A per-corner sample then overrides that corner.
  if (write.cornerRadius !== undefined) {
    // cornerSmoothing is the writable corner mixin. Connectors and shape-with-text only expose a readonly radius.
    if (!('cornerSmoothing' in node)) throw new Error(`${where} cannot take corner radius.`)
    node.cornerRadius = clampMinZero(write.cornerRadius, `${where} corner radius`)
  }
  if (write.topLeftRadius !== undefined) {
    if (!('topLeftRadius' in node)) throw new Error(`${where} cannot take a top left radius.`)
    node.topLeftRadius = clampMinZero(write.topLeftRadius, `${where} top left radius`)
  }
  if (write.topRightRadius !== undefined) {
    if (!('topRightRadius' in node)) throw new Error(`${where} cannot take a top right radius.`)
    node.topRightRadius = clampMinZero(write.topRightRadius, `${where} top right radius`)
  }
  if (write.bottomLeftRadius !== undefined) {
    if (!('bottomLeftRadius' in node)) throw new Error(`${where} cannot take a bottom left radius.`)
    node.bottomLeftRadius = clampMinZero(write.bottomLeftRadius, `${where} bottom left radius`)
  }
  if (write.bottomRightRadius !== undefined) {
    if (!('bottomRightRadius' in node)) throw new Error(`${where} cannot take a bottom right radius.`)
    node.bottomRightRadius = clampMinZero(write.bottomRightRadius, `${where} bottom right radius`)
  }
}

function writeStrokes(node: SceneNode, write: FrameWrite, where: string): void {
  if (write.strokeWeight !== undefined) {
    if (!('strokeWeight' in node)) throw new Error(`${where} cannot take stroke weight.`)
    node.strokeWeight = clampMinZero(write.strokeWeight, `${where} stroke weight`)
  }
  if (write.strokeTopWeight !== undefined) {
    if (!('strokeTopWeight' in node)) throw new Error(`${where} cannot take a top stroke weight.`)
    node.strokeTopWeight = clampMinZero(write.strokeTopWeight, `${where} top stroke weight`)
  }
  if (write.strokeBottomWeight !== undefined) {
    if (!('strokeBottomWeight' in node)) throw new Error(`${where} cannot take a bottom stroke weight.`)
    node.strokeBottomWeight = clampMinZero(write.strokeBottomWeight, `${where} bottom stroke weight`)
  }
  if (write.strokeLeftWeight !== undefined) {
    if (!('strokeLeftWeight' in node)) throw new Error(`${where} cannot take a left stroke weight.`)
    node.strokeLeftWeight = clampMinZero(write.strokeLeftWeight, `${where} left stroke weight`)
  }
  if (write.strokeRightWeight !== undefined) {
    if (!('strokeRightWeight' in node)) throw new Error(`${where} cannot take a right stroke weight.`)
    node.strokeRightWeight = clampMinZero(write.strokeRightWeight, `${where} right stroke weight`)
  }
}

function writeLayout(node: SceneNode, write: FrameWrite, where: string): void {
  const spacing =
    write.itemSpacing !== undefined ||
    write.counterAxisSpacing !== undefined ||
    write.paddingLeft !== undefined ||
    write.paddingRight !== undefined ||
    write.paddingTop !== undefined ||
    write.paddingBottom !== undefined ||
    write.gridRowGap !== undefined ||
    write.gridColumnGap !== undefined
  if (!spacing) return
  if (!('layoutMode' in node)) throw new Error(`${where} cannot take auto-layout spacing.`)
  const mode = node.layoutMode
  if (write.itemSpacing !== undefined) {
    if (mode !== 'HORIZONTAL' && mode !== 'VERTICAL') {
      throw new Error(`${where} item spacing only applies to a horizontal or vertical auto-layout frame.`)
    }
    node.itemSpacing = finiteNumber(write.itemSpacing, `${where} item spacing`)
  }
  if (write.counterAxisSpacing !== undefined) {
    if ((mode !== 'HORIZONTAL' && mode !== 'VERTICAL') || node.layoutWrap !== 'WRAP') {
      throw new Error(`${where} counter-axis spacing only applies to a wrapping auto-layout frame.`)
    }
    node.counterAxisSpacing = clampMinZero(write.counterAxisSpacing, `${where} counter-axis spacing`)
  }
  if (
    write.paddingLeft !== undefined ||
    write.paddingRight !== undefined ||
    write.paddingTop !== undefined ||
    write.paddingBottom !== undefined
  ) {
    if (mode === 'NONE') throw new Error(`${where} padding only applies to an auto-layout frame.`)
    if (write.paddingLeft !== undefined) node.paddingLeft = clampMinZero(write.paddingLeft, `${where} padding left`)
    if (write.paddingRight !== undefined) {
      node.paddingRight = clampMinZero(write.paddingRight, `${where} padding right`)
    }
    if (write.paddingTop !== undefined) node.paddingTop = clampMinZero(write.paddingTop, `${where} padding top`)
    if (write.paddingBottom !== undefined) {
      node.paddingBottom = clampMinZero(write.paddingBottom, `${where} padding bottom`)
    }
  }
  if (write.gridRowGap !== undefined || write.gridColumnGap !== undefined) {
    if (mode !== 'GRID') throw new Error(`${where} grid gap only applies to a grid auto-layout frame.`)
    if (write.gridRowGap !== undefined) node.gridRowGap = clampMinZero(write.gridRowGap, `${where} grid row gap`)
    if (write.gridColumnGap !== undefined) {
      node.gridColumnGap = clampMinZero(write.gridColumnGap, `${where} grid column gap`)
    }
  }
}

function writeEffects(node: SceneNode, writes: EffectWrite[] | undefined, where: string): void {
  if (!writes || writes.length === 0) return
  if (!('effects' in node)) throw new Error(`${where} has no effects.`)
  const next = node.effects.slice()
  for (const write of writes) {
    const effect = next[write.index]
    if (!effect) throw new Error(`${where} has no effects[${write.index}].`)
    next[write.index] = patchEffect(effect, write, where)
  }
  node.effects = next
}

function patchEffect(effect: Effect, write: EffectWrite, where: string): Effect {
  const label = `${where} effects[${write.index}]`
  if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') return patchShadow(effect, write, label)
  if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') return patchBlur(effect, write, label)
  throw new Error(`${label} is ${effect.type}. This step only writes drop shadow, inner shadow, and normal blur.`)
}

function patchShadow(
  effect: DropShadowEffect | InnerShadowEffect,
  write: EffectWrite,
  label: string,
): DropShadowEffect | InnerShadowEffect {
  const rest = withoutBindings(effect)
  return {
    ...rest,
    offset: {
      x: write.offsetX !== undefined ? finiteNumber(write.offsetX, `${label} offset x`) : effect.offset.x,
      y: write.offsetY !== undefined ? finiteNumber(write.offsetY, `${label} offset y`) : effect.offset.y,
    },
    radius: write.radius !== undefined ? clampMinZero(write.radius, `${label} radius`) : effect.radius,
    color: write.color ? plainColor(write.color, `${label} color`) : effect.color,
    ...(write.spread !== undefined ? { spread: finiteNumber(write.spread, `${label} spread`) } : {}),
  }
}

function patchBlur(effect: BlurEffect, write: EffectWrite, label: string): BlurEffect {
  if (effect.blurType === 'PROGRESSIVE') {
    throw new Error(`${label} is a progressive blur. This step only writes a normal blur radius.`)
  }
  if (write.offsetX !== undefined || write.offsetY !== undefined || write.spread !== undefined || write.color) {
    throw new Error(`${label} is a ${effect.type} and cannot take shadow fields.`)
  }
  const rest = withoutBindings(effect)
  return {
    ...rest,
    blurType: 'NORMAL',
    radius: write.radius !== undefined ? clampMinZero(write.radius, `${label} radius`) : effect.radius,
  }
}

function withoutBindings<T extends { boundVariables?: unknown }>(effect: T): Omit<T, 'boundVariables'> {
  const rest = { ...effect }
  delete rest.boundVariables
  return rest
}

function plainColor(color: RGBA, where: string): RGBA {
  return {
    r: clampUnit(color.r, where),
    g: clampUnit(color.g, where),
    b: clampUnit(color.b, where),
    a: clampUnit(color.a, where),
  }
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

function clampMinZero(value: number, where: string): number {
  if (!Number.isFinite(value)) throw new Error(`${where} is ${String(value)}.`)
  if (value < 0) return 0
  return value
}

function finiteNumber(value: number, where: string): number {
  if (!Number.isFinite(value)) throw new Error(`${where} is ${String(value)}.`)
  return value
}

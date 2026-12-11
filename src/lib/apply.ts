export interface ScaleOriginAxis {
  unit: 'PERCENT' | 'PIXELS'
  value: number
}

export interface ScaleOrigin {
  x: ScaleOriginAxis
  y: ScaleOriginAxis
}

export interface RestPose {
  x: number
  y: number
  rotation: number
  width: number
  height: number
  aspect: Vector | null
  origin: ScaleOrigin
}

export interface EffectWrite {
  index: number
  offsetX?: number
  offsetY?: number
  radius?: number
  spread?: number
  color?: RGBA
}

import {
  circleHandles,
  circlePointHandles,
  gradientPosition,
  handlesFromTransform,
  lineHandles,
  readId,
  transformFromHandles,
} from './gradient'
import { singleContour, trimOrder, trimStroke, type TrimStep } from './trim'

export interface GradientStopWrite {
  id?: string
  baseX: number
  baseY: number
  x: number
  y: number
  color: RGBA
}

export interface PaintWrite {
  index: number
  color?: RGBA
  line?: { x: number; y: number; x2: number; y2: number }
  circle?: { x: number; y: number; radius: number }
  circlePoint?: { x: number; y: number; radius: number; angle: number }
  stops?: GradientStopWrite[]
}

export interface FrameWrite {
  translation?: Vector
  rotation?: number
  width?: number
  height?: number
  scaleX?: number
  scaleY?: number
  opacity?: number
  fills?: PaintWrite[]
  strokes?: PaintWrite[]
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
  pathTrimStart?: number
  pathTrimEnd?: number
  dashPattern?: number[]
  strokesHidden?: boolean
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
    origin: readOrigin(node),
  }
}

export function pathTrimBlock(node: SceneNode, label: string): string | null {
  if (node.type === 'BOOLEAN_OPERATION') return `${label} is a boolean operation and cannot take path trim.`
  if (!('vectorNetwork' in node) || !('dashPattern' in node) || !('strokeAlign' in node) || !('setVectorNetworkAsync' in node)) {
    return `${label} has no vector network and cannot take path trim.`
  }
  if (node.strokeAlign !== 'CENTER') {
    return `${label} path trim requires a center stroke, and this stroke is ${node.strokeAlign}.`
  }
  if (!evenStroke(node)) return `${label} path trim requires an even stroke weight.`
  if (hasVisibleFill(node)) return `${label} has a fill. Path trim cuts the path, which would drop the fill.`
  const contour = singleContour(node.vectorNetwork)
  if (typeof contour === 'string') return `${label} ${contour}`
  return null
}

function evenStroke(node: SceneNode): boolean {
  if (!('strokeWeight' in node) || node.strokeWeight === figma.mixed) return false
  if (!('strokeTopWeight' in node)) return true
  const weight = node.strokeTopWeight
  return node.strokeRightWeight === weight && node.strokeBottomWeight === weight && node.strokeLeftWeight === weight
}

function hasVisibleFill(node: SceneNode & { vectorNetwork: VectorNetwork }): boolean {
  if (!('fills' in node) || !node.fills) return false
  if (node.fills === figma.mixed) return true
  if (node.fills.some((paint) => paint.visible !== false)) return true
  return node.vectorNetwork.regions?.some((region) => region.fills?.some((paint) => paint.visible !== false)) === true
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

export async function applyFrame(node: SceneNode, rest: RestPose | undefined, write: FrameWrite, where: string): Promise<void> {
  const scaling = write.scaleX !== undefined || write.scaleY !== undefined
  if (scaling) {
    const blocked = scaleBlock(node, where)
    if (blocked) throw new Error(blocked)
    if (!rest || !('x' in node) || !('rotation' in node) || !('resize' in node)) {
      throw new Error(`${where} cannot take scale.`)
    }
    const layout = resolveSize(rest, write) ?? { width: rest.width, height: rest.height }
    const sx = write.scaleX ?? 1
    const sy = write.scaleY ?? 1
    if (!(sx > 0) || !(sy > 0)) {
      throw new Error(`${where} has scale ${sx}, ${sy}. Scale must be greater than 0.`)
    }
    const width = finiteSize(layout.width * sx, `${where} width`)
    const height = finiteSize(layout.height * sy, `${where} height`)
    write.width = width
    write.height = height
    node.resize(width, height)
    const placed = placeAroundOrigin(rest, write.translation ?? { x: 0, y: 0 }, write.rotation ?? 0, layout, sx, sy, where)
    node.rotation = placed.rotation
    node.x = placed.x
    node.y = placed.y
  }
  const size = !scaling && rest ? resolveSize(rest, write) : undefined
  const places = !scaling && (write.translation !== undefined || write.rotation !== undefined || size !== undefined)
  if (places) {
    if (!rest || !('x' in node) || !('rotation' in node) || !('resize' in node)) {
      throw new Error(`${where} cannot take position, rotation, or size.`)
    }
    const width = size ? finiteSize(size.width, `${where} width`) : rest.width
    const height = size ? finiteSize(size.height, `${where} height`) : rest.height
    if (size) node.resize(width, height)
    const placed = placeAroundOrigin(
      rest,
      write.translation ?? { x: 0, y: 0 },
      write.rotation ?? 0,
      { width, height },
      1,
      1,
      where,
    )
    node.rotation = placed.rotation
    node.x = placed.x
    node.y = placed.y
  }
  if (write.opacity !== undefined) {
    if (!('opacity' in node)) throw new Error(`${where} cannot take opacity.`)
    node.opacity = clampUnit(write.opacity, `${where} opacity`)
  }
  writeSolidPaints(node, 'fills', write.fills, where)
  writeSolidPaints(node, 'strokes', write.strokes, where)
  writeCorners(node, write, where)
  writeStrokes(node, write, where)
  writeLayout(node, write, where)
  writeEffects(node, write.effects, where)
  if (write.pathTrimStart !== undefined || write.pathTrimEnd !== undefined) await writeTrim(node, write, where)
}

// node.rotation pivots on the top-left. Motion pivots on transformOrigin, so x/y are solved
// from that point. The pivot is the origin on the rest box. The written box uses the origin
// on `layout`, then scale. Percent is of that box. Pixels are from its top-left and scale
// with sx/sy. 50% 50% is the center, which is what a layer uses when it has no origin.
function placeAroundOrigin(
  rest: RestPose,
  translation: Vector,
  spin: number,
  layout: { width: number; height: number },
  sx: number,
  sy: number,
  where: string,
): { x: number; y: number; rotation: number } {
  const rotation = wrapRotation(rest.rotation + spin)
  const offset = rotateLocal(rest.rotation, translation)
  const pivot = rotateLocal(rest.rotation, {
    x: axisOffset(rest.origin.x, rest.width, where),
    y: axisOffset(rest.origin.y, rest.height, where),
  })
  const anchored = rotateLocal(rotation, {
    x: axisOffset(rest.origin.x, layout.width, where) * sx,
    y: axisOffset(rest.origin.y, layout.height, where) * sy,
  })
  return {
    x: rest.x + offset.x + pivot.x - anchored.x,
    y: rest.y + offset.y + pivot.y - anchored.y,
    rotation,
  }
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

// The crop window FILL or FIT would show at the rest size. Kept while the layer is resized,
// so the picture stretches with the scale instead of being fitted again.
export function imageFillWindow(
  mode: 'FILL' | 'FIT',
  imageWidth: number,
  imageHeight: number,
  nodeWidth: number,
  nodeHeight: number,
): Transform | null {
  if (!(imageWidth > 0) || !(imageHeight > 0) || !(nodeWidth > 0) || !(nodeHeight > 0)) return null
  const fitX = nodeWidth / imageWidth
  const fitY = nodeHeight / imageHeight
  const uniform = mode === 'FILL' ? Math.max(fitX, fitY) : Math.min(fitX, fitY)
  if (!(uniform > 0)) return null
  const visibleX = nodeWidth / (imageWidth * uniform)
  const visibleY = nodeHeight / (imageHeight * uniform)
  return [
    [visibleX, 0, (1 - visibleX) / 2],
    [0, visibleY, (1 - visibleY) / 2],
  ]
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

// Captured on the clone after motion removal, before any frame resizes or cuts the network.
// Later frames scale this copy. They do not measure the network left by the previous trim.
interface TrimRest {
  network: VectorNetwork
  dash: number[]
  x: number
  y: number
  width: number
  height: number
  order: TrimStep[]
}

const trimRests = new WeakMap<SceneNode, TrimRest>()
// The first frame sees the clone after motion removal. Later frames may have hidden the
// stroke, so visibility comes back from that first read, not from the previous frame.
const trimStrokeShown = new WeakMap<SceneNode, readonly boolean[]>()

export function captureTrimSource(node: SceneNode, where: string): void {
  if (!('vectorNetwork' in node) || !('dashPattern' in node) || !('vectorPaths' in node) || !('x' in node) || !('width' in node)) {
    throw new Error(`${where} has no vector network and cannot take path trim.`)
  }
  const path = node.vectorPaths[0]
  if (!path) throw new Error(`${where} path order could not be read.`)
  const network = cloneNetwork(node.vectorNetwork, where)
  trimRests.set(node, {
    network,
    dash: [...node.dashPattern],
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    order: trimOrder(network, path.data, where),
  })
}

async function writeTrim(node: SceneNode, write: FrameWrite, where: string): Promise<void> {
  const source = trimRests.get(node)
  if (!source || !('dashPattern' in node) || !('strokes' in node) || !('setVectorNetworkAsync' in node) || !('x' in node) || !('width' in node)) {
    throw new Error(`${where} has no vector network and cannot take path trim.`)
  }
  const start = clampUnit(write.pathTrimStart ?? 0, `${where} path trim start`)
  const end = clampUnit(write.pathTrimEnd ?? 1, `${where} path trim end`)
  if (end < start) throw new Error(`${where} path trim ends at ${end} before it starts at ${start}.`)
  const shown = restStrokeShown(node)
  // setVectorNetworkAsync fits the node to the new vertices and moves its top-left.
  // Put the untrimmed corner back first, or the next frame trims a box that already moved.
  const resized = write.width !== undefined || write.height !== undefined || write.scaleX !== undefined || write.scaleY !== undefined
  const placed = resized || write.translation !== undefined || write.rotation !== undefined
  if (!placed) {
    node.x = source.x
    node.y = source.y
  }
  const network = scaleNetwork(
    source.network,
    resized ? axisScale(source.width, node.width) : 1,
    resized ? axisScale(source.height, node.height) : 1,
  )
  if (start === 0 && end === 1) {
    assignStrokeShown(node, shown, where)
    await assignNetwork(node, network, where)
    node.dashPattern = source.dash.slice()
    write.dashPattern = source.dash.slice()
    return
  }
  const trimmed = trimStroke(network, source.order, start, end, source.dash, where)
  if (!trimmed) {
    write.strokesHidden = true
    assignStrokeShown(node, shown.map(() => false), where)
    return
  }
  assignStrokeShown(node, shown, where)
  await assignNetwork(node, trimmed, where)
  node.dashPattern = []
  write.dashPattern = []
}

function axisScale(rest: number, current: number): number {
  if (!(rest > 0) || !Number.isFinite(current)) return 1
  return current / rest
}

function scaleNetwork(network: VectorNetwork, sx: number, sy: number): VectorNetwork {
  return {
    vertices: network.vertices.map((vertex) => ({
      x: vertex.x * sx,
      y: vertex.y * sy,
      ...(vertex.strokeCap ? { strokeCap: vertex.strokeCap } : {}),
      ...(vertex.strokeJoin ? { strokeJoin: vertex.strokeJoin } : {}),
      ...(vertex.cornerRadius !== undefined ? { cornerRadius: vertex.cornerRadius } : {}),
      ...(vertex.handleMirroring ? { handleMirroring: vertex.handleMirroring } : {}),
    })),
    segments: network.segments.map((segment) => ({
      start: segment.start,
      end: segment.end,
      ...(segment.tangentStart ? { tangentStart: { x: segment.tangentStart.x * sx, y: segment.tangentStart.y * sy } } : {}),
      ...(segment.tangentEnd ? { tangentEnd: { x: segment.tangentEnd.x * sx, y: segment.tangentEnd.y * sy } } : {}),
    })),
    ...(network.regions
      ? { regions: network.regions.map((region) => ({ ...region, loops: region.loops.map((loop) => [...loop]) })) }
      : {}),
  }
}

function cloneNetwork(network: VectorNetwork, where: string): VectorNetwork {
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(network))
    if (!parsed || typeof parsed !== 'object') throw new Error('empty')
    return parsed as VectorNetwork
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    throw new Error(`${where} path could not be read. ${text}`)
  }
}

async function assignNetwork(node: SceneNode & { setVectorNetworkAsync(network: VectorNetwork): Promise<void> }, network: VectorNetwork, where: string): Promise<void> {
  try {
    await node.setVectorNetworkAsync(network)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    throw new Error(`${where} could not trim its path: ${text}`)
  }
}

function restStrokeShown(node: SceneNode & { strokes: readonly Paint[] }): readonly boolean[] {
  const saved = trimStrokeShown.get(node)
  if (saved) return saved
  const shown = node.strokes.map((paint) => paint.visible !== false)
  trimStrokeShown.set(node, shown)
  return shown
}

function assignStrokeShown(node: SceneNode & { strokes: readonly Paint[] }, shown: readonly boolean[], where: string): void {
  const paints = node.strokes
  if (paints.length !== shown.length) throw new Error(`${where} stroke list changed during export.`)
  let changed = false
  const next = paints.map((paint, index) => {
    const visible = shown[index] === true
    if ((paint.visible !== false) === visible) return paint
    changed = true
    return { ...paint, visible }
  })
  if (changed) node.strokes = next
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

interface RestStop {
  position: number
  color: RGBA
  id?: string
}

interface GradientRest {
  transform: Transform
  third: Vector
  stops: RestStop[]
}

const gradientRests = new WeakMap<SceneNode, Map<string, GradientRest>>()
const STOP_NEAR = 1e-4

// Not called from applyFrame. See the note in gradient.ts.
export function captureGradientPaint(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  index: number,
  where: string,
): void {
  const paint = paintAt(node, collection, index, where)
  if (!isGradient(paint)) return
  const handles = handlesFromTransform(paint.gradientTransform)
  const third = handles?.[2]
  if (!handles || !third) throw new Error(`${where} ${collection}[${index}] gradient handles coincide.`)
  const stops = paint.gradientStops.map((stop) => {
    const id = readId(stop)
    return {
      position: stop.position,
      color: { r: stop.color.r, g: stop.color.g, b: stop.color.b, a: stop.color.a },
      ...(id ? { id } : {}),
    }
  })
  let saved = gradientRests.get(node)
  if (!saved) {
    saved = new Map()
    gradientRests.set(node, saved)
  }
  saved.set(gradientKey(collection, index), {
    transform: [
      [paint.gradientTransform[0][0], paint.gradientTransform[0][1], paint.gradientTransform[0][2]],
      [paint.gradientTransform[1][0], paint.gradientTransform[1][1], paint.gradientTransform[1][2]],
    ],
    third: { x: third.x, y: third.y },
    stops,
  })
}

function writeSolidPaints(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  writes: PaintWrite[] | undefined,
  where: string,
): void {
  if (!writes || writes.length === 0) return
  const paints = readPaints(node, collection, where)
  const next = paints.slice()
  for (const write of writes) {
    const color = write.color
    if (!color) throw new Error(`${where} ${collection}[${write.index}] is not a solid color.`)
    const paint = next[write.index]
    if (!paint) throw new Error(`${where} has no ${collection}[${write.index}].`)
    next[write.index] = solidPaint(paint, color, `${where} ${collection}[${write.index}]`)
  }
  assignPaints(node, collection, next, where)
}

// Not called from applyFrame. Writes handles and stops once a native gradient track exists.
export function writePaintList(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  writes: PaintWrite[] | undefined,
  where: string,
): void {
  if (!writes || writes.length === 0) return
  const paints = readPaints(node, collection, where)
  const next = paints.slice()
  for (const write of writes) {
    const paint = next[write.index]
    if (!paint) throw new Error(`${where} has no ${collection}[${write.index}].`)
    next[write.index] = paintForWrite(node, collection, paint, write, where)
  }
  assignPaints(node, collection, next, where)
}

function assignPaints(node: SceneNode, collection: 'fills' | 'strokes', paints: Paint[], where: string): void {
  if (collection === 'fills') {
    if (!('fills' in node) || node.fills === figma.mixed) throw new Error(`${where} fills are mixed.`)
    node.fills = paints
    return
  }
  if (!('strokes' in node)) throw new Error(`${where} has no strokes.`)
  node.strokes = paints
}

function paintForWrite(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  paint: Paint,
  write: PaintWrite,
  where: string,
): Paint {
  const label = `${where} ${collection}[${write.index}]`
  if (write.line && write.circle) throw new Error(`${label} has two gradient handle tracks.`)
  if (write.line && write.circlePoint) throw new Error(`${label} has two gradient handle tracks.`)
  if (write.circle && write.circlePoint) throw new Error(`${label} has two gradient handle tracks.`)
  const gradient = Boolean(write.line || write.circle || write.circlePoint || write.stops)
  if (write.color && gradient) throw new Error(`${label} has both a color track and a gradient track.`)
  if (write.color) return solidPaint(paint, write.color, label)
  if (!gradient) return paint
  if (paint.type === 'SOLID') throw new Error(`${label} is SOLID and cannot take a ${gradientName(write)}.`)
  if (!isGradient(paint)) throw new Error(`${label} is ${paint.type}. This step does not write that paint.`)
  if (write.line && paint.type !== 'GRADIENT_LINEAR') throw new Error(`${label} is ${paint.type} and cannot take a LINE.`)
  if (write.circle && paint.type !== 'GRADIENT_RADIAL' && paint.type !== 'GRADIENT_DIAMOND') {
    throw new Error(`${label} is ${paint.type} and cannot take a CIRCLE.`)
  }
  if (write.circlePoint && paint.type !== 'GRADIENT_ANGULAR') {
    throw new Error(`${label} is ${paint.type} and cannot take a CIRCLE_POINT.`)
  }
  const rest = gradientRests.get(node)?.get(gradientKey(collection, write.index))
  if (!rest) throw new Error(`${label} has no rest gradient.`)
  const transform = gradientTransformFor(write, rest, label)
  const stops = rest.stops.map(copyRestStop)
  const used = new Set<number>()
  for (const stop of write.stops ?? []) {
    const index = matchStop(rest, stop, label)
    if (used.has(index)) throw new Error(`${label} has two tracks for the same gradient stop.`)
    used.add(index)
    stops[index] = {
      position: clampUnit(gradientPosition(transform, finitePoint(stop.x, stop.y, `${label} color point`)), `${label} stop position`),
      color: plainColor(stop.color, label),
    }
  }
  return { ...paint, gradientTransform: transform, gradientStops: stops }
}

function gradientTransformFor(write: PaintWrite, rest: GradientRest, label: string): Transform {
  let handles: [Vector, Vector, Vector] | null = null
  if (write.line) handles = lineHandles(finiteLine(write.line, label), rest.third)
  else if (write.circle) handles = circleHandles(finiteCircle(write.circle, label), rest.third)
  else if (write.circlePoint) handles = circlePointHandles(finiteCirclePoint(write.circlePoint, label), rest.third)
  if (!handles) return rest.transform
  const transform = transformFromHandles(handles)
  if (!transform) throw new Error(`${label} gradient handles coincide.`)
  return transform
}

function matchStop(rest: GradientRest, stop: GradientStopWrite, where: string): number {
  if (stop.id) {
    const hits = rest.stops.flatMap((candidate, index) => (candidate.id === stop.id ? [index] : []))
    if (hits.length > 1) throw new Error(`${where} has two gradient stops with id ${stop.id}.`)
    const found = hits[0]
    if (found === undefined) throw new Error(`${where} has no gradient stop with id ${stop.id}.`)
    return found
  }
  const base = finitePoint(stop.baseX, stop.baseY, `${where} color point base`)
  const position = gradientPosition(rest.transform, base)
  const hits = rest.stops.flatMap((candidate, index) => (Math.abs(candidate.position - position) <= STOP_NEAR ? [index] : []))
  if (hits.length > 1) throw new Error(`${where} has two gradient stops at the same position.`)
  const found = hits[0]
  if (found === undefined) throw new Error(`${where} has no gradient stop at the track's rest position.`)
  return found
}

function solidPaint(paint: Paint, color: RGBA, label: string): Paint {
  if (paint.type !== 'SOLID') throw new Error(`${label} is ${paint.type} and cannot take a COLOR.`)
  return {
    ...paint,
    color: {
      r: clampUnit(color.r, label),
      g: clampUnit(color.g, label),
      b: clampUnit(color.b, label),
    },
    opacity: clampUnit(color.a, label),
  }
}

function copyRestStop(stop: RestStop): ColorStop {
  return {
    position: stop.position,
    color: { r: stop.color.r, g: stop.color.g, b: stop.color.b, a: stop.color.a },
  }
}

function gradientName(write: PaintWrite): string {
  if (write.line) return 'LINE'
  if (write.circle) return 'CIRCLE'
  if (write.circlePoint) return 'CIRCLE_POINT'
  return 'COLOR_POINT'
}

function isGradient(paint: Paint): paint is GradientPaint {
  return (
    paint.type === 'GRADIENT_LINEAR' ||
    paint.type === 'GRADIENT_RADIAL' ||
    paint.type === 'GRADIENT_ANGULAR' ||
    paint.type === 'GRADIENT_DIAMOND'
  )
}

function readPaints(node: SceneNode, collection: 'fills' | 'strokes', where: string): readonly Paint[] {
  if (collection === 'fills') {
    if (!('fills' in node)) throw new Error(`${where} has no fills.`)
    if (node.fills === figma.mixed) throw new Error(`${where} fills are mixed.`)
    return node.fills
  }
  if (!('strokes' in node)) throw new Error(`${where} has no strokes.`)
  return node.strokes
}

function paintAt(node: SceneNode, collection: 'fills' | 'strokes', index: number, where: string): Paint {
  const paint = readPaints(node, collection, where)[index]
  if (!paint) throw new Error(`${where} has no ${collection}[${index}].`)
  return paint
}

function gradientKey(collection: 'fills' | 'strokes', index: number): string {
  return `${collection}:${index}`
}

function finiteLine(
  line: { x: number; y: number; x2: number; y2: number },
  where: string,
): { x: number; y: number; x2: number; y2: number } {
  return {
    x: finiteNumber(line.x, `${where} line x`),
    y: finiteNumber(line.y, `${where} line y`),
    x2: finiteNumber(line.x2, `${where} line x2`),
    y2: finiteNumber(line.y2, `${where} line y2`),
  }
}

function finiteCircle(
  circle: { x: number; y: number; radius: number },
  where: string,
): { x: number; y: number; radius: number } {
  return {
    x: finiteNumber(circle.x, `${where} circle x`),
    y: finiteNumber(circle.y, `${where} circle y`),
    radius: finiteNumber(circle.radius, `${where} circle radius`),
  }
}

function finiteCirclePoint(
  point: { x: number; y: number; radius: number; angle: number },
  where: string,
): { x: number; y: number; radius: number; angle: number } {
  return {
    x: finiteNumber(point.x, `${where} circle x`),
    y: finiteNumber(point.y, `${where} circle y`),
    radius: finiteNumber(point.radius, `${where} circle radius`),
    angle: finiteNumber(point.angle, `${where} circle angle`),
  }
}

function finitePoint(x: number, y: number, where: string): Vector {
  return { x: finiteNumber(x, `${where} x`), y: finiteNumber(y, `${where} y`) }
}

function readAspect(node: SceneNode): Vector | null {
  if ('targetAspectRatio' in node && node.targetAspectRatio) return node.targetAspectRatio
  return null
}

function readOrigin(node: SceneNode): ScaleOrigin {
  if (!('transformOrigin' in node)) {
    return { x: { unit: 'PERCENT', value: 50 }, y: { unit: 'PERCENT', value: 50 } }
  }
  const origin = node.transformOrigin
  return {
    x: { unit: origin.x.unit, value: origin.x.value },
    y: { unit: origin.y.unit, value: origin.y.value },
  }
}

function axisOffset(axis: ScaleOriginAxis, size: number, where: string): number {
  if (!Number.isFinite(axis.value)) throw new Error(`${where} has an origin of ${String(axis.value)}.`)
  if (axis.unit === 'PERCENT') return (axis.value / 100) * size
  return axis.value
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

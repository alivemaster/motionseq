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
  visible: boolean
}

export interface EffectWrite {
  index: number
  offsetX?: number
  offsetY?: number
  radius?: number
  startRadius?: number
  spread?: number
  color?: RGBA
}

import { singleContour, trimOrder, trimStroke, type TrimStep } from './trim'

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
  pathTrimStart?: number
  pathTrimEnd?: number
  dashPattern?: number[]
  strokesHidden?: boolean
  translateZ?: number
  rotateX?: number
  rotateY?: number
  rotateZ?: number
  perspective?: number
  componentProperties?: ComponentPropertyWrite[]
}

export interface ComponentPropertyWrite {
  id: string
  value: string | boolean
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
    visible: node.visible,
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

export function transform3dBlock(node: SceneNode, label: string): string | null {
  if (!('transform3d' in node)) return `${label} cannot take a 3D transform.`
  if (node.transform3d.type === 'FREEFORM') return `${label} has a FREEFORM 3D transform and cannot be written.`
  return null
}

export function perspectiveBlock(node: SceneNode, label: string): string | null {
  if (!('scene3d' in node)) return `${label} has no scene3d and cannot take perspective.`
  return null
}

export function owningInstance(node: SceneNode, propertyId: string): InstanceNode | null {
  let current: BaseNode | null = node
  while (current && current.type !== 'PAGE' && current.type !== 'DOCUMENT') {
    if (current.type === 'INSTANCE' && Object.keys(current.componentProperties).includes(propertyId)) return current
    current = current.parent
  }
  return null
}

export function componentPropertyBlock(
  node: SceneNode,
  propertyId: string,
  binding: KeyframeBinding,
  where: string,
): string | null {
  const kind = propertyKind(binding, where)
  if ('error' in kind) return kind.error
  const instance = owningInstance(node, propertyId)
  const property = instance?.componentProperties[propertyId]
  if (!instance || !property) return `${where} is not on an instance.`
  return propertyMismatch(property.type, kind.kind, where)
}

export function readComponentValue(value: KeyframeValue, where: string): string | boolean {
  if (value.type === 'BOOL' || value.type === 'TEXT_DATA') return value.value
  throw new Error(rejectedComponentValue(value, where))
}

export function writeComponentProperty(instance: InstanceNode, id: string, value: string | boolean, where: string): void {
  if (instance.removed) throw new Error(`${where} is not on an instance.`)
  const property = instance.componentProperties[id]
  if (!property) throw new Error(`${where} is not on an instance.`)
  const mismatch = propertyMismatch(property.type, typeof value === 'boolean' ? 'boolean' : 'string', where)
  if (mismatch) throw new Error(mismatch)
  try {
    instance.setProperties({ [id]: value })
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    throw new Error(`${where} could not be set: ${text}`)
  }
}

function propertyKind(
  binding: KeyframeBinding,
  where: string,
): { kind: 'boolean' | 'string' } | { error: string } {
  let kind: 'boolean' | 'string' | null = null
  for (const track of binding.tracks) {
    for (const frame of track.keyframes) {
      if (frame.value.type === 'BOOL') {
        if (kind === 'string') return { error: `${where} mixes boolean and string values.` }
        kind = 'boolean'
        continue
      }
      if (frame.value.type === 'TEXT_DATA') {
        if (kind === 'boolean') return { error: `${where} mixes boolean and string values.` }
        kind = 'string'
        continue
      }
      return { error: rejectedComponentValue(frame.value, where) }
    }
  }
  if (!kind) return { error: `${where} has no keyframes.` }
  return { kind }
}

function propertyMismatch(type: ComponentPropertyType, kind: 'boolean' | 'string', where: string): string | null {
  if (type === 'BOOLEAN' && kind === 'boolean') return null
  if ((type === 'TEXT' || type === 'VARIANT' || type === 'INSTANCE_SWAP') && kind === 'string') return null
  if (type === 'SLOT') return `${where} is SLOT. setProperties does not accept it.`
  const sample = kind === 'boolean' ? 'a boolean' : 'a string'
  return `${where} is ${type} and the sample is ${sample}.`
}

function rejectedComponentValue(value: KeyframeValue, where: string): string {
  if (value.type === 'COLOR' || value.type === 'COLOR_POINT') {
    return `${where} is a color. setProperties does not accept a color.`
  }
  if (value.type === 'VECTOR') return `${where} is a vector. setProperties does not accept a vector.`
  return `${where} is ${value.type}. setProperties does not accept it.`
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
    if (sx < 0 || sy < 0) {
      throw new Error(`${where} has scale ${sx}, ${sy}. Negative scale is a flip, and resize cannot write it.`)
    }
    const width = layout.width * sx
    const height = layout.height * sy
    write.width = width
    write.height = height
    // Figma resize cannot go below 0.01. A 100% to 0% scale lands on a tiny positive
    // size, and a stroke would still draw if the box were clamped to 0.01.
    if (!(width >= MIN_SIZE) || !(height >= MIN_SIZE)) {
      node.visible = false
    } else {
      node.visible = rest.visible
      node.resize(width, height)
      const placed = placeAroundOrigin(rest, write.translation ?? { x: 0, y: 0 }, write.rotation ?? 0, layout, sx, sy, where)
      node.rotation = placed.rotation
      node.x = placed.x
      node.y = placed.y
    }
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
  for (const fill of write.fills ?? []) writePaint(node, 'fills', fill.index, fill.color, where)
  for (const stroke of write.strokes ?? []) writePaint(node, 'strokes', stroke.index, stroke.color, where)
  writeCorners(node, write, where)
  writeStrokes(node, write, where)
  writeLayout(node, write, where)
  writeEffects(node, write.effects, where)
  writeTransform3d(node, write, where)
  writePerspective(node, write.perspective, where)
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
  throw new Error(`${label} is ${effect.type}. This step only writes drop shadow, inner shadow, and blur.`)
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
  if (write.offsetX !== undefined || write.offsetY !== undefined || write.spread !== undefined || write.color) {
    throw new Error(`${label} is a ${effect.type} and cannot take shadow fields.`)
  }
  const radius = write.radius !== undefined ? clampMinZero(write.radius, `${label} radius`) : effect.radius
  if (effect.blurType === 'PROGRESSIVE') {
    return {
      ...withoutBindings(effect),
      blurType: 'PROGRESSIVE',
      radius,
      startRadius:
        write.startRadius !== undefined
          ? clampMinZero(write.startRadius, `${label} start radius`)
          : effect.startRadius,
    }
  }
  if (write.startRadius !== undefined) {
    throw new Error(`${label} is a normal blur and cannot take a start radius.`)
  }
  return {
    ...withoutBindings(effect),
    blurType: 'NORMAL',
    radius,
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

// NONE has no stored channels, so an axis this frame did not sample is 0.
// FIXED_ORDER keeps those axes. Rotations are not wrapped; only node.rotation is.
function writeTransform3d(node: SceneNode, write: FrameWrite, where: string): void {
  if (
    write.translateZ === undefined &&
    write.rotateX === undefined &&
    write.rotateY === undefined &&
    write.rotateZ === undefined
  ) {
    return
  }
  if (!('transform3d' in node)) throw new Error(`${where} cannot take a 3D transform.`)
  const current = node.transform3d
  if (current.type === 'FREEFORM') throw new Error(`${where} has a FREEFORM 3D transform and cannot be written.`)
  const translateZ = finiteNumber(
    write.translateZ ?? (current.type === 'FIXED_ORDER' ? current.translateZ : 0),
    `${where} translateZ`,
  )
  const rotateX = finiteNumber(
    write.rotateX ?? (current.type === 'FIXED_ORDER' ? current.rotateX : 0),
    `${where} rotateX`,
  )
  const rotateY = finiteNumber(
    write.rotateY ?? (current.type === 'FIXED_ORDER' ? current.rotateY : 0),
    `${where} rotateY`,
  )
  const rotateZ = finiteNumber(
    write.rotateZ ?? (current.type === 'FIXED_ORDER' ? current.rotateZ : 0),
    `${where} rotateZ`,
  )
  if (current.type === 'NONE') {
    node.transform3d = { type: 'FIXED_ORDER', translateZ, rotateX, rotateY, rotateZ }
    return
  }
  node.transform3d = {
    type: 'FIXED_ORDER',
    translateZ,
    rotateX,
    rotateY,
    rotateZ,
    ...(current.backfaceVisible !== undefined ? { backfaceVisible: current.backfaceVisible } : {}),
    ...(current.visible !== undefined ? { visible: current.visible } : {}),
  }
}

function writePerspective(node: SceneNode, value: number | undefined, where: string): void {
  if (value === undefined) return
  if (!('scene3d' in node)) throw new Error(`${where} has no scene3d and cannot take perspective.`)
  const perspective = finiteNumber(value, `${where} perspective`)
  if (perspective < 0) {
    throw new Error(`${where} perspective is ${perspective}. Perspective must be 0 or greater.`)
  }
  const scene = node.scene3d
  if (!scene) {
    node.scene3d = { perspective, preserve3d: false }
    return
  }
  node.scene3d = {
    perspective,
    preserve3d: scene.preserve3d,
    ...(scene.visible !== undefined ? { visible: scene.visible } : {}),
  }
}

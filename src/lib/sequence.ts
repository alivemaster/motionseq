import { applyFrame, readRest, type FrameWrite, type RestPose } from './apply'
import {
  assertEasingSupported,
  expectColor,
  expectFloat,
  expectVector,
  sampleBinding,
  sampleTimes,
} from './interpolate'
import { stripMotion } from './probe'

const FPS = 60
const SCALE = 1
const EXPORT_PREFIX = 'MotionSeq export - '
const PROBE_PREFIX = 'MotionSeq probe - '
const RESERVED = new Set(['fills', 'strokes', 'effects'])

export class ExportCancelledError extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'ExportCancelledError'
  }
}

export interface ExportHandlers {
  debug: boolean
  isCancelled: () => boolean
  onBegin: (info: { count: number; zipName: string }) => void
  onFrame: (frame: { name: string; bytes: Uint8Array; index: number; count: number }) => void
}

export interface ExportResult {
  notes: string[]
  debugFile?: string
}

interface Channels {
  translationX?: KeyframeBinding
  translationY?: KeyframeBinding
  translationXY?: KeyframeBinding
  rotation?: KeyframeBinding
  width?: KeyframeBinding
  height?: KeyframeBinding
  opacity?: KeyframeBinding
  fills: PaintChannel[]
  strokes: PaintChannel[]
}

interface PaintChannel {
  index: number
  binding: KeyframeBinding
}

interface Plan {
  indexPath: string
  label: string
  channels: Channels
}

interface Scan {
  plans: Plan[]
  notes: string[]
  sawManual: boolean
}

interface PreparedNode {
  node: SceneNode
  label: string
  channels: Channels
  rest?: RestPose
}

let activeClone: FrameNode | null = null

const SCALES = 1

export function selectionSummary(): { frames: number; images: number } {
  const none = { frames: 0, images: 0 }
  let frame: FrameNode
  try {
    frame = resolveFrame()
  } catch {
    return none
  }
  if (frame.timelines.length !== 1) return none
  const duration = frame.timelines[0].duration
  if (!Number.isFinite(duration) || duration <= 0) return none
  const frames = sampleTimes(duration, FPS).length
  return { frames, images: frames * SCALES }
}

export function removeActiveClone(): void {
  const clone = activeClone
  activeClone = null
  if (clone && !clone.removed) clone.remove()
}

export async function exportSelection(handlers: ExportHandlers): Promise<ExportResult> {
  const frame = resolveFrame()
  if (frame.timelines.length === 0) {
    throw new Error(`Frame "${layerName(frame)}" has no Motion timeline.`)
  }
  if (frame.timelines.length > 1) {
    throw new Error(
      `Frame "${layerName(frame)}" has ${frame.timelines.length} timelines. This step exports one timeline.`,
    )
  }
  const duration = frame.timelines[0].duration
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Frame "${layerName(frame)}" has a timeline duration of ${duration}s. Nothing to export.`)
  }

  const scan: Scan = { plans: [], notes: [], sawManual: false }
  walk(frame, (node, indexPath, label) => {
    const channels = readChannels(node.animations, label, scan)
    if (channels) scan.plans.push({ indexPath, label, channels })
  })
  if (!scan.sawManual) {
    throw new Error(`Frame "${layerName(frame)}" has a Motion timeline but no manual tracks.`)
  }
  if (scan.plans.length === 0) {
    throw new Error(
      `Frame "${layerName(frame)}" has no position, rotation, size, opacity, or solid color tracks.\n${scan.notes.join('\n')}`,
    )
  }

  const times = sampleTimes(duration, FPS)
  if (times.length === 0) {
    throw new Error(`Frame "${layerName(frame)}" has no frames at ${FPS}fps.`)
  }

  removeLeftovers()
  const clone = frame.clone()
  clone.name = `${EXPORT_PREFIX}${frame.name}`
  activeClone = clone
  try {
    const parent = frame.parent
    if (!parent || !('appendChild' in parent)) {
      throw new Error('The frame has no parent to hold the temporary copy.')
    }
    parent.appendChild(clone)
    const stripErrors = stripMotion(clone)
    if (stripErrors.length > 0) {
      throw new Error(`Could not remove motion from the copy:\n${stripErrors.join('\n')}`)
    }
    clone.x = frame.x + frame.width + 8000
    clone.y = frame.y

    const prepared = pair(clone, scan.plans)
    const stem = fileStem(frame.name)
    const names = times.map((_, index) => `${stem}_${String(index).padStart(4, '0')}.png`)
    const debugFrames: DebugFrame[] | null = handlers.debug ? [] : null
    handlers.onBegin({ count: times.length, zipName: `${stem}.zip` })

    for (let index = 0; index < times.length; index += 1) {
      if (handlers.isCancelled()) throw new ExportCancelledError()
      if (clone.removed) throw new Error('The temporary copy was removed.')
      const time = times[index]
      const writes = prepared.map((item) => ({ item, write: applyAt(item, time) }))
      const bytes = await clone.exportAsync({
        format: 'PNG',
        constraint: { type: 'SCALE', value: SCALE },
        colorProfile: 'SRGB',
        contentsOnly: true,
        useAbsoluteBounds: true,
      })
      if (handlers.isCancelled()) throw new ExportCancelledError()
      if (debugFrames) {
        debugFrames.push({
          index,
          time,
          name: names[index],
          nodes: writes.map(({ item, write }) => debugNode(item, write)),
        })
      }
      handlers.onFrame({ name: names[index], bytes, index, count: times.length })
    }

    const notes = [`${names[0]} … ${names[names.length - 1]}`, ...scan.notes]
    if (!debugFrames) return { notes }
    notes.push('Debug log: debug.jsonc')
    return { notes, debugFile: debugText(debugFrames) }
  } finally {
    removeActiveClone()
  }
}

function applyAt(item: PreparedNode, time: number): FrameWrite {
  const { channels, label } = item
  const write: FrameWrite = {}
  let dx = 0
  let dy = 0
  let translated = false
  if (channels.translationX) {
    dx += expectFloat(sampleBinding(channels.translationX, time, `${label} TRANSLATION_X`), `${label} TRANSLATION_X`)
    translated = true
  }
  if (channels.translationY) {
    dy += expectFloat(sampleBinding(channels.translationY, time, `${label} TRANSLATION_Y`), `${label} TRANSLATION_Y`)
    translated = true
  }
  if (channels.translationXY) {
    const vector = expectVector(
      sampleBinding(channels.translationXY, time, `${label} TRANSLATION_XY`),
      `${label} TRANSLATION_XY`,
    )
    dx += vector.x
    dy += vector.y
    translated = true
  }
  if (translated) write.translation = { x: dx, y: dy }
  if (channels.rotation) {
    write.rotation = expectFloat(sampleBinding(channels.rotation, time, `${label} ROTATION`), `${label} ROTATION`)
  }
  if (channels.width) {
    write.width = expectFloat(sampleBinding(channels.width, time, `${label} WIDTH`), `${label} WIDTH`)
  }
  if (channels.height) {
    write.height = expectFloat(sampleBinding(channels.height, time, `${label} HEIGHT`), `${label} HEIGHT`)
  }
  if (channels.opacity) {
    write.opacity = expectFloat(sampleBinding(channels.opacity, time, `${label} OPACITY`), `${label} OPACITY`)
  }
  if (channels.fills.length > 0) {
    write.fills = channels.fills.map((paint) => ({
      index: paint.index,
      color: expectColor(
        sampleBinding(paint.binding, time, `${label} fills[${paint.index}]`),
        `${label} fills[${paint.index}]`,
      ),
    }))
  }
  if (channels.strokes.length > 0) {
    write.strokes = channels.strokes.map((paint) => ({
      index: paint.index,
      color: expectColor(
        sampleBinding(paint.binding, time, `${label} strokes[${paint.index}]`),
        `${label} strokes[${paint.index}]`,
      ),
    }))
  }
  applyFrame(item.node, item.rest, write, label)
  return write
}

function pair(clone: FrameNode, plans: Plan[]): PreparedNode[] {
  const clones = new Map<string, SceneNode>()
  walk(clone, (node, indexPath) => {
    clones.set(indexPath, node)
  })
  return plans.map((plan) => {
    const node = clones.get(plan.indexPath)
    if (!node) throw new Error(`${plan.label} is missing from the temporary copy.`)
    const needsRest = Boolean(
      plan.channels.translationX ||
        plan.channels.translationY ||
        plan.channels.translationXY ||
        plan.channels.rotation ||
        plan.channels.width ||
        plan.channels.height,
    )
    return {
      node,
      label: plan.label,
      channels: plan.channels,
      rest: needsRest ? readRest(node, plan.label) : undefined,
    }
  })
}

function readChannels(animations: Animations, label: string, scan: Scan): Channels | null {
  const channels: Channels = { fills: [], strokes: [] }
  let supported = false
  for (const key of Object.keys(animations)) {
    if (RESERVED.has(key)) continue
    const field = key as KeyframePropertyFieldName
    const binding = animations[field]
    if (!binding || binding.tracks.length === 0) continue
    scan.sawManual = true
    if (hasText(binding)) {
      scan.notes.push(`Skipped text track ${field} on ${label}.`)
      continue
    }
    const where = `${label} ${field}`
    switch (field) {
      case 'TRANSLATION_X':
        assertTracks(binding, where)
        channels.translationX = binding
        supported = true
        break
      case 'TRANSLATION_Y':
        assertTracks(binding, where)
        channels.translationY = binding
        supported = true
        break
      case 'TRANSLATION_XY':
        assertTracks(binding, where)
        channels.translationXY = binding
        supported = true
        break
      case 'ROTATION':
        assertTracks(binding, where)
        channels.rotation = binding
        supported = true
        break
      case 'WIDTH':
        assertTracks(binding, where)
        channels.width = binding
        supported = true
        break
      case 'HEIGHT':
        assertTracks(binding, where)
        channels.height = binding
        supported = true
        break
      case 'OPACITY':
        assertTracks(binding, where)
        channels.opacity = binding
        supported = true
        break
      default:
        scan.notes.push(`Skipped ${field} on ${label}.`)
    }
  }
  supported = collectPaints(animations.fills, 'fills', channels.fills, label, scan) || supported
  supported = collectPaints(animations.strokes, 'strokes', channels.strokes, label, scan) || supported
  noteEffects(animations.effects, label, scan)
  return supported ? channels : null
}

function collectPaints(
  paints: Animations['fills'],
  collection: 'fills' | 'strokes',
  into: PaintChannel[],
  label: string,
  scan: Scan,
): boolean {
  if (!paints) return false
  let supported = false
  for (const [index, paint] of Object.entries(paints)) {
    if (!paint) continue
    if (!isBinding(paint)) {
      const properties = paint.properties
      if (!properties) continue
      for (const propertyId of Object.keys(properties)) {
        const binding = properties[propertyId]
        if (!binding || binding.tracks.length === 0) continue
        scan.sawManual = true
        scan.notes.push(`Skipped ${collection}[${index}] component property ${propertyId} on ${label}.`)
      }
      continue
    }
    if (paint.tracks.length === 0) continue
    scan.sawManual = true
    if (hasText(paint)) {
      scan.notes.push(`Skipped text track ${collection}[${index}] on ${label}.`)
      continue
    }
    const where = `${label} ${collection}[${index}]`
    assertTracks(paint, where)
    into.push({ index: Number(index), binding: paint })
    supported = true
  }
  return supported
}

function noteEffects(effects: Animations['effects'], label: string, scan: Scan): void {
  if (!effects) return
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    for (const field of Object.keys(effect)) {
      if (field === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const propertyId of Object.keys(properties)) {
          const binding = properties[propertyId]
          if (!binding || binding.tracks.length === 0) continue
          scan.sawManual = true
          scan.notes.push(`Skipped effects[${index}] component property ${propertyId} on ${label}.`)
        }
        continue
      }
      const binding = effect[field as EffectKeyframeFieldName]
      if (!binding || binding.tracks.length === 0) continue
      scan.sawManual = true
      scan.notes.push(`Skipped effects[${index}].${field} on ${label}.`)
    }
  }
}

function assertTracks(binding: KeyframeBinding, where: string): void {
  for (const track of binding.tracks) {
    if (track.keyframes.length === 0) throw new Error(`${where} has a track with no keyframes.`)
    const frames = [...track.keyframes].sort((a, b) => a.timelinePosition - b.timelinePosition)
    for (const frame of frames.slice(1)) {
      assertEasingSupported(frame.easing, `${where} at ${seconds(frame.timelinePosition)}s`)
    }
  }
}

function hasText(binding: KeyframeBinding): boolean {
  if (binding.baseValue.type === 'TEXT_DATA') return true
  return binding.tracks.some((track) => track.keyframes.some((frame) => frame.value.type === 'TEXT_DATA'))
}

function isBinding(value: object): value is KeyframeBinding {
  return 'tracks' in value && 'baseValue' in value && 'timelineDuration' in value
}

function resolveFrame(): FrameNode {
  const selection = figma.currentPage.selection
  if (selection.length === 0) {
    throw new Error('Nothing is selected. Select one frame with a Motion timeline, or a layer inside it.')
  }
  const frames: FrameNode[] = []
  const seen = new Set<string>()
  const problems: string[] = []
  for (const node of selection) {
    if (isMarked(node, PROBE_PREFIX)) {
      problems.push('The selection is a probe clone. Select the source frame.')
      continue
    }
    if (isMarked(node, EXPORT_PREFIX)) {
      problems.push('The selection is an export copy. Select the source frame.')
      continue
    }
    const frame = topLevelFrame(node)
    if (!frame) {
      problems.push(`"${layerName(node)}" is not inside a top-level frame.`)
      continue
    }
    if (seen.has(frame.id)) continue
    seen.add(frame.id)
    frames.push(frame)
  }
  if (frames.length > 1) {
    throw new Error('Select a single frame. This step exports one frame at a time.')
  }
  if (frames.length === 0) {
    throw new Error(problems[0] ?? 'No top-level frame found. The source must be a frame on the page or in a section.')
  }
  return frames[0]
}

function topLevelFrame(node: SceneNode): FrameNode | undefined {
  if (node.type === 'FRAME' && isTopLevel(node)) return node
  const frame = node.getTopLevelFrame()
  if (frame && isTopLevel(frame)) return frame
  return undefined
}

function isTopLevel(node: SceneNode): boolean {
  const parent = node.parent
  return parent?.type === 'PAGE' || parent?.type === 'SECTION'
}

function isMarked(node: BaseNode, prefix: string): boolean {
  let current: BaseNode | null = node
  while (current) {
    if (current.name.startsWith(prefix)) return true
    if (current.type === 'PAGE' || current.type === 'DOCUMENT') return false
    current = current.parent
  }
  return false
}

function removeLeftovers(): void {
  const page = figma.currentPage
  for (const child of [...page.children]) {
    if (child.name.startsWith(EXPORT_PREFIX)) {
      child.remove()
      continue
    }
    if (child.type !== 'SECTION') continue
    for (const nested of [...child.children]) {
      if (nested.name.startsWith(EXPORT_PREFIX)) nested.remove()
    }
  }
}

function walk(
  node: SceneNode,
  visit: (node: SceneNode, indexPath: string, label: string) => void,
  indexPath = '0',
  label = layerName(node),
): void {
  visit(node, indexPath, label)
  if (!('children' in node)) return
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]
    walk(child, visit, `${indexPath}/${index}`, `${label}/${layerName(child)}#${index}`)
  }
}

function fileStem(name: string): string {
  const stem = name.replace(/[\\/:*?"<>|]/g, '_').trim()
  return stem.length > 0 ? stem : 'frame'
}

function layerName(node: { name: string }): string {
  return node.name.replace(/\s+/g, ' ')
}

function seconds(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  return String(Math.round(value * 1e4) / 1e4)
}

interface DebugFrame {
  index: number
  time: number
  name: string
  nodes: DebugNode[]
}

interface DebugNode {
  label: string
  rest?: {
    x: number
    y: number
    rotation: number
    width: number
    height: number
    aspect: { x: number; y: number } | null
  }
  write: FrameWrite
  pose: DebugPose
}

interface DebugPose {
  x?: number
  y?: number
  rotation?: number
  width?: number
  height?: number
  relativeTransform?: [[number, number, number], [number, number, number]]
  opacity?: number
  layoutPositioning?: 'AUTO' | 'ABSOLUTE'
  parentLayout: string | null
  renderBounds?: { x: number; y: number; width: number; height: number } | null
  fills?: DebugPaint[] | 'mixed'
  strokes?: DebugPaint[] | 'mixed'
}

interface DebugPaint {
  type: string
  visible?: boolean
  color?: RGBA
}

const DEBUG_HEADER = `// MotionSeq debug log.
// Produced when Debug is checked. One JSON array, in export order.
// Item i is frame i (from 0). Numbers are raw samples and read-backs, not rounded.
// Only layers that were written this frame are listed. Skipped tracks stay in the plugin status text.
//
// index
//     Frame index, from 0.
// time
//     Sample time in seconds. Equal to index / fps, and less than the timeline duration.
// name
//     PNG file name for this frame.
// nodes[].label
//     Layer path. A same-named sibling is marked with #index.
// nodes[].rest
//     Layout pose after motion was removed. Every frame is recomputed from this pose.
//     Present only when the layer takes position, rotation, or size.
//     x, y: top-left in the parent. rotation: rest angle in degrees, positive counterclockwise, same sign as node.rotation.
//     width, height: rest size. aspect: locked ratio {x, y}, or null when proportions are not locked.
// nodes[].write
//     Sampled values for this frame, before they are clamped or wrapped. Missing fields were not animated.
//     translation: offset in the layer's own axes, x right, y down. It is not an absolute position.
//         The write rotates that offset by the rest angle, then solves the top-left so the visual center stays the pivot.
//         pose.x/y is therefore not rest.x/y + translation.
//     rotation: degrees added to the rest angle, not wrapped. node.rotation is wrapped to -180..180.
//     width, height: sampled size. If only one side is sampled and aspect is set, the other side follows the ratio.
//     opacity: 0-1.
//     fills, strokes: solid paints. index is the paints array index. color r/g/b/a are 0-1.
//         RGB is written to paint.color. A is written to paint.opacity.
// nodes[].pose
//     Properties read back from the temporary copy after the write and after exportAsync.
//     These are the static values the PNG used. Opacity and color channels are clamped to 0-1.
//     x, y, rotation, width, height, opacity: the node fields of those names.
//     relativeTransform: Figma's 2x3 matrix relative to the parent, [[a, b, tx], [c, d, ty]].
//     layoutPositioning: AUTO or ABSOLUTE. Omitted when the node has no such field.
//     parentLayout: the parent's layoutMode, or null when the parent is not an auto-layout frame.
//     renderBounds: absoluteRenderBounds, or null when the node has no pixels. Omitted when the node has no such field.
//     fills, strokes: paints read back. color.a is paint.opacity. A non-solid paint records type and visible only.
//         fills is "mixed" when the node reported mixed fills. Omitted when the node has no such field.`

function debugText(frames: DebugFrame[]): string {
  return `${DEBUG_HEADER}\n${JSON.stringify(frames, null, 2)}\n`
}

function debugNode(item: PreparedNode, write: FrameWrite): DebugNode {
  const node: DebugNode = {
    label: item.label,
    write: copyWrite(write),
    pose: readPose(item.node),
  }
  if (item.rest) node.rest = copyRest(item.rest)
  return node
}

function copyRest(rest: RestPose): NonNullable<DebugNode['rest']> {
  return {
    x: rest.x,
    y: rest.y,
    rotation: rest.rotation,
    width: rest.width,
    height: rest.height,
    aspect: rest.aspect ? { x: rest.aspect.x, y: rest.aspect.y } : null,
  }
}

function copyWrite(write: FrameWrite): FrameWrite {
  return {
    ...(write.translation ? { translation: { x: write.translation.x, y: write.translation.y } } : {}),
    ...(write.rotation !== undefined ? { rotation: write.rotation } : {}),
    ...(write.width !== undefined ? { width: write.width } : {}),
    ...(write.height !== undefined ? { height: write.height } : {}),
    ...(write.opacity !== undefined ? { opacity: write.opacity } : {}),
    ...(write.fills
      ? { fills: write.fills.map((fill) => ({ index: fill.index, color: { ...fill.color } })) }
      : {}),
    ...(write.strokes
      ? { strokes: write.strokes.map((stroke) => ({ index: stroke.index, color: { ...stroke.color } })) }
      : {}),
  }
}

function readPose(node: SceneNode): DebugPose {
  const pose: DebugPose = {
    parentLayout: node.parent && 'layoutMode' in node.parent ? node.parent.layoutMode : null,
  }
  if ('x' in node && 'rotation' in node && 'relativeTransform' in node) {
    pose.x = node.x
    pose.y = node.y
    pose.rotation = node.rotation
    pose.width = node.width
    pose.height = node.height
    const transform = node.relativeTransform
    pose.relativeTransform = [
      [transform[0][0], transform[0][1], transform[0][2]],
      [transform[1][0], transform[1][1], transform[1][2]],
    ]
  }
  if ('opacity' in node) pose.opacity = node.opacity
  if ('layoutPositioning' in node) pose.layoutPositioning = node.layoutPositioning
  if ('absoluteRenderBounds' in node) {
    const bounds = node.absoluteRenderBounds
    pose.renderBounds = bounds
      ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      : null
  }
  if ('fills' in node) {
    pose.fills = node.fills === figma.mixed ? 'mixed' : plainPaints(node.fills)
  }
  if ('strokes' in node) pose.strokes = plainPaints(node.strokes)
  return pose
}

function plainPaints(paints: readonly Paint[]): DebugPaint[] {
  return paints.map((paint) => {
    const plain: DebugPaint = { type: paint.type }
    if (typeof paint.visible === 'boolean') plain.visible = paint.visible
    if (paint.type === 'SOLID') {
      plain.color = {
        r: paint.color.r,
        g: paint.color.g,
        b: paint.color.b,
        a: paint.opacity ?? 1,
      }
    }
    return plain
  })
}

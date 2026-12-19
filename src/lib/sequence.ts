import {
  applyFrame,
  captureTrimSource,
  componentPropertyBlock,
  imageFillWindow,
  owningInstance,
  pathTrimBlock,
  perspectiveBlock,
  readComponentValue,
  readRest,
  scaleBlock,
  transform3dBlock,
  writeComponentProperty,
  type ComponentPropertyWrite,
  type EffectWrite,
  type FrameWrite,
  type RestPose,
} from './apply'
import { assertEasingSupported, expectColor, expectFloat, expectVector, sampleBinding, sampleTimes } from './interpolate'
import type { ExportItem, ExportRequest, FrameReport, ImageFormat, ScaleRow, SummaryMessage } from './messages'
import { clearsBackground, fileName, foldersFor, itemFromScale, resolvedPrefix, skipReason, zipNameFor, zipPath } from './names'
import { motionList, motionMap, stripMotion } from './probe'

const EXPORT_PREFIX = 'MotionSeq export - '
const PROBE_PREFIX = 'MotionSeq probe - '
const RESERVED = new Set(['fills', 'strokes', 'effects'])
const DEFAULT_ROW: ScaleRow = { format: 'PNG', scale: 1, suffix: '' }

export class ExportCancelledError extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'ExportCancelledError'
  }
}

export interface ExportHandlers {
  job: ExportRequest
  isCancelled: () => boolean
  onBegin: (info: { count: number; zipName: string }) => void
  onFrame: (frame: {
    name: string
    bytes: Uint8Array
    index: number
    count: number
    frame: number
    frameCount: number
    row: number
    rowCount: number
    scale: number
    fps: number
    format: ImageFormat
    board: string
  }) => Promise<void>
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
  scaleX?: KeyframeBinding
  scaleY?: KeyframeBinding
  scaleXY?: KeyframeBinding
  opacity?: KeyframeBinding
  cornerRadius?: KeyframeBinding
  topLeftRadius?: KeyframeBinding
  topRightRadius?: KeyframeBinding
  bottomLeftRadius?: KeyframeBinding
  bottomRightRadius?: KeyframeBinding
  strokeWeight?: KeyframeBinding
  strokeTopWeight?: KeyframeBinding
  strokeBottomWeight?: KeyframeBinding
  strokeLeftWeight?: KeyframeBinding
  strokeRightWeight?: KeyframeBinding
  itemSpacing?: KeyframeBinding
  counterAxisSpacing?: KeyframeBinding
  paddingLeft?: KeyframeBinding
  paddingRight?: KeyframeBinding
  paddingTop?: KeyframeBinding
  paddingBottom?: KeyframeBinding
  gridRowGap?: KeyframeBinding
  gridColumnGap?: KeyframeBinding
  pathTrimStart?: KeyframeBinding
  pathTrimEnd?: KeyframeBinding
  translateZ?: KeyframeBinding
  rotateX?: KeyframeBinding
  rotateY?: KeyframeBinding
  rotateZ?: KeyframeBinding
  perspective?: KeyframeBinding
  fills: PaintChannel[]
  strokes: PaintChannel[]
  effects: EffectChannel[]
  componentProperties: ComponentPropChannel[]
}

type FloatChannel = Exclude<
  keyof Channels,
  | 'fills'
  | 'strokes'
  | 'effects'
  | 'componentProperties'
  | 'translationX'
  | 'translationY'
  | 'translationXY'
  | 'rotation'
  | 'width'
  | 'height'
  | 'scaleX'
  | 'scaleY'
  | 'scaleXY'
  | 'opacity'
  | 'pathTrimStart'
  | 'pathTrimEnd'
  | 'translateZ'
  | 'rotateX'
  | 'rotateY'
  | 'rotateZ'
  | 'perspective'
>

const FLOAT_FIELDS: Partial<Record<KeyframePropertyFieldName, FloatChannel>> = {
  CORNER_RADIUS: 'cornerRadius',
  RECTANGLE_TOP_LEFT_CORNER_RADIUS: 'topLeftRadius',
  RECTANGLE_TOP_RIGHT_CORNER_RADIUS: 'topRightRadius',
  RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS: 'bottomLeftRadius',
  RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS: 'bottomRightRadius',
  STROKE_WEIGHT: 'strokeWeight',
  BORDER_TOP_WEIGHT: 'strokeTopWeight',
  BORDER_BOTTOM_WEIGHT: 'strokeBottomWeight',
  BORDER_LEFT_WEIGHT: 'strokeLeftWeight',
  BORDER_RIGHT_WEIGHT: 'strokeRightWeight',
  STACK_SPACING: 'itemSpacing',
  STACK_COUNTER_SPACING: 'counterAxisSpacing',
  STACK_PADDING_LEFT: 'paddingLeft',
  STACK_PADDING_TOP: 'paddingTop',
  STACK_PADDING_RIGHT: 'paddingRight',
  STACK_PADDING_BOTTOM: 'paddingBottom',
  GRID_ROW_GAP: 'gridRowGap',
  GRID_COLUMN_GAP: 'gridColumnGap',
}

interface EffectChannel {
  index: number
  offsetX?: KeyframeBinding
  offsetY?: KeyframeBinding
  radius?: KeyframeBinding
  startRadius?: KeyframeBinding
  spread?: KeyframeBinding
  color?: KeyframeBinding
}

interface PaintChannel {
  index: number
  binding: KeyframeBinding
}

interface ComponentPropChannel {
  propertyId: string
  binding: KeyframeBinding
}

interface PropertyTarget {
  id: string
  instance: InstanceNode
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
  issue: string | null
}

interface Target {
  frame: FrameNode
  source: SceneNode
}

interface Inspection {
  report: FrameReport
  plans: Plan[]
}

interface ItemRun {
  item: ExportItem
  times: number[]
}

interface Ready {
  frame: FrameNode
  name: string
  runs: ItemRun[]
  plans: Plan[]
  notes: string[]
  folder: string | null
}

interface PreparedNode {
  node: SceneNode
  label: string
  channels: Channels
  rest?: RestPose
  propertyTargets: PropertyTarget[]
}

let activeClone: FrameNode | null = null

export function selectionReport(): SummaryMessage {
  const { notice, targets } = collectTargets()
  return { type: 'summary', notice, frames: targets.map((target) => inspect(target).report) }
}

export function removeActiveClone(): void {
  const clone = activeClone
  activeClone = null
  if (clone && !clone.removed) clone.remove()
}

export async function exportSelection(handlers: ExportHandlers): Promise<ExportResult> {
  const job = handlers.job
  const { notice, targets } = collectTargets()
  if (targets.length === 0) throw new Error(notice ?? 'Nothing to export.')

  const notes: string[] = []
  if (notice) notes.push(notice)
  const ready: Ready[] = []
  for (const target of targets) {
    const inspection = inspect(target)
    const problem = boardProblem(inspection, job)
    if (problem) {
      notes.push(problem)
      continue
    }
    const duration = inspection.report.duration
    if (duration === null) continue
    const items = job.itemsLocked
      ? job.items
      : inspection.report.scales.map((row) => itemFromScale(row))
    ready.push({
      frame: target.frame,
      name: inspection.report.name,
      runs: items.map((item) => ({ item, times: sampleTimes(duration, item.fps) })),
      plans: inspection.plans,
      notes: inspection.report.notes,
      folder: null,
    })
  }
  if (ready.length === 0) throw new Error(notes.join('\n') || 'Nothing to export.')

  const folders = foldersFor(ready.map((board) => board.name))
  ready.forEach((board, index) => {
    board.folder = folders[index] ?? null
  })
  const count = ready.reduce(
    (sum, board) => sum + board.runs.reduce((images, run) => images + run.times.length, 0),
    0,
  )
  handlers.onBegin({ count, zipName: zipNameFor(ready.map((board) => board.name)) })

  removeActiveClone()
  removeLeftovers()
  const debug: DebugLog | null = job.debug ? { boards: [], frames: [] } : null
  let index = 0
  for (const board of ready) {
    if (handlers.isCancelled()) throw new ExportCancelledError()
    try {
      index = await exportBoard(board, handlers, index, count, debug)
      for (const note of board.notes) notes.push(`${board.name}: ${note}`)
    } catch (error) {
      if (error instanceof ExportCancelledError) throw error
      notes.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (index === 0) throw new Error(notes.join('\n') || 'Nothing was exported.')
  if (debug) {
    notes.push('Debug log: debug.jsonc')
    return { notes, debugFile: debugText(debug) }
  }
  return { notes }
}

async function exportBoard(
  board: Ready,
  handlers: ExportHandlers,
  index: number,
  count: number,
  debug: DebugLog | null,
): Promise<number> {
  const { frame } = board
  const clone = frame.clone()
  clone.name = `${EXPORT_PREFIX}${frame.name}`
  activeClone = clone
  try {
    const parent = frame.parent
    if (!parent || !('appendChild' in parent)) {
      throw new Error(`Frame "${board.name}" has no parent to hold the temporary copy.`)
    }
    parent.appendChild(clone)
    const stripErrors = stripMotion(clone)
    if (stripErrors.length > 0) {
      throw new Error(`Could not remove motion from "${board.name}":\n${stripErrors.join('\n')}`)
    }
    clone.x = frame.x + frame.width + 8000
    clone.y = frame.y

    const prepared = pair(clone, board.plans)
    await detachEffectStyles(prepared)
    await bakeScaleImages(prepared)
    const keepsBackground = board.runs.some((run) => !clearsBackground(run.item))
    const ignoresBackground = board.runs.some((run) => clearsBackground(run.item))
    const savedFill = keepsBackground && ignoresBackground ? readFrameFill(clone, board.name) : null
    const motion = debug ? readBoardMotion(frame, board.name) : null
    let loggedBoard = false
    let transparent = false
    for (let runIndex = 0; runIndex < board.runs.length; runIndex += 1) {
      const run = board.runs[runIndex]
      if (!run) continue
      if (clearsBackground(run.item)) {
        if (!transparent) {
          await clearFrameFill(clone)
          transparent = true
        }
      } else if (transparent && savedFill) {
        await restoreFrameFill(clone, savedFill)
        transparent = false
      }
      const prefix = resolvedPrefix(run.item.prefix, frame.name)
      for (let frameIndex = 0; frameIndex < run.times.length; frameIndex += 1) {
        if (handlers.isCancelled()) throw new ExportCancelledError()
        if (clone.removed) throw new Error(`The temporary copy of "${board.name}" was removed.`)
        const time = run.times[frameIndex]
        if (time === undefined) continue
        const writes: { item: PreparedNode; write: FrameWrite }[] = []
        for (const item of prepared) writes.push({ item, write: await applyAt(item, time) })
        // JPG rows are encoded in the UI from this PNG. format 'JPG' would flatten alpha here.
        const bytes = await clone.exportAsync({
          format: 'PNG',
          constraint: { type: 'SCALE', value: run.item.scale },
          colorProfile: 'SRGB',
          contentsOnly: true,
          useAbsoluteBounds: true,
        })
        if (handlers.isCancelled()) throw new ExportCancelledError()
        const name = zipPath(
          board.folder,
          fileName(prefix, run.item.connector, run.item.start + frameIndex, run.item.digits, run.item.suffix, run.item.format),
        )
        await handlers.onFrame({
          name,
          bytes,
          index,
          count,
          frame: frameIndex + 1,
          frameCount: run.times.length,
          row: runIndex + 1,
          rowCount: board.runs.length,
          scale: run.item.scale,
          fps: run.item.fps,
          format: run.item.format,
          board: board.name,
        })
        index += 1
        if (debug && motion) {
          if (!loggedBoard) {
            debug.boards.push(motion)
            loggedBoard = true
          }
          debug.frames.push({
            board: board.name,
            index: frameIndex,
            time,
            fps: run.item.fps,
            scale: run.item.scale,
            name,
            nodes: writes.map(({ item, write }) => debugNode(item, write)),
          })
        }
      }
    }
    return index
  } finally {
    removeActiveClone()
  }
}

interface SavedFill {
  styleId: string
  paints: string
}

function readFrameFill(frame: FrameNode, name: string): SavedFill {
  if (typeof frame.fillStyleId !== 'string' || frame.fills === figma.mixed) {
    throw new Error(`Frame "${name}" has mixed fills, so its background cannot be kept on some rows and ignored on others.`)
  }
  return { styleId: frame.fillStyleId, paints: JSON.stringify(frame.fills) }
}

async function restoreFrameFill(frame: FrameNode, saved: SavedFill): Promise<void> {
  if (saved.styleId !== '') {
    await frame.setFillStyleIdAsync(saved.styleId)
    return
  }
  const paints: unknown = JSON.parse(saved.paints)
  if (!Array.isArray(paints)) throw new Error('Could not restore the frame fill for the next export row.')
  frame.fills = paints as Paint[]
}

async function clearFrameFill(clone: FrameNode): Promise<void> {
  const styleId = clone.fillStyleId
  if (typeof styleId === 'string' && styleId !== '') await clone.setFillStyleIdAsync('')
  clone.fills = []
}

async function applyAt(item: PreparedNode, time: number): Promise<FrameWrite> {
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
  const scale = sampleScale(channels, label, time)
  if (scale) {
    write.scaleX = scale.x
    write.scaleY = scale.y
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
  for (const field of Object.keys(FLOAT_FIELDS) as KeyframePropertyFieldName[]) {
    const key = FLOAT_FIELDS[field]
    if (!key) continue
    const binding = channels[key]
    if (!binding) continue
    write[key] = expectFloat(sampleBinding(binding, time, `${label} ${field}`), `${label} ${field}`)
  }
  if (channels.effects.length > 0) write.effects = channels.effects.map((effect) => sampleEffect(effect, time, label))
  if (channels.pathTrimStart) {
    write.pathTrimStart = expectFloat(
      sampleBinding(channels.pathTrimStart, time, `${label} PATH_TRIM_START`),
      `${label} PATH_TRIM_START`,
    )
  }
  if (channels.pathTrimEnd) {
    write.pathTrimEnd = expectFloat(
      sampleBinding(channels.pathTrimEnd, time, `${label} PATH_TRIM_END`),
      `${label} PATH_TRIM_END`,
    )
  }
  if (channels.translateZ) {
    write.translateZ = expectFloat(
      sampleBinding(channels.translateZ, time, `${label} TRANSFORM_3D_TRANSLATION_Z`),
      `${label} TRANSFORM_3D_TRANSLATION_Z`,
    )
  }
  if (channels.rotateX) {
    write.rotateX = expectFloat(
      sampleBinding(channels.rotateX, time, `${label} TRANSFORM_3D_ROTATION_X`),
      `${label} TRANSFORM_3D_ROTATION_X`,
    )
  }
  if (channels.rotateY) {
    write.rotateY = expectFloat(
      sampleBinding(channels.rotateY, time, `${label} TRANSFORM_3D_ROTATION_Y`),
      `${label} TRANSFORM_3D_ROTATION_Y`,
    )
  }
  if (channels.rotateZ) {
    write.rotateZ = expectFloat(
      sampleBinding(channels.rotateZ, time, `${label} TRANSFORM_3D_ROTATION_Z`),
      `${label} TRANSFORM_3D_ROTATION_Z`,
    )
  }
  if (channels.perspective) {
    write.perspective = expectFloat(
      sampleBinding(channels.perspective, time, `${label} SCENE_3D_PERSPECTIVE`),
      `${label} SCENE_3D_PERSPECTIVE`,
    )
  }
  const properties = sampleComponentProperties(item, time)
  if (properties.length > 0) write.componentProperties = properties
  await applyFrame(item.node, item.rest, write, label)
  return write
}

function sampleComponentProperties(item: PreparedNode, time: number): ComponentPropertyWrite[] {
  return item.channels.componentProperties.map((property, index) => {
    const where = `${item.label} component property ${property.propertyId}`
    const value = readComponentValue(sampleBinding(property.binding, time, where), where)
    const target = item.propertyTargets[index]
    if (!target || target.id !== property.propertyId) throw new Error(`${where} is not on an instance.`)
    writeComponentProperty(target.instance, property.propertyId, value, where)
    return { id: property.propertyId, value }
  })
}

function sampleEffect(effect: EffectChannel, time: number, label: string): EffectWrite {
  const where = `${label} effects[${effect.index}]`
  const write: EffectWrite = { index: effect.index }
  if (effect.offsetX) {
    write.offsetX = expectFloat(sampleBinding(effect.offsetX, time, `${where}.OFFSET_X`), `${where}.OFFSET_X`)
  }
  if (effect.offsetY) {
    write.offsetY = expectFloat(sampleBinding(effect.offsetY, time, `${where}.OFFSET_Y`), `${where}.OFFSET_Y`)
  }
  if (effect.radius) {
    write.radius = expectFloat(sampleBinding(effect.radius, time, `${where}.RADIUS`), `${where}.RADIUS`)
  }
  if (effect.startRadius) {
    write.startRadius = expectFloat(
      sampleBinding(effect.startRadius, time, `${where}.START_RADIUS`),
      `${where}.START_RADIUS`,
    )
  }
  if (effect.spread) {
    write.spread = expectFloat(sampleBinding(effect.spread, time, `${where}.SPREAD`), `${where}.SPREAD`)
  }
  if (effect.color) {
    write.color = expectColor(sampleBinding(effect.color, time, `${where}.COLOR`), `${where}.COLOR`)
  }
  return write
}

async function bakeScaleImages(nodes: PreparedNode[]): Promise<void> {
  for (const item of nodes) {
    if (!item.rest) continue
    if (!item.channels.scaleX && !item.channels.scaleY && !item.channels.scaleXY) continue
    if (!('fills' in item.node) || item.node.fills === figma.mixed) continue
    const next = item.node.fills.slice()
    let changed = false
    for (let index = 0; index < next.length; index += 1) {
      const paint = next[index]
      if (!paint || paint.type !== 'IMAGE') continue
      if ((paint.scaleMode !== 'FILL' && paint.scaleMode !== 'FIT') || paint.rotation) continue
      if (!paint.imageHash) continue
      const image = figma.getImageByHash(paint.imageHash)
      if (!image) throw new Error(`${item.label} has an image fill that could not be read.`)
      const size = await image.getSizeAsync()
      const crop = imageFillWindow(paint.scaleMode, size.width, size.height, item.rest.width, item.rest.height)
      if (!crop) throw new Error(`${item.label} has an image fill that could not be scaled.`)
      next[index] = { ...paint, scaleMode: 'CROP', imageTransform: crop }
      changed = true
    }
    if (changed) item.node.fills = next
  }
}

async function detachEffectStyles(nodes: PreparedNode[]): Promise<void> {
  for (const item of nodes) {
    if (item.channels.effects.length === 0) continue
    const node = item.node
    if (!('effectStyleId' in node)) continue
    if (node.effectStyleId === '') continue
    try {
      await node.setEffectStyleIdAsync('')
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      throw new Error(`Could not detach the effect style on ${item.label}: ${text}`)
    }
  }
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
        plan.channels.height ||
        plan.channels.scaleX ||
        plan.channels.scaleY ||
        plan.channels.scaleXY,
    )
    if (plan.channels.pathTrimStart || plan.channels.pathTrimEnd) captureTrimSource(node, plan.label)
    return {
      node,
      label: plan.label,
      channels: plan.channels,
      rest: needsRest ? readRest(node, plan.label) : undefined,
      propertyTargets: plan.channels.componentProperties.map((property) => {
        const instance = owningInstance(node, property.propertyId)
        if (!instance) throw new Error(`${plan.label} component property ${property.propertyId} is not on an instance.`)
        return { id: property.propertyId, instance }
      }),
    }
  })
}

// Style-generated keyframes are timed from 0 inside the style. timelineOffset places
// that style on the timeline. Manual keyframes already use timeline time.
function placed(node: SceneNode, binding: KeyframeBinding, field: string): KeyframeBinding {
  const start = styleOffset(node, field)
  if (start === 0) return binding
  const manualIds = manualKeyframeIds(node, field)
  let shifted = false
  const tracks = binding.tracks.map((track) => {
    if (track.keyframes.some((keyframe) => manualIds.has(keyframe.id))) return track
    shifted = true
    return {
      id: track.id,
      keyframeOperation: track.keyframeOperation,
      keyframes: track.keyframes.map((keyframe) => ({
        id: keyframe.id,
        timelinePosition: keyframe.timelinePosition + start,
        value: keyframe.value,
        easing: keyframe.easing,
      })),
    }
  })
  if (!shifted) return binding
  return { baseValue: binding.baseValue, timelineDuration: binding.timelineDuration, tracks }
}

function styleOffset(node: SceneNode, field: string): number {
  const styles = motionList<AppliedAnimationStyle>(node.animationStyles)
  if (styles.length === 0) return 0
  const matched = styles.filter((style) => styleDrives(style, field))
  if (matched.length === 1) return offsetOf(matched[0])
  if (styles.length === 1) return offsetOf(styles[0])
  const first = offsetOf(styles[0])
  if (styles.every((style) => offsetOf(style) === first)) return first
  return 0
}

function offsetOf(style: AppliedAnimationStyle | undefined): number {
  const value = style?.timelineOffset
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function styleDrives(style: AppliedAnimationStyle, field: string): boolean {
  const hint = styleHint(style)
  if (hint === 'opacity') return field === 'OPACITY'
  if (hint === 'scale') return field === 'SCALE_X' || field === 'SCALE_Y' || field === 'SCALE_XY'
  if (hint === 'rotation') return field === 'ROTATION'
  if (hint === 'move') return field === 'TRANSLATION_X' || field === 'TRANSLATION_Y' || field === 'TRANSLATION_XY'
  if (hint === 'size') return field === 'WIDTH' || field === 'HEIGHT'
  if (hint === 'blur') return field.endsWith('.RADIUS') || field.endsWith('.START_RADIUS')
  return false
}

function styleHint(style: AppliedAnimationStyle): 'opacity' | 'scale' | 'rotation' | 'move' | 'size' | 'blur' | null {
  const propType = style.type === 'FIGMA' && typeof style.props?.type === 'string' ? style.props.type : ''
  const text = `${style.name} ${style.styleId} ${propType}`.toLowerCase()
  if (text.includes('opacity') || text.includes('fade')) return 'opacity'
  if (text.includes('scale')) return 'scale'
  if (text.includes('rotation') || text.includes('rotate') || text.includes('spin')) return 'rotation'
  if (text.includes('blur')) return 'blur'
  if (text.includes('size')) return 'size'
  if (text.includes('position') || text.includes('move') || text.includes('slide') || text.includes('translat')) {
    return 'move'
  }
  return null
}

function manualKeyframeIds(node: SceneNode, field: string): Set<string> {
  const ids = new Set<string>()
  const binding = manualBinding(node, field)
  if (!binding) return ids
  for (const keyframe of binding.keyframes) ids.add(keyframe.id)
  return ids
}

function manualBinding(node: SceneNode, field: string): ManualKeyframeBinding | null {
  const manual = motionMap<ManualKeyframeTracks>(node.manualKeyframeTracks)
  if (!manual) return null
  const property = manual[field as KeyframePropertyFieldName]
  if (isManualBinding(property)) return property
  const paintMatch = /^(fills|strokes)\[(\d+)\]$/.exec(field)
  if (paintMatch) {
    const collection = paintMatch[1] as 'fills' | 'strokes'
    const paint = manual[collection]?.[Number(paintMatch[2])]
    return isManualBinding(paint) ? paint : null
  }
  const propertyMatch = /^(fills|strokes)\[(\d+)\]\.properties\.(.+)$/.exec(field)
  if (propertyMatch) {
    const collection = propertyMatch[1] as 'fills' | 'strokes'
    const paint = manual[collection]?.[Number(propertyMatch[2])]
    const properties = paint && 'properties' in paint ? paint.properties : undefined
    const binding = properties?.[propertyMatch[3] ?? '']
    return isManualBinding(binding) ? binding : null
  }
  const effectMatch = /^effects\[(\d+)\]\.([A-Z0-9_]+)$/.exec(field)
  if (effectMatch) {
    const effect = manual.effects?.[Number(effectMatch[1])]?.[effectMatch[2] as EffectKeyframeFieldName]
    return isManualBinding(effect) ? effect : null
  }
  const effectProperty = /^effects\[(\d+)\]\.properties\.(.+)$/.exec(field)
  if (!effectProperty) return null
  const binding = manual.effects?.[Number(effectProperty[1])]?.properties?.[effectProperty[2] ?? '']
  return isManualBinding(binding) ? binding : null
}

function readChannels(node: SceneNode, animations: Animations, label: string, scan: Scan): Channels | null {
  const channels: Channels = { fills: [], strokes: [], effects: [], componentProperties: [] }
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
        channels.translationX = placed(node, binding, field)
        supported = true
        break
      case 'TRANSLATION_Y':
        assertTracks(binding, where)
        channels.translationY = placed(node, binding, field)
        supported = true
        break
      case 'TRANSLATION_XY':
        assertTracks(binding, where)
        channels.translationXY = placed(node, binding, field)
        supported = true
        break
      case 'ROTATION':
        assertTracks(binding, where)
        channels.rotation = placed(node, binding, field)
        supported = true
        break
      case 'WIDTH':
        assertTracks(binding, where)
        channels.width = placed(node, binding, field)
        supported = true
        break
      case 'HEIGHT':
        assertTracks(binding, where)
        channels.height = placed(node, binding, field)
        supported = true
        break
      case 'SCALE_X':
        assertTracks(binding, where)
        channels.scaleX = placed(node, binding, field)
        supported = true
        break
      case 'SCALE_Y':
        assertTracks(binding, where)
        channels.scaleY = placed(node, binding, field)
        supported = true
        break
      case 'SCALE_XY':
        assertTracks(binding, where)
        channels.scaleXY = placed(node, binding, field)
        supported = true
        break
      case 'OPACITY':
        assertTracks(binding, where)
        channels.opacity = placed(node, binding, field)
        supported = true
        break
      case 'PATH_TRIM_START':
        assertTracks(binding, where)
        channels.pathTrimStart = placed(node, binding, field)
        supported = true
        break
      case 'PATH_TRIM_END':
        assertTracks(binding, where)
        channels.pathTrimEnd = placed(node, binding, field)
        supported = true
        break
      case 'TRANSFORM_3D_TRANSLATION_Z':
        assertTracks(binding, where)
        channels.translateZ = placed(node, binding, field)
        supported = true
        break
      case 'TRANSFORM_3D_ROTATION_X':
        assertTracks(binding, where)
        channels.rotateX = placed(node, binding, field)
        supported = true
        break
      case 'TRANSFORM_3D_ROTATION_Y':
        assertTracks(binding, where)
        channels.rotateY = placed(node, binding, field)
        supported = true
        break
      case 'TRANSFORM_3D_ROTATION_Z':
        assertTracks(binding, where)
        channels.rotateZ = placed(node, binding, field)
        supported = true
        break
      case 'SCENE_3D_PERSPECTIVE':
        assertTracks(binding, where)
        channels.perspective = placed(node, binding, field)
        supported = true
        break
      default: {
        const floatKey = FLOAT_FIELDS[field]
        if (floatKey) {
          assertTracks(binding, where)
          channels[floatKey] = placed(node, binding, field)
          supported = true
          break
        }
        scan.notes.push(`Skipped ${field} on ${label}.`)
      }
    }
  }
  supported =
    collectPaints(node, animations.fills, 'fills', channels.fills, channels.componentProperties, label, scan) ||
    supported
  supported =
    collectPaints(node, animations.strokes, 'strokes', channels.strokes, channels.componentProperties, label, scan) ||
    supported
  supported =
    collectEffects(node, animations.effects, channels.effects, channels.componentProperties, label, scan) || supported
  const scaleIssue = scaleIssueFor(node, channels, label)
  if (scaleIssue) {
    if (!scan.issue) scan.issue = scaleIssue
    return null
  }
  const trimIssue = trimIssueFor(node, channels, label)
  if (trimIssue) {
    if (!scan.issue) scan.issue = trimIssue
    return null
  }
  const transformIssue = transformIssueFor(node, channels, label)
  if (transformIssue) {
    if (!scan.issue) scan.issue = transformIssue
    return null
  }
  return supported ? channels : null
}

function sampleScale(channels: Channels, label: string, time: number): { x: number; y: number } | null {
  if (!channels.scaleX && !channels.scaleY && !channels.scaleXY) return null
  let x = 1
  let y = 1
  if (channels.scaleXY) {
    const vector = expectVector(sampleBinding(channels.scaleXY, time, `${label} SCALE_XY`), `${label} SCALE_XY`)
    x = vector.x
    y = vector.y
  }
  if (channels.scaleX) {
    x = expectFloat(sampleBinding(channels.scaleX, time, `${label} SCALE_X`), `${label} SCALE_X`)
  }
  if (channels.scaleY) {
    y = expectFloat(sampleBinding(channels.scaleY, time, `${label} SCALE_Y`), `${label} SCALE_Y`)
  }
  return { x, y }
}

function trimIssueFor(node: SceneNode, channels: Channels, label: string): string | null {
  if (!channels.pathTrimStart && !channels.pathTrimEnd) return null
  return pathTrimBlock(node, label)
}

function transformIssueFor(node: SceneNode, channels: Channels, label: string): string | null {
  if (channels.translateZ || channels.rotateX || channels.rotateY || channels.rotateZ) {
    const blocked = transform3dBlock(node, label)
    if (blocked) return blocked
  }
  if (channels.perspective) return perspectiveBlock(node, label)
  return null
}

function scaleIssueFor(node: SceneNode, channels: Channels, label: string): string | null {
  if (!channels.scaleX && !channels.scaleY && !channels.scaleXY) return null
  if (channels.scaleXY && channels.scaleX && channels.scaleY) {
    return `${label} has both SCALE_X and SCALE_XY, and both SCALE_Y and SCALE_XY. They are not combined.`
  }
  if (channels.scaleXY && channels.scaleX) {
    return `${label} has both SCALE_X and SCALE_XY. They are not combined.`
  }
  if (channels.scaleXY && channels.scaleY) {
    return `${label} has both SCALE_Y and SCALE_XY. They are not combined.`
  }
  return scaleBlock(node, label)
}

function collectPaints(
  node: SceneNode,
  paints: Animations['fills'],
  collection: 'fills' | 'strokes',
  into: PaintChannel[],
  propertiesInto: ComponentPropChannel[],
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
        if (takeComponentProperty(node, properties[propertyId], propertyId, propertiesInto, label, scan)) {
          supported = true
        }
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
    into.push({ index: Number(index), binding: placed(node, paint, `${collection}[${index}]`) })
    supported = true
  }
  return supported
}

const SHADOW_FIELDS = new Set<EffectKeyframeFieldName>(['OFFSET_X', 'OFFSET_Y', 'RADIUS', 'SPREAD', 'COLOR'])

function takeComponentProperty(
  node: SceneNode,
  binding: KeyframeBinding | undefined,
  propertyId: string,
  into: ComponentPropChannel[],
  label: string,
  scan: Scan,
): boolean {
  if (!binding || binding.tracks.length === 0) return false
  scan.sawManual = true
  const where = `${label} component property ${propertyId}`
  const issue = componentPropertyBlock(node, propertyId, binding, where)
  if (issue) {
    if (!scan.issue) scan.issue = issue
    return false
  }
  assertTracks(binding, where)
  into.push({ propertyId, binding: placed(node, binding, `properties.${propertyId}`) })
  return true
}

function collectEffects(
  node: SceneNode,
  effects: Animations['effects'],
  into: EffectChannel[],
  propertiesInto: ComponentPropChannel[],
  label: string,
  scan: Scan,
): boolean {
  if (!effects) return false
  const nodeEffects = 'effects' in node ? node.effects : undefined
  let supported = false
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    const channel: EffectChannel = { index: Number(index) }
    let accepted = false
    for (const field of Object.keys(effect)) {
      if (field === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const propertyId of Object.keys(properties)) {
          if (takeComponentProperty(node, properties[propertyId], propertyId, propertiesInto, label, scan)) {
            supported = true
          }
        }
        continue
      }
      const binding = effect[field as EffectKeyframeFieldName]
      if (!binding || binding.tracks.length === 0) continue
      scan.sawManual = true
      if (hasText(binding)) {
        scan.notes.push(`Skipped text track effects[${index}].${field} on ${label}.`)
        continue
      }
      const target = nodeEffects?.[Number(index)]
      if (!nodeEffects) throw new Error(`${label} has no effects.`)
      if (!target) throw new Error(`${label} has no effects[${index}].`)
      if (!effectFieldAccepted(target, field)) {
        scan.notes.push(effectSkipNote(target, field, index, label))
        continue
      }
      const where = `${label} effects[${index}].${field}`
      assertTracks(binding, where)
      assignEffectField(channel, field, placed(node, binding, `effects[${index}].${field}`))
      accepted = true
    }
    if (accepted) {
      into.push(channel)
      supported = true
    }
  }
  return supported
}

function effectFieldAccepted(
  effect: Effect,
  field: string,
): field is 'OFFSET_X' | 'OFFSET_Y' | 'RADIUS' | 'SPREAD' | 'COLOR' | 'START_RADIUS' {
  if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') return SHADOW_FIELDS.has(field as EffectKeyframeFieldName)
  if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
    if (effect.blurType === 'PROGRESSIVE') return field === 'RADIUS' || field === 'START_RADIUS'
    return field === 'RADIUS'
  }
  return false
}

function effectSkipNote(effect: Effect, field: string, index: string, label: string): string {
  if (
    (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') &&
    effect.blurType !== 'PROGRESSIVE' &&
    field === 'START_RADIUS'
  ) {
    return `Skipped normal blur effects[${index}].START_RADIUS on ${label}.`
  }
  return `Skipped effects[${index}].${field} on ${label}.`
}

function assignEffectField(
  channel: EffectChannel,
  field: 'OFFSET_X' | 'OFFSET_Y' | 'RADIUS' | 'SPREAD' | 'COLOR' | 'START_RADIUS',
  binding: KeyframeBinding,
): void {
  if (field === 'OFFSET_X') channel.offsetX = binding
  else if (field === 'OFFSET_Y') channel.offsetY = binding
  else if (field === 'RADIUS') channel.radius = binding
  else if (field === 'START_RADIUS') channel.startRadius = binding
  else if (field === 'SPREAD') channel.spread = binding
  else channel.color = binding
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

function boardProblem(inspection: Inspection, job: ExportRequest): string | null {
  return skipReason(inspection.report, job.itemsLocked ? job.items : null)
}

function collectTargets(): { notice: string | null; targets: Target[] } {
  const selection = figma.currentPage.selection
  if (selection.length === 0) {
    return {
      notice: 'Nothing is selected. Select a frame with a Motion timeline, or a layer inside it.',
      targets: [],
    }
  }
  const targets: Target[] = []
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
    targets.push({ frame, source: node })
  }
  if (targets.length === 0) {
    return {
      notice: problems[0] ?? 'No top-level frame found. The source must be a frame on the page or in a section.',
      targets: [],
    }
  }
  const unique = [...new Set(problems)]
  return { notice: unique.length > 0 ? unique.join('\n') : null, targets }
}

function inspect(target: Target): Inspection {
  const name = layerName(target.frame)
  const scales = readScales(target.source, target.frame)
  const empty: Inspection = {
    report: { name, duration: null, scales: scales.rows, scaleError: scales.error, issue: null, notes: [] },
    plans: [],
  }
  if (target.frame.timelines.length === 0) {
    empty.report.issue = `Frame "${name}" has no Motion timeline.`
    return empty
  }
  if (target.frame.timelines.length > 1) {
    empty.report.issue = `Frame "${name}" has ${target.frame.timelines.length} timelines. Export one timeline at a time.`
    return empty
  }
  const duration = target.frame.timelines[0].duration
  if (!Number.isFinite(duration) || duration <= 0) {
    empty.report.issue = `Frame "${name}" has a timeline duration of ${duration}s. Nothing to export.`
    return empty
  }
  const scan: Scan = { plans: [], notes: [], sawManual: false, issue: null }
  walk(target.frame, (node, indexPath, label) => {
    const animations = motionMap<Animations>(node.animations)
    if (!animations) return
    const channels = readChannels(node, animations, label, scan)
    if (channels) scan.plans.push({ indexPath, label, channels })
  })
  empty.report.duration = duration
  empty.report.notes = scan.notes
  if (scan.issue) {
    empty.report.issue = scan.issue
    return empty
  }
  empty.plans = scan.plans
  if (!scan.sawManual) {
    empty.report.issue = `Frame "${name}" has a Motion timeline but no manual tracks.`
    return empty
  }
  if (scan.plans.length === 0) {
    empty.report.issue = `Frame "${name}" has no position, rotation, size, scale, opacity, color, corner, stroke, spacing, shadow, blur, path trim, 3D, or component property tracks.`
  }
  return empty
}

function readScales(node: SceneNode, frame: FrameNode): { rows: ScaleRow[]; error: string | null } {
  const own = imageRows(node, frame)
  if (own.error) return { rows: [], error: own.error }
  if (own.rows.length > 0) return { rows: own.rows, error: null }
  if (node.id !== frame.id) {
    const parent = imageRows(frame, frame)
    if (parent.error) return { rows: [], error: parent.error }
    if (parent.rows.length > 0) return { rows: parent.rows, error: null }
  }
  return { rows: [{ ...DEFAULT_ROW }], error: null }
}

function imageRows(node: SceneNode, frame: FrameNode): { rows: ScaleRow[]; error: string | null } {
  if (!('exportSettings' in node)) return { rows: [], error: null }
  const rows: ScaleRow[] = []
  for (const setting of node.exportSettings) {
    if (setting.format !== 'PNG' && setting.format !== 'JPG') continue
    const scale = scaleOf(setting.constraint, frame, layerName(frame))
    if (typeof scale !== 'number') return { rows: [], error: scale }
    rows.push({ format: setting.format, scale, suffix: setting.suffix ?? '' })
  }
  return { rows, error: null }
}

function scaleOf(
  constraint: ExportSettingsConstraints | undefined,
  frame: FrameNode,
  name: string,
): number | string {
  if (!constraint || constraint.type === 'SCALE') {
    const value = constraint?.value ?? 1
    if (!Number.isFinite(value) || value <= 0) return `Frame "${name}" has a scale of ${value}. Scale must be greater than 0.`
    return value
  }
  const edge = constraint.type === 'WIDTH' ? frame.width : frame.height
  const side = constraint.type === 'WIDTH' ? 'width' : 'height'
  if (!Number.isFinite(edge) || edge <= 0) {
    return `Frame "${name}" cannot convert a ${side} of ${constraint.value}px because its ${side} is ${edge}.`
  }
  const value = constraint.value / edge
  if (!Number.isFinite(value) || value <= 0) {
    return `Frame "${name}" has a ${side} export of ${constraint.value}px that is not a positive scale.`
  }
  return value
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

function layerName(node: { name: string }): string {
  return node.name.replace(/\s+/g, ' ')
}

function seconds(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  return String(Math.round(value * 1e4) / 1e4)
}

interface DebugFrame {
  board: string
  index: number
  time: number
  fps: number
  scale: number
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
    origin: {
      x: { unit: 'PERCENT' | 'PIXELS'; value: number }
      y: { unit: 'PERCENT' | 'PIXELS'; value: number }
    }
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
  cornerRadius?: number | 'mixed'
  topLeftRadius?: number
  topRightRadius?: number
  bottomLeftRadius?: number
  bottomRightRadius?: number
  strokeWeight?: number | 'mixed'
  strokeTopWeight?: number
  strokeBottomWeight?: number
  strokeLeftWeight?: number
  strokeRightWeight?: number
  layoutMode?: 'HORIZONTAL' | 'VERTICAL' | 'GRID'
  layoutWrap?: 'NO_WRAP' | 'WRAP'
  itemSpacing?: number
  counterAxisSpacing?: number | null
  paddingLeft?: number
  paddingRight?: number
  paddingTop?: number
  paddingBottom?: number
  gridRowGap?: number
  gridColumnGap?: number
  effects?: DebugEffect[]
  dashPattern?: number[]
  transform3d?: DebugTransform3d
  scene3d?: DebugScene3d | null
  componentProperties?: DebugComponentProperty[]
}

interface DebugComponentProperty {
  id: string
  value: string | boolean
  type?: ComponentPropertyType
  instance: boolean
}

interface DebugTransform3d {
  type: 'NONE' | 'FIXED_ORDER' | 'FREEFORM'
  translateZ?: number
  rotateX?: number
  rotateY?: number
  rotateZ?: number
  backfaceVisible?: boolean
  visible?: boolean
}

interface DebugScene3d {
  perspective: number
  preserve3d: boolean
  visible?: boolean
}

interface DebugEffect {
  type: string
  visible?: boolean
  blurType?: string
  offset?: { x: number; y: number }
  radius?: number
  startRadius?: number
  startOffset?: { x: number; y: number }
  endOffset?: { x: number; y: number }
  spread?: number
  color?: RGBA
}

interface DebugPaint {
  type: string
  visible?: boolean
  color?: RGBA
}

interface DebugLog {
  boards: DebugBoard[]
  frames: DebugFrame[]
}

interface DebugBoard {
  board: string
  timelineId: string
  duration: number
  nodes: DebugMotionNode[]
}

interface DebugMotionNode {
  label: string
  id: string
  origin: {
    x: { unit: 'PERCENT' | 'PIXELS'; value: number }
    y: { unit: 'PERCENT' | 'PIXELS'; value: number }
  }
  aspect?: { x: number; y: number }
  overrides?: { id: string; fields: string[] }[]
  timelineOffset?: number | null
  timelineOffsetError?: string
  timelines?: { id: string; duration: number }[]
  styles?: DebugStyle[]
  fields?: DebugMotionField[]
}

interface DebugStyle {
  type: 'FIGMA' | 'CUSTOM'
  name: string
  styleId: string
  id: string
  description?: string
  duration?: number
  timelineOffset?: number
  props?: Record<string, DebugPropValue>
}

type DebugPropValue = string | number | boolean | DebugEasing

interface DebugMotionField {
  field: string
  baseValue: DebugKeyframeValue
  manualBaseValue?: DebugKeyframeValue
  timelineDuration: number
  tracks: DebugMotionTrack[]
}

interface DebugMotionTrack {
  id: string
  keyframeOperation: 'SET' | 'OFFSET' | 'SCALE'
  keyframes: DebugMotionKeyframe[]
}

interface DebugMotionKeyframe {
  id: string
  timelinePosition: number
  value: DebugKeyframeValue
  easing: DebugEasing
}

interface DebugEasing {
  type: MotionEasing['type'] | 'VARIABLE_ALIAS'
  id?: string
  cubicBezier?: { x1: number; y1: number; x2: number; y2: number }
  bounce?: number
}

type DebugKeyframeValue = KeyframeValue

const DEBUG_HEADER = `// MotionSeq debug log.
// Produced when Debug is checked. One JSON object: { boards, frames }.
// boards holds the animation parameters of each source top-level frame, copied when that frame's export started.
//     One entry for each top-level frame that produced at least one image, in export order.
// frames holds one object per exported image, in export order. Numbers there are raw samples and read-backs, not rounded.
// Join frames[].board with boards[].board, and frames[].nodes[].label with boards[].nodes[].label.
// The fields from "board" down are on each frames[] object.
// Only layers written on that image are listed there. A boards node also lists tracks that were not written,
// and applied animation styles. The plugin status text still says why a track was skipped.
// JPG bytes in the zip are encoded in the UI from this PNG. Transparent pixels are composited over
// pure black (0, 0, 0) at JPEG quality 0.92. This log does not include pixels.
//
// boards[].board
//     Top-level frame name. The same string as frames[].board.
// boards[].timelineId
//     Id of the timeline that was exported.
// boards[].duration
//     Timeline duration in seconds.
// boards[].nodes
//     Layers with a node.animations binding that has at least one track, or an applied animation style.
//     Also every instance, component, and component set in the frame, and the frame itself, even with no tracks.
//     The layer path matches frames[].nodes[].label.
// boards[].nodes[].id
//     Figma node id. An instance's overrides[].id uses these ids.
// boards[].nodes[].origin
//     The layer's transformOrigin. Rotation, scale, and size all pivot on it.
//     unit PERCENT is of the box before that frame's scale (50 is the center). PIXELS is from the top-left.
//     When the layer has no origin field, this is the default: 50 percent on both axes.
// boards[].nodes[].aspect
//     Locked targetAspectRatio as {x, y}. Omitted when proportions are not locked.
// boards[].nodes[].overrides
//     Direct overrides on an instance. id is the overridden node. fields are the overridden property names.
//     Present on every instance. An empty array means the instance has no direct overrides.
// boards[].nodes[].timelineOffset
//     That node's own timelineOffset when the property can be read, otherwise null.
//     Present on instances, components, component sets, and the top-level frame.
// boards[].nodes[].timelineOffsetError
//     The error text when reading timelineOffset throws. Omitted when the read returns a number or nothing.
// boards[].nodes[].timelines
//     Timelines reported by that node. Present on the same hosts as timelineOffset.
// boards[].nodes[].styles
//     Animation styles applied to the layer. Style-generated tracks, when present, are also under fields.
//     They are not written into frames as styles.
//     type, name, styleId, and id. duration, timelineOffset, description, and props are included when the style has them.
//     A prop easing records its type, and cubicBezier or bounce only when that value is stored on the prop.
//     A variable alias records type VARIABLE_ALIAS and id.
// boards[].nodes[].fields
//     Bindings from node.animations, in the order the keys were returned. Sampling reads these bindings.
//     field is the API name: TRANSLATION_X, fills[0], effects[0].RADIUS, effects[0].properties.<id>, and the same for strokes.
//     The id is the rest of the field string after ".properties.".
//     baseValue is the binding base. Sampling combines it with the keyframe value using the track's keyframeOperation.
//     manualBaseValue is the baseValue on manualKeyframeTracks, and only when the two bases differ.
//         Manual tracks have no operation. Sampling does not add this base again. Their keyframes are not copied here.
//     timelineDuration is the duration stored on the binding, in seconds.
//     tracks keep API order. Each has id, keyframeOperation (SET, OFFSET, or SCALE), and keyframes in API order.
//         Sampling sorts keyframes by timelinePosition.
//         Style-generated tracks are timed from 0 inside the style. Sampling adds that style's timelineOffset.
//         Manual keyframes already use timeline time and are not shifted. The times below stay the raw API values.
//     keyframes[].timelinePosition is seconds. keyframes[].value is the stored value, including its type.
//     keyframes[].easing is the easing stored on that keyframe: type, plus cubicBezier {x1, y1, x2, y2} or bounce
//         when that object is on the keyframe. Preset control points and preset spring bounce are not filled in.
//         The easing on the first keyframe is stored here and is not used for sampling.
//         A variable alias is type VARIABLE_ALIAS with id.
//
// board
//     Top-level frame name.
// index
//     Frame index on that timeline, from 0.
// time
//     Sample time in seconds. Equal to index / fps, and less than the timeline duration.
// fps
//     Frame rate of this export row.
// scale
//     SCALE constraint of this export row.
// name
//     Path of this image inside the zip. The extension is .png or .jpg.
// nodes[].label
//     Layer path. A same-named sibling is marked with #index.
// nodes[].rest
//     Layout pose after motion was removed. Every frame is recomputed from this pose.
//     Present only when the layer takes position, rotation, or size.
//     x, y: top-left in the parent. rotation: rest angle in degrees, positive counterclockwise, same sign as node.rotation.
//     width, height: rest size. aspect: locked ratio {x, y}, or null when proportions are not locked.
//     origin: the motion anchor. Rotation, scale, and size all pivot on it.
//         unit PERCENT is of the box before that frame's scale (50 is the center). PIXELS is from the top-left.
//         The default, when the layer has no origin, is 50 percent on both axes.
// nodes[].write
//     Sampled values for this frame, before they are clamped or wrapped. Missing fields were not animated.
//     translation: offset in the layer's own axes, x right, y down. It is not an absolute position.
//         The write rotates that offset by the rest angle, then solves the top-left so rest.origin stays the pivot.
//         pose.x/y is therefore not rest.x/y + translation.
//     rotation: degrees added to the rest angle, not wrapped. node.rotation is wrapped to -180..180.
//     scaleX, scaleY: sampled 2D scale. 1 is neutral. An axis with no track stays 1. These are not pixel sizes.
//         Width and height are resolved first, including a locked aspect ratio, then each side is multiplied.
//         The product is what resize receives. The anchor stays on rest.origin; it is not hardcoded to the center.
//         Stroke weight is not multiplied. A FILL or FIT image is frozen to its rest crop, then stretched.
//         A negative value stops the frame. A product below 0.01 hides the layer for that frame.
//     width, height: sampled size, unless scaleX or scaleY is present. Then both are the sizes passed to resize.
//         If only one side is sampled and aspect is set, the other side follows the ratio before that multiply.
//     opacity: 0-1.
//     fills, strokes: solid paints. index is the paints array index. color r/g/b/a are 0-1.
//         RGB is written to paint.color. A is written to paint.opacity.
//     cornerRadius and the four corner radii: sampled radii. cornerRadius is written first and sets every corner.
//         A per-corner value then overrides that corner. Values below 0 are clamped to 0 on write.
//     strokeWeight and the four side weights: same order as radii. Values below 0 are clamped to 0.
//     itemSpacing: auto-layout gap on a horizontal or vertical frame. Negative values are kept.
//     counterAxisSpacing: gap between wrapped tracks. Only written on a wrapping horizontal or vertical frame.
//         Values below 0 are clamped to 0.
//     paddingLeft, paddingRight, paddingTop, paddingBottom: auto-layout padding, including grids.
//         Values below 0 are clamped to 0.
//     gridRowGap, gridColumnGap: only written when layoutMode is GRID. Values below 0 are clamped to 0.
//     effects: one entry per animated effect index.
//         offsetX, offsetY: shadow offset in pixels. radius: shadow or blur radius, clamped to 0.
//         startRadius: progressive blur start radius, clamped to 0. Omitted when that radius was not sampled.
//         spread: shadow spread, negative allowed. color r/g/b/a are written to effect.color and clamped to 0-1.
//     pathTrimStart, pathTrimEnd: sampled trim along the path, before clamping to 0-1.
//         A missing start is written as 0 and a missing end as 1. The end must not be less than the start.
//         The window is cut from the rest network, then scaled with this frame's width and height.
//     dashPattern: dash lengths written this frame, in pixels. A full window (0 and 1) writes the original
//         pattern and restores the rest path. A partial window writes []: the visible dashes are already
//         separate pieces of the path, and dashing them again would double the pattern.
//         Omitted when the window shows no ink. strokesHidden is then true: stroke paints are hidden, and
//         the path and dash already on the node are left in place. The next frame restores stroke visibility
//         from after motion was removed.
//     strokesHidden: true when this frame hides the stroke because the trim window shows no ink.
//     translateZ: sampled Z translation in pixels. rotateX, rotateY, rotateZ: sampled degrees, not wrapped.
//         Written to transform3d in the order translateZ, rotateX, rotateY, rotateZ. No matrix is built.
//         NONE becomes FIXED_ORDER. A channel with no track is 0, and backfaceVisible and visible stay at their defaults.
//         An existing FIXED_ORDER replaces only the sampled fields and keeps backfaceVisible and visible.
//         FREEFORM stops the frame.
//     perspective: sampled scene perspective in pixels, before the nonnegative check.
//         Written to scene3d.perspective on a frame, component, or instance. preserve3d and visible stay as they were.
//         A value below 0 stops the frame. 0 is written as 0. A node with no scene3d stops the frame.
//     componentProperties: sampled component properties. id is the property id, including its # suffix, used as-is.
//         value is the string or boolean passed to setProperties. TEXT, BOOLEAN, and VARIANT are written when the
//         sample matches that type. INSTANCE_SWAP is written when the sample is a string. A color, a vector, SLOT,
//         or any other value stops the board. The id is not a paint or effect index.
// nodes[].pose
//     Properties read back from the temporary copy after the write and after exportAsync.
//     These are the static values the PNG used, before the UI encodes a JPG.
//     Opacity and color channels are clamped to 0-1.
//     x, y, rotation, width, height, opacity: the node fields of those names.
//     relativeTransform: Figma's 2x3 matrix relative to the parent, [[a, b, tx], [c, d, ty]].
//     layoutPositioning: AUTO or ABSOLUTE. Omitted when the node has no such field.
//     parentLayout: the parent's layoutMode, or null when the parent is not an auto-layout frame.
//     renderBounds: absoluteRenderBounds, or null when the node has no pixels. Omitted when the node has no such field.
//     fills, strokes: paints read back. color.a is paint.opacity. A non-solid paint records type and visible only.
//         fills is "mixed" when the node reported mixed fills. Omitted when the node has no such field.
//     cornerRadius: number, or "mixed" when the corners differ. The four corner radii follow when the node has them.
//     strokeWeight: number, or "mixed" when the sides differ. The four side weights follow when the node has them.
//     layoutMode, layoutWrap, itemSpacing, counterAxisSpacing, padding, grid gaps:
//         Read back only when that auto-layout field applies. Omitted otherwise.
//     effects: type and visible. Shadows include offset, radius, spread, and color. Blurs include blurType and radius.
//         A progressive blur also includes startRadius, startOffset, and endOffset. The offsets are the rest
//         direction and are not sampled. Other effect types include radius when they have one.
//     dashPattern: read back when this frame had path trim. A partial window reads back []. When strokesHidden
//         is true, this is the dash left in place. Omitted when the frame did not write path trim.
//     transform3d: read back when this frame wrote a 3D transform. type is NONE, FIXED_ORDER, or FREEFORM.
//         FIXED_ORDER includes translateZ, rotateX, rotateY, and rotateZ, plus backfaceVisible and visible when set.
//     scene3d: read back when this frame wrote perspective. perspective, preserve3d, and visible when set.
//         null when the node has no scene after the write.
//     componentProperties: read back from the instance that received setProperties, after exportAsync.
//         id, type, and value are that instance's componentProperties entry. instance is true when the node
//         is still an instance. Omitted when this frame did not write a component property.`

function debugText(log: DebugLog): string {
  return `${DEBUG_HEADER}\n${JSON.stringify({ boards: log.boards, frames: log.frames }, null, 2)}\n`
}

function readBoardMotion(frame: FrameNode, name: string): DebugBoard {
  const timeline = frame.timelines[0]
  if (!timeline) throw new Error(`Frame "${name}" has no Motion timeline.`)
  const nodes: DebugMotionNode[] = []
  walk(frame, (node, _indexPath, label) => {
    const entry = readMotionNode(node, label)
    if (entry) {
      if (node === frame || isMotionHost(node)) attachHost(entry, node)
      nodes.push(entry)
      return
    }
    if (node !== frame && !isMotionHost(node)) return
    const host: DebugMotionNode = { label, id: node.id, origin: readDebugOrigin(node) }
    attachHost(host, node)
    nodes.push(host)
  })
  return { board: name, timelineId: timeline.id, duration: timeline.duration, nodes }
}

function readMotionNode(node: SceneNode, label: string): DebugMotionNode | null {
  const styles = motionList<AppliedAnimationStyle>(node.animationStyles).map(copyStyle)
  const fields = readMotionFields(node)
  if (styles.length === 0 && fields.length === 0) return null
  const aspect = readDebugAspect(node)
  return {
    label,
    id: node.id,
    origin: readDebugOrigin(node),
    ...(aspect ? { aspect } : {}),
    ...(styles.length > 0 ? { styles } : {}),
    ...(fields.length > 0 ? { fields } : {}),
  }
}

function isMotionHost(node: SceneNode): node is InstanceNode | ComponentNode | ComponentSetNode {
  return node.type === 'INSTANCE' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET'
}

function attachHost(entry: DebugMotionNode, node: SceneNode): void {
  const clock = readTimelineOffset(node)
  entry.timelineOffset = clock.value
  if (clock.error) entry.timelineOffsetError = clock.error
  entry.timelines = node.timelines.map((timeline) => ({ id: timeline.id, duration: timeline.duration }))
  if (node.type === 'INSTANCE') {
    entry.overrides = node.overrides.map((item) => ({ id: item.id, fields: [...item.overriddenFields] }))
  }
}

function readTimelineOffset(node: SceneNode): { value: number | null; error?: string } {
  try {
    const value = (node as SceneNode & { timelineOffset?: unknown }).timelineOffset
    if (typeof value === 'number' && Number.isFinite(value)) return { value }
    return { value: null }
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : String(error) }
  }
}

function readDebugOrigin(node: SceneNode): DebugMotionNode['origin'] {
  if (!('transformOrigin' in node)) {
    return { x: { unit: 'PERCENT', value: 50 }, y: { unit: 'PERCENT', value: 50 } }
  }
  const origin = node.transformOrigin
  return {
    x: { unit: origin.x.unit, value: origin.x.value },
    y: { unit: origin.y.unit, value: origin.y.value },
  }
}

function readDebugAspect(node: SceneNode): { x: number; y: number } | undefined {
  if (!('targetAspectRatio' in node) || !node.targetAspectRatio) return undefined
  return { x: node.targetAspectRatio.x, y: node.targetAspectRatio.y }
}

function readMotionFields(node: SceneNode): DebugMotionField[] {
  const animations = motionMap<Animations>(node.animations)
  const fields: DebugMotionField[] = []
  if (!animations) return fields
  const manual = motionMap<ManualKeyframeTracks>(node.manualKeyframeTracks)
  for (const key of Object.keys(animations)) {
    if (key === 'fills') {
      pushPaintFields(fields, 'fills', animations.fills, manual?.fills)
      continue
    }
    if (key === 'strokes') {
      pushPaintFields(fields, 'strokes', animations.strokes, manual?.strokes)
      continue
    }
    if (key === 'effects') {
      pushEffectFields(fields, animations.effects, manual?.effects)
      continue
    }
    const name = key as KeyframePropertyFieldName
    pushBinding(fields, key, animations[name], manual?.[name])
  }
  return fields
}

function pushPaintFields(
  fields: DebugMotionField[],
  collection: 'fills' | 'strokes',
  paints: Animations['fills'],
  manual: ManualKeyframeTracks['fills'],
): void {
  if (!paints) return
  for (const [index, paint] of Object.entries(paints)) {
    if (!paint) continue
    const manualPaint = manual?.[Number(index)]
    if (isBinding(paint)) {
      pushBinding(fields, `${collection}[${index}]`, paint, isManualBinding(manualPaint) ? manualPaint : undefined)
      continue
    }
    const manualProps = manualPaint && 'properties' in manualPaint ? manualPaint.properties : undefined
    for (const propertyId of Object.keys(paint.properties)) {
      pushBinding(
        fields,
        `${collection}[${index}].properties.${propertyId}`,
        paint.properties[propertyId],
        manualProps?.[propertyId],
      )
    }
  }
}

function pushEffectFields(
  fields: DebugMotionField[],
  effects: Animations['effects'],
  manual: ManualKeyframeTracks['effects'],
): void {
  if (!effects) return
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    const manualEffect = manual?.[Number(index)]
    for (const key of Object.keys(effect)) {
      if (key === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const propertyId of Object.keys(properties)) {
          pushBinding(
            fields,
            `effects[${index}].properties.${propertyId}`,
            properties[propertyId],
            manualEffect?.properties?.[propertyId],
          )
        }
        continue
      }
      const fieldName = key as EffectKeyframeFieldName
      const binding = effect[fieldName]
      if (!binding || !isBinding(binding)) continue
      pushBinding(fields, `effects[${index}].${key}`, binding, manualEffect?.[fieldName])
    }
  }
}

function pushBinding(
  fields: DebugMotionField[],
  field: string,
  binding: KeyframeBinding | undefined,
  manual: ManualKeyframeBinding | undefined,
): void {
  if (!binding || binding.tracks.length === 0) return
  const baseValue = copyKeyframeValue(binding.baseValue)
  const entry: DebugMotionField = {
    field,
    baseValue,
    timelineDuration: binding.timelineDuration,
    tracks: binding.tracks.map(copyTrack),
  }
  if (manual) {
    const manualBaseValue = copyKeyframeValue(manual.baseValue)
    if (JSON.stringify(manualBaseValue) !== JSON.stringify(baseValue)) entry.manualBaseValue = manualBaseValue
  }
  fields.push(entry)
}

function isManualBinding(value: object | undefined): value is ManualKeyframeBinding {
  return !!value && 'keyframes' in value && 'baseValue' in value && !('tracks' in value)
}

function copyTrack(track: ManualKeyframeTrack): DebugMotionTrack {
  return {
    id: track.id,
    keyframeOperation: track.keyframeOperation,
    keyframes: track.keyframes.map((keyframe) => ({
      id: keyframe.id,
      timelinePosition: keyframe.timelinePosition,
      value: copyKeyframeValue(keyframe.value),
      easing: copyEasing(keyframe.easing),
    })),
  }
}

function copyStyle(style: AppliedAnimationStyle): DebugStyle {
  const copy: DebugStyle = {
    type: style.type,
    name: style.name,
    styleId: style.styleId,
    id: style.id,
  }
  if (style.timelineOffset !== undefined) copy.timelineOffset = style.timelineOffset
  if (style.type === 'FIGMA') {
    if (style.description !== undefined) copy.description = style.description
    if (style.duration !== undefined) copy.duration = style.duration
    if (style.props) {
      const props = copyProps(style.props)
      if (props) copy.props = props
    }
  }
  return copy
}

function copyProps(props: { [key: string]: AnimationStylePropValue }): Record<string, DebugPropValue> | undefined {
  const copy: Record<string, DebugPropValue> = {}
  for (const key of Object.keys(props)) {
    const value = props[key]
    if (value === undefined) continue
    copy[key] = copyPropValue(value)
  }
  return Object.keys(copy).length > 0 ? copy : undefined
}

function copyPropValue(value: AnimationStylePropValue): DebugPropValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return copyEasing(value)
}

function copyEasing(easing: MotionEasing | VariableAlias): DebugEasing {
  if (easing.type === 'VARIABLE_ALIAS') return { type: 'VARIABLE_ALIAS', id: easing.id }
  const copy: DebugEasing = { type: easing.type }
  const bezier = easing.easingFunctionCubicBezier
  if (bezier) copy.cubicBezier = { x1: bezier.x1, y1: bezier.y1, x2: bezier.x2, y2: bezier.y2 }
  const bounce = easing.easingFunctionSpring?.bounce
  if (bounce !== undefined) copy.bounce = bounce
  return copy
}

function copyKeyframeValue(value: KeyframeValue): DebugKeyframeValue {
  switch (value.type) {
    case 'FLOAT':
      return { type: 'FLOAT', value: value.value }
    case 'BOOL':
      return { type: 'BOOL', value: value.value }
    case 'TEXT_DATA':
      return { type: 'TEXT_DATA', value: value.value }
    case 'VECTOR':
      return { type: 'VECTOR', value: { x: value.value.x, y: value.value.y } }
    case 'COLOR':
      return { type: 'COLOR', value: { r: value.value.r, g: value.value.g, b: value.value.b, a: value.value.a } }
    case 'CIRCLE':
      return { type: 'CIRCLE', value: { x: value.value.x, y: value.value.y, radius: value.value.radius } }
    case 'LINE':
      return {
        type: 'LINE',
        value: { x: value.value.x, y: value.value.y, x2: value.value.x2, y2: value.value.y2 },
      }
    case 'CIRCLE_POINT':
      return {
        type: 'CIRCLE_POINT',
        value: { x: value.value.x, y: value.value.y, radius: value.value.radius, angle: value.value.angle },
      }
    case 'COLOR_POINT':
      return {
        type: 'COLOR_POINT',
        value: {
          x: value.value.x,
          y: value.value.y,
          color: { r: value.value.color.r, g: value.value.color.g, b: value.value.color.b, a: value.value.color.a },
        },
      }
    default: {
      const unreachable: never = value
      throw new Error(`Unsupported keyframe value ${(unreachable as KeyframeValue).type}.`)
    }
  }
}

function debugNode(item: PreparedNode, write: FrameWrite): DebugNode {
  const pose: DebugPose = item.node.removed ? { parentLayout: null } : readPose(item.node)
  const componentProperties = readComponentPose(item.propertyTargets, write.componentProperties)
  if (componentProperties) pose.componentProperties = componentProperties
  if (!item.node.removed) {
    if (
      write.pathTrimStart !== undefined ||
      write.pathTrimEnd !== undefined ||
      write.dashPattern !== undefined ||
      write.strokesHidden
    ) {
      if ('dashPattern' in item.node) pose.dashPattern = [...item.node.dashPattern]
    }
    readWritten3d(item.node, write, pose)
  }
  const node: DebugNode = {
    label: item.label,
    write: copyWrite(write),
    pose,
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
    origin: {
      x: { unit: rest.origin.x.unit, value: rest.origin.x.value },
      y: { unit: rest.origin.y.unit, value: rest.origin.y.value },
    },
  }
}

const WRITE_NUMBERS = [
  'rotation',
  'width',
  'height',
  'scaleX',
  'scaleY',
  'opacity',
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
  'strokeWeight',
  'strokeTopWeight',
  'strokeBottomWeight',
  'strokeLeftWeight',
  'strokeRightWeight',
  'itemSpacing',
  'counterAxisSpacing',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'paddingBottom',
  'gridRowGap',
  'gridColumnGap',
  'pathTrimStart',
  'pathTrimEnd',
  'translateZ',
  'rotateX',
  'rotateY',
  'rotateZ',
  'perspective',
] as const

function copyWrite(write: FrameWrite): FrameWrite {
  const copy: FrameWrite = {
    ...(write.translation ? { translation: { x: write.translation.x, y: write.translation.y } } : {}),
    ...(write.fills
      ? { fills: write.fills.map((fill) => ({ index: fill.index, color: { ...fill.color } })) }
      : {}),
    ...(write.strokes
      ? { strokes: write.strokes.map((stroke) => ({ index: stroke.index, color: { ...stroke.color } })) }
      : {}),
    ...(write.effects ? { effects: write.effects.map(copyEffect) } : {}),
    ...(write.dashPattern !== undefined ? { dashPattern: write.dashPattern.slice() } : {}),
    ...(write.strokesHidden ? { strokesHidden: true } : {}),
    ...(write.componentProperties
      ? {
          componentProperties: write.componentProperties.map((property) => ({
            id: property.id,
            value: property.value,
          })),
        }
      : {}),
  }
  for (const key of WRITE_NUMBERS) {
    const value = write[key]
    if (value !== undefined) copy[key] = value
  }
  return copy
}

function readComponentPose(
  targets: PropertyTarget[],
  sampled: ComponentPropertyWrite[] | undefined,
): DebugComponentProperty[] | undefined {
  if (!sampled || sampled.length === 0) return undefined
  return sampled.map((property, index) => {
    const instance = targets[index]?.instance
    if (!instance || instance.removed) {
      return { id: property.id, value: property.value, instance: false }
    }
    const current = instance.componentProperties[property.id]
    if (!current) return { id: property.id, value: property.value, instance: true }
    return { id: property.id, type: current.type, value: current.value, instance: true }
  })
}

function copyEffect(effect: EffectWrite): EffectWrite {
  return {
    index: effect.index,
    ...(effect.offsetX !== undefined ? { offsetX: effect.offsetX } : {}),
    ...(effect.offsetY !== undefined ? { offsetY: effect.offsetY } : {}),
    ...(effect.radius !== undefined ? { radius: effect.radius } : {}),
    ...(effect.startRadius !== undefined ? { startRadius: effect.startRadius } : {}),
    ...(effect.spread !== undefined ? { spread: effect.spread } : {}),
    ...(effect.color ? { color: { ...effect.color } } : {}),
  }
}

function readWritten3d(node: SceneNode, write: FrameWrite, pose: DebugPose): void {
  const wroteTransform =
    write.translateZ !== undefined ||
    write.rotateX !== undefined ||
    write.rotateY !== undefined ||
    write.rotateZ !== undefined
  if (wroteTransform && 'transform3d' in node) pose.transform3d = copyTransform3d(node.transform3d)
  if (write.perspective !== undefined && 'scene3d' in node) pose.scene3d = copyScene3d(node.scene3d)
}

function copyTransform3d(value: Transform3d): DebugTransform3d {
  if (value.type === 'NONE') return { type: 'NONE' }
  if (value.type === 'FREEFORM') {
    return {
      type: 'FREEFORM',
      backfaceVisible: value.backfaceVisible,
      ...(value.visible !== undefined ? { visible: value.visible } : {}),
    }
  }
  return {
    type: 'FIXED_ORDER',
    translateZ: value.translateZ,
    rotateX: value.rotateX,
    rotateY: value.rotateY,
    rotateZ: value.rotateZ,
    ...(value.backfaceVisible !== undefined ? { backfaceVisible: value.backfaceVisible } : {}),
    ...(value.visible !== undefined ? { visible: value.visible } : {}),
  }
}

function copyScene3d(value: Scene3d | null): DebugScene3d | null {
  if (!value) return null
  return {
    perspective: value.perspective,
    preserve3d: value.preserve3d,
    ...(value.visible !== undefined ? { visible: value.visible } : {}),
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
  readCorners(node, pose)
  readStrokeWeights(node, pose)
  readLayout(node, pose)
  if ('effects' in node) pose.effects = plainEffects(node.effects)
  return pose
}

function readCorners(node: SceneNode, pose: DebugPose): void {
  if ('cornerRadius' in node) pose.cornerRadius = node.cornerRadius === figma.mixed ? 'mixed' : node.cornerRadius
  if (!('topLeftRadius' in node)) return
  pose.topLeftRadius = node.topLeftRadius
  pose.topRightRadius = node.topRightRadius
  pose.bottomLeftRadius = node.bottomLeftRadius
  pose.bottomRightRadius = node.bottomRightRadius
}

function readStrokeWeights(node: SceneNode, pose: DebugPose): void {
  if ('strokeWeight' in node) pose.strokeWeight = node.strokeWeight === figma.mixed ? 'mixed' : node.strokeWeight
  if (!('strokeTopWeight' in node)) return
  pose.strokeTopWeight = node.strokeTopWeight
  pose.strokeBottomWeight = node.strokeBottomWeight
  pose.strokeLeftWeight = node.strokeLeftWeight
  pose.strokeRightWeight = node.strokeRightWeight
}

function readLayout(node: SceneNode, pose: DebugPose): void {
  if (!('layoutMode' in node) || node.layoutMode === 'NONE') return
  pose.layoutMode = node.layoutMode
  pose.paddingLeft = node.paddingLeft
  pose.paddingRight = node.paddingRight
  pose.paddingTop = node.paddingTop
  pose.paddingBottom = node.paddingBottom
  if (node.layoutMode === 'GRID') {
    pose.gridRowGap = node.gridRowGap
    pose.gridColumnGap = node.gridColumnGap
    return
  }
  pose.layoutWrap = node.layoutWrap
  pose.itemSpacing = node.itemSpacing
  if (node.layoutWrap === 'WRAP') pose.counterAxisSpacing = node.counterAxisSpacing
}

function plainEffects(effects: readonly Effect[]): DebugEffect[] {
  return effects.map((effect) => {
    const plain: DebugEffect = { type: effect.type }
    if ('visible' in effect && typeof effect.visible === 'boolean') plain.visible = effect.visible
    if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
      plain.offset = { x: effect.offset.x, y: effect.offset.y }
      plain.radius = effect.radius
      if (effect.spread !== undefined) plain.spread = effect.spread
      plain.color = { r: effect.color.r, g: effect.color.g, b: effect.color.b, a: effect.color.a }
      return plain
    }
    if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
      plain.blurType = effect.blurType
      plain.radius = effect.radius
      if (effect.blurType === 'PROGRESSIVE') {
        plain.startRadius = effect.startRadius
        plain.startOffset = { x: effect.startOffset.x, y: effect.startOffset.y }
        plain.endOffset = { x: effect.endOffset.x, y: effect.endOffset.y }
      }
      return plain
    }
    if ('radius' in effect && typeof effect.radius === 'number') plain.radius = effect.radius
    return plain
  })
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

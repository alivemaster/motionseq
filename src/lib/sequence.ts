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
  isCancelled: () => boolean
  onBegin: (info: { count: number; zipName: string }) => void
  onFrame: (frame: { name: string; bytes: Uint8Array; index: number; count: number }) => void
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

export function removeActiveClone(): void {
  const clone = activeClone
  activeClone = null
  if (clone && !clone.removed) clone.remove()
}

export async function exportSelection(handlers: ExportHandlers): Promise<string[]> {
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
    handlers.onBegin({ count: times.length, zipName: `${stem}.zip` })

    for (let index = 0; index < times.length; index += 1) {
      if (handlers.isCancelled()) throw new ExportCancelledError()
      if (clone.removed) throw new Error('The temporary copy was removed.')
      const time = times[index]
      for (const item of prepared) applyAt(item, time)
      const bytes = await clone.exportAsync({
        format: 'PNG',
        constraint: { type: 'SCALE', value: SCALE },
        colorProfile: 'SRGB',
        contentsOnly: true,
        useAbsoluteBounds: true,
      })
      if (handlers.isCancelled()) throw new ExportCancelledError()
      handlers.onFrame({ name: names[index], bytes, index, count: times.length })
    }

    return [`${names[0]} … ${names[names.length - 1]}`, ...scan.notes]
  } finally {
    removeActiveClone()
  }
}

function applyAt(item: PreparedNode, time: number): void {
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

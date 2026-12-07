const PROBE_PREFIX = 'MotionSeq probe - '
const GAP = 80
const RESERVED = new Set(['fills', 'strokes', 'effects'])

interface PoseRow {
  path: string
  source: SceneNode
  clone: SceneNode
  withMotion: boolean
  sourcePose: string[]
  clonedPose: string[]
  stylesPose: string[]
  tracksPose: string[]
}

export function probeSelection(): string {
  const selection = figma.currentPage.selection
  const playhead = figma.motion.playheadPosition
  const lines = [
    `Playhead ${playhead === undefined ? 'not open (undefined)' : `${num(playhead)}s`}`,
    '',
  ]

  if (selection.length === 0) {
    lines.push('Nothing is selected. Select a frame with a Motion timeline, or a layer inside one.')
    return lines.join('\n')
  }

  if (selection.every((node) => isProbe(node))) {
    lines.push('The selection is a probe clone. Select the source frame, or a layer inside it.')
    return lines.join('\n')
  }

  const frames: FrameNode[] = []
  const seen = new Set<string>()
  for (const node of selection) {
    if (isProbe(node)) continue
    const frame = topLevelFrame(node)
    if (!frame) {
      lines.push(`"${layerName(node)}" is not inside a top-level frame. Skipped.`)
      continue
    }
    if (seen.has(frame.id)) continue
    seen.add(frame.id)
    frames.push(frame)
  }

  if (frames.length === 0) {
    lines.push('No top-level frame found. The source must be a frame on the page or in a section.')
    return lines.join('\n')
  }

  const timed = frames.filter((frame) => frame.timelines.length > 0)
  for (const frame of frames) {
    if (frame.timelines.length > 0) continue
    lines.push(`Frame "${layerName(frame)}" has no Motion timeline. Stopped.`)
    lines.push('')
  }
  if (timed.length === 0) return lines.join('\n').trimEnd()

  lines.push(
    'Operation type is on each animations track (SET / OFFSET / SCALE). manualKeyframeTracks has no such field.',
  )
  lines.push('')
  removeProbeClones()
  for (const frame of timed) {
    lines.push(...probeFrame(frame))
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

function probeFrame(frame: FrameNode): string[] {
  const lines = frameHeader(frame)
  let nodeCount = 0
  let motionCount = 0
  walk(frame, (node) => {
    nodeCount += 1
    if (hasMotion(node)) motionCount += 1
  })
  lines.push(`Layers ${nodeCount}, with motion ${motionCount}`)

  let clone: FrameNode
  try {
    clone = frame.clone()
  } catch (error) {
    lines.push(`clone failed: ${errorMessage(error)}`)
    return lines
  }
  clone.name = `${PROBE_PREFIX}${frame.name}`

  const notes: string[] = []
  try {
    parkClone(frame, clone)
  } catch (error) {
    notes.push(`Failed to place the clone next to the source: ${errorMessage(error)}`)
  }
  const pairs = new Map<string, SceneNode>()
  pair(frame, clone, pairs, notes, layerName(frame))

  const rows: PoseRow[] = []
  walk(frame, (node, path) => {
    const cloned = pairs.get(node.id)
    if (!cloned) return
    const withMotion = hasMotion(node)
    if (node.id !== frame.id && !withMotion) return
    rows.push({
      path,
      source: node,
      clone: cloned,
      withMotion,
      sourcePose: poseLines('Source (at the playhead)', node),
      clonedPose: poseLines('After clone', cloned),
      stylesPose: [],
      tracksPose: [],
    })
  })

  const styleErrors: string[] = []
  eachNode(clone, (node) => {
    for (const style of [...node.animationStyles]) {
      try {
        node.removeAnimationStyle(style.id)
      } catch (error) {
        styleErrors.push(`${layerName(node)} ${style.name}: ${errorMessage(error)}`)
      }
    }
  })
  for (const row of rows) row.stylesPose = poseLines('After removing animation styles', row.clone)

  const trackErrors: string[] = []
  eachNode(clone, (node) => {
    removeManual(node, trackErrors)
  })
  for (const row of rows) row.tracksPose = poseLines('After removing manual keyframes', row.clone)

  try {
    shiftClone(frame, clone)
  } catch (error) {
    notes.push(`Failed to move the clone: ${errorMessage(error)}`)
  }

  for (const row of rows) {
    lines.push('')
    lines.push(`Layer ${row.path}  ${row.source.type}  id=${row.source.id}`)
    if (row.withMotion) {
      lines.push(...styleLines(row.source.animationStyles))
      lines.push(...manualLines(row.source.manualKeyframeTracks))
      lines.push(...animationLines(row.source.animations))
    }
    lines.push('  Pose')
    lines.push(...row.sourcePose, ...row.clonedPose, ...row.stylesPose, ...row.tracksPose)
  }

  if (styleErrors.length > 0) {
    lines.push('')
    lines.push('Errors while removing animation styles')
    for (const error of styleErrors) lines.push(`  ${error}`)
  }
  if (trackErrors.length > 0) {
    lines.push('')
    lines.push('Errors while removing manual keyframes')
    for (const error of trackErrors) lines.push(`  ${error}`)
  }
  if (notes.length > 0) {
    lines.push('')
    for (const note of notes) lines.push(note)
  }
  lines.push('')
  lines.push(
    `Clone "${clone.name}" is to the right of the frame. Coordinates above were measured before that move. The four poses show where the node lands. This step does not export images.`,
  )
  return lines
}

function frameHeader(frame: FrameNode): string[] {
  const lines = [
    `Frame ${layerName(frame)}  id=${frame.id}  ${num(frame.width)}x${num(frame.height)}  parent=${frame.parent?.type ?? 'null'}`,
    'Timelines',
  ]
  for (const timeline of frame.timelines) {
    lines.push(`  id=${timeline.id}  duration ${num(timeline.duration)}s`)
  }
  return lines
}

function styleLines(styles: readonly AppliedAnimationStyle[]): string[] {
  if (styles.length === 0) return ['  Animation styles (none)']
  const lines = ['  Animation styles']
  for (const style of styles) {
    lines.push(`    ${style.type} ${style.name}  styleId=${style.styleId}  id=${style.id}`)
    if (style.type === 'FIGMA') {
      if (style.duration !== undefined) lines.push(`      duration=${num(style.duration)}s`)
      if (style.timelineOffset !== undefined) {
        lines.push(`      timelineOffset=${num(style.timelineOffset)}s`)
      }
      if (style.description) lines.push(`      description=${style.description}`)
      const props = style.props
      if (props) {
        for (const [key, value] of Object.entries(props)) {
          lines.push(`      ${key}=${formatStyleProp(value)}`)
        }
      }
      continue
    }
    if (style.timelineOffset !== undefined) {
      lines.push(`      timelineOffset=${num(style.timelineOffset)}s`)
    }
  }
  return lines
}

function manualLines(tracks: ManualKeyframeTracks): string[] {
  const body: string[] = []
  for (const key of Object.keys(tracks)) {
    if (RESERVED.has(key)) continue
    const binding = tracks[key as KeyframePropertyFieldName]
    if (!binding) continue
    body.push(...manualBindingLines(key, binding))
  }
  appendManualPaints(body, 'fills', tracks.fills)
  appendManualPaints(body, 'strokes', tracks.strokes)
  appendManualEffects(body, tracks.effects)
  if (body.length === 0) return ['  Manual keyframes (none)']
  return ['  Manual keyframes', ...body]
}

function animationLines(animations: Animations): string[] {
  const body: string[] = []
  for (const key of Object.keys(animations)) {
    if (RESERVED.has(key)) continue
    const binding = animations[key as KeyframePropertyFieldName]
    if (!binding) continue
    body.push(...bindingLines(key, binding))
  }
  appendPaintAnimations(body, 'fills', animations.fills)
  appendPaintAnimations(body, 'strokes', animations.strokes)
  appendEffectAnimations(body, animations.effects)
  if (body.length === 0) return ['  animations (empty)']
  return ['  animations', ...body]
}

function bindingLines(label: string, binding: KeyframeBinding): string[] {
  const lines = [
    `    ${label}  base ${formatValue(binding.baseValue)}  timelineDuration=${num(binding.timelineDuration)}s  tracks=${binding.tracks.length}`,
  ]
  binding.tracks.forEach((track, index) => {
    lines.push(
      `      track[${index}] ${track.keyframeOperation}  id=${track.id}  keyframes=${track.keyframes.length}`,
    )
    for (const frame of track.keyframes) lines.push(keyframeLine(frame, '        '))
  })
  return lines
}

function manualBindingLines(label: string, binding: ManualKeyframeBinding): string[] {
  const lines = [
    `    ${label}  base ${formatValue(binding.baseValue)}  id=${binding.id}  keyframes=${binding.keyframes.length}`,
  ]
  for (const frame of binding.keyframes) lines.push(keyframeLine(frame, '      '))
  return lines
}

function keyframeLine(frame: ManualKeyframe, indent: string): string {
  return `${indent}${num(frame.timelinePosition)}s  ${formatEasing(frame.easing)}  ${formatValue(frame.value)}`
}

function appendPaintAnimations(
  lines: string[],
  collection: 'fills' | 'strokes',
  paints: Animations['fills'],
): void {
  if (!paints) return
  for (const [index, paint] of Object.entries(paints)) {
    if (!paint) continue
    if (isKeyframeBinding(paint)) {
      lines.push(...bindingLines(`${collection}[${index}]`, paint))
      continue
    }
    const properties = paint.properties
    if (!properties) continue
    for (const [propertyId, binding] of Object.entries(properties)) {
      if (!binding) continue
      lines.push(...bindingLines(`${collection}[${index}].${propertyId}`, binding))
    }
  }
}

function appendEffectAnimations(lines: string[], effects: Animations['effects']): void {
  if (!effects) return
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    for (const [field, value] of Object.entries(effect)) {
      if (field === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const [propertyId, binding] of Object.entries(properties)) {
          if (!binding) continue
          lines.push(...bindingLines(`effects[${index}].${propertyId}`, binding))
        }
        continue
      }
      if (isKeyframeBinding(value)) lines.push(...bindingLines(`effects[${index}].${field}`, value))
    }
  }
}

function appendManualPaints(
  lines: string[],
  collection: 'fills' | 'strokes',
  paints: ManualKeyframeTracks['fills'],
): void {
  if (!paints) return
  for (const [index, paint] of Object.entries(paints)) {
    if (!paint) continue
    if (isManualBinding(paint)) {
      lines.push(...manualBindingLines(`${collection}[${index}]`, paint))
      continue
    }
    const properties = paint.properties
    if (!properties) continue
    for (const [propertyId, binding] of Object.entries(properties)) {
      if (!binding) continue
      lines.push(...manualBindingLines(`${collection}[${index}].${propertyId}`, binding))
    }
  }
}

function appendManualEffects(lines: string[], effects: ManualKeyframeTracks['effects']): void {
  if (!effects) return
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    for (const [field, value] of Object.entries(effect)) {
      if (field === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const [propertyId, binding] of Object.entries(properties)) {
          if (!binding) continue
          lines.push(...manualBindingLines(`effects[${index}].${propertyId}`, binding))
        }
        continue
      }
      if (isManualBinding(value)) lines.push(...manualBindingLines(`effects[${index}].${field}`, value))
    }
  }
}

export function stripMotion(root: SceneNode): string[] {
  const errors: string[] = []
  eachNode(root, (node) => {
    for (const style of [...node.animationStyles]) {
      try {
        node.removeAnimationStyle(style.id)
      } catch (error) {
        errors.push(`${layerName(node)} ${style.name}: ${errorMessage(error)}`)
      }
    }
  })
  eachNode(root, (node) => {
    removeManual(node, errors)
  })
  return errors
}

function removeManual(node: SceneNode, errors: string[]): void {
  const tracks = node.manualKeyframeTracks
  for (const key of Object.keys(tracks)) {
    if (RESERVED.has(key)) continue
    const field = key as KeyframePropertyFieldName
    if (!tracks[field]) continue
    removeField(node, { type: 'PROPERTY', name: field }, `${layerName(node)} ${field}`, errors)
  }
  removePaintTracks(node, 'fills', tracks.fills, errors)
  removePaintTracks(node, 'strokes', tracks.strokes, errors)
  removeEffectTracks(node, tracks.effects, errors)
}

function removePaintTracks(
  node: SceneNode,
  collection: 'fills' | 'strokes',
  paints: ManualKeyframeTracks['fills'],
  errors: string[],
): void {
  if (!paints) return
  for (const [index, paint] of Object.entries(paints)) {
    if (!paint) continue
    const paintIndex = Number(index)
    if (isManualBinding(paint)) {
      removeField(
        node,
        { type: 'INDEXED_ITEM', collection, index: paintIndex },
        `${layerName(node)} ${collection}[${index}]`,
        errors,
      )
      continue
    }
    const properties = paint.properties
    if (!properties) continue
    for (const propertyId of Object.keys(properties)) {
      if (!properties[propertyId]) continue
      removeField(
        node,
        { type: 'INDEXED_ITEM', collection, index: paintIndex, propertyId },
        `${layerName(node)} ${collection}[${index}].${propertyId}`,
        errors,
      )
    }
  }
}

function removeEffectTracks(
  node: SceneNode,
  effects: ManualKeyframeTracks['effects'],
  errors: string[],
): void {
  if (!effects) return
  for (const [index, effect] of Object.entries(effects)) {
    if (!effect) continue
    const effectIndex = Number(index)
    for (const field of Object.keys(effect)) {
      if (field === 'properties') {
        const properties = effect.properties
        if (!properties) continue
        for (const propertyId of Object.keys(properties)) {
          if (!properties[propertyId]) continue
          removeField(
            node,
            { type: 'INDEXED_ITEM', collection: 'effects', index: effectIndex, propertyId },
            `${layerName(node)} effects[${index}].${propertyId}`,
            errors,
          )
        }
        continue
      }
      if (!effect[field as EffectKeyframeFieldName]) continue
      removeField(
        node,
        {
          type: 'INDEXED_ITEM',
          collection: 'effects',
          index: effectIndex,
          field: field as EffectKeyframeFieldName,
        },
        `${layerName(node)} effects[${index}].${field}`,
        errors,
      )
    }
  }
}

function removeField(node: SceneNode, field: KeyframeField, label: string, errors: string[]): void {
  try {
    node.removeManualKeyframeTrack(field)
  } catch (error) {
    errors.push(`${label}: ${errorMessage(error)}`)
  }
}

function poseLines(label: string, node: SceneNode): string[] {
  if (node.removed) return [`    ${label} (node is gone)`]
  const lines = [`    ${label}`]
  if ('x' in node && 'rotation' in node && 'relativeTransform' in node) {
    lines.push(
      `      x=${num(node.x)} y=${num(node.y)} rot=${num(node.rotation)} w=${num(node.width)} h=${num(node.height)}`,
    )
    const transform = node.relativeTransform
    lines.push(`      relativeTransform=[[${nums(transform[0])}], [${nums(transform[1])}]]`)
  }
  if ('opacity' in node) lines.push(`      opacity=${num(node.opacity)}`)
  if ('layoutPositioning' in node) lines.push(`      layoutPositioning=${node.layoutPositioning}`)
  const parent = node.parent
  if (parent && 'layoutMode' in parent) lines.push(`      parentLayout=${parent.layoutMode}`)
  if ('absoluteRenderBounds' in node) {
    const bounds = node.absoluteRenderBounds
    lines.push(
      bounds
        ? `      renderBounds=${num(bounds.x)},${num(bounds.y)} ${num(bounds.width)}x${num(bounds.height)}`
        : '      renderBounds=null',
    )
  }
  return lines
}

function isKeyframeBinding(value: object): value is KeyframeBinding {
  return 'tracks' in value && 'baseValue' in value && 'timelineDuration' in value
}

function isManualBinding(value: object): value is ManualKeyframeBinding {
  return 'keyframes' in value && 'baseValue' in value
}

function hasMotion(node: SceneNode): boolean {
  return (
    node.animationStyles.length > 0 ||
    recordHasMotion(node.animations) ||
    recordHasMotion(node.manualKeyframeTracks)
  )
}

function recordHasMotion(value: object): boolean {
  for (const key of Object.keys(value)) {
    const entry = (value as Record<string, unknown>)[key]
    if (entry == null) continue
    if (!RESERVED.has(key)) return true
    if (typeof entry === 'object' && Object.keys(entry).length > 0) return true
  }
  return false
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

function isProbe(node: BaseNode): boolean {
  let current: BaseNode | null = node
  while (current) {
    if (current.name.startsWith(PROBE_PREFIX)) return true
    if (current.type === 'PAGE' || current.type === 'DOCUMENT') return false
    current = current.parent
  }
  return false
}

function removeProbeClones(): void {
  const page = figma.currentPage
  for (const child of [...page.children]) {
    if (child.name.startsWith(PROBE_PREFIX)) {
      child.remove()
      continue
    }
    if (child.type !== 'SECTION') continue
    for (const nested of [...child.children]) {
      if (nested.name.startsWith(PROBE_PREFIX)) nested.remove()
    }
  }
}

function parkClone(source: FrameNode, clone: FrameNode): void {
  const parent = source.parent
  if (parent && 'appendChild' in parent) parent.appendChild(clone)
  clone.x = source.x
  clone.y = source.y
}

function shiftClone(source: FrameNode, clone: FrameNode): void {
  clone.x = source.x + source.width + GAP
  clone.y = source.y
}

function walk(node: SceneNode, visit: (node: SceneNode, path: string) => void, path = layerName(node)): void {
  visit(node, path)
  childrenOf(node).forEach((child, index) => {
    walk(child, visit, `${path}/${layerName(child)}#${index}`)
  })
}

function pair(
  source: SceneNode,
  clone: SceneNode,
  map: Map<string, SceneNode>,
  notes: string[],
  path: string,
): void {
  map.set(source.id, clone)
  if (source.type !== clone.type) {
    notes.push(`${path} type mismatch source=${source.type} clone=${clone.type}`)
  }
  const sourceChildren = childrenOf(source)
  const cloneChildren = childrenOf(clone)
  if (sourceChildren.length !== cloneChildren.length) {
    notes.push(
      `${path} child count mismatch source=${sourceChildren.length} clone=${cloneChildren.length}`,
    )
  }
  const count = Math.min(sourceChildren.length, cloneChildren.length)
  for (let index = 0; index < count; index++) {
    const child = sourceChildren[index]
    pair(child, cloneChildren[index], map, notes, `${path}/${layerName(child)}#${index}`)
  }
}

function eachNode(node: SceneNode, visit: (node: SceneNode) => void): void {
  visit(node)
  for (const child of childrenOf(node)) eachNode(child, visit)
}

function childrenOf(node: SceneNode): readonly SceneNode[] {
  if ('children' in node) return node.children
  return []
}

function formatStyleProp(value: AnimationStylePropValue): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return num(value)
  if (typeof value === 'boolean') return String(value)
  return formatEasing(value)
}

function formatEasing(easing: MotionEasing | VariableAlias): string {
  if (easing.type === 'VARIABLE_ALIAS') return `VARIABLE_ALIAS ${easing.id}`
  const parts: string[] = [easing.type]
  const bezier = easing.easingFunctionCubicBezier
  if (bezier) {
    parts.push(`cubic(${num(bezier.x1)}, ${num(bezier.y1)}, ${num(bezier.x2)}, ${num(bezier.y2)})`)
  }
  const spring = easing.easingFunctionSpring
  if (spring) parts.push(`spring bounce=${num(spring.bounce)}`)
  return parts.join(' ')
}

function formatValue(value: KeyframeValue): string {
  switch (value.type) {
    case 'FLOAT':
      return `FLOAT ${num(value.value)}`
    case 'VECTOR':
      return `VECTOR (${num(value.value.x)}, ${num(value.value.y)})`
    case 'COLOR':
      return `COLOR ${formatColor(value.value)}`
    case 'TEXT_DATA':
      return `TEXT_DATA ${JSON.stringify(value.value)}`
    case 'BOOL':
      return `BOOL ${String(value.value)}`
    case 'CIRCLE':
      return `CIRCLE (${num(value.value.x)}, ${num(value.value.y)}) r=${num(value.value.radius)}`
    case 'LINE':
      return `LINE (${num(value.value.x)}, ${num(value.value.y)}) -> (${num(value.value.x2)}, ${num(value.value.y2)})`
    case 'CIRCLE_POINT':
      return `CIRCLE_POINT (${num(value.value.x)}, ${num(value.value.y)}) r=${num(value.value.radius)} a=${num(value.value.angle)}`
    case 'COLOR_POINT':
      return `COLOR_POINT (${num(value.value.x)}, ${num(value.value.y)}) ${formatColor(value.value.color)}`
    default: {
      const unreachable: never = value
      return `UNKNOWN ${JSON.stringify(unreachable)}`
    }
  }
}

function formatColor(color: RGBA): string {
  return `rgba(${num(color.r)}, ${num(color.g)}, ${num(color.b)}, ${num(color.a)})`
}

function nums(row: readonly number[]): string {
  return row.map((value) => num(value)).join(', ')
}

function num(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  return String(Math.round(value * 1e4) / 1e4)
}

function layerName(node: { name: string }): string {
  return node.name.replace(/\s+/g, ' ')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

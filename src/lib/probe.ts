const RESERVED = new Set(['fills', 'strokes', 'effects'])

// Figma types these as always present. Empty SLOT nodes have returned null at runtime.
export function motionMap<T extends object>(value: unknown): T | null {
  return value !== null && typeof value === 'object' ? (value as T) : null
}

export function motionList<T>(value: unknown): readonly T[] {
  return Array.isArray(value) ? value : []
}

export function stripMotion(root: SceneNode): string[] {
  const errors: string[] = []
  // Instance sublayers reject animation edits. Detach those instances on the clone first.
  // An instance whose sublayers only have component-property tracks stays an instance.
  detachSublayerMotion(root, errors)
  if (errors.length > 0) return errors
  eachNode(root, (node) => {
    for (const style of [...motionList<AppliedAnimationStyle>(node.animationStyles)]) {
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

function detachSublayerMotion(root: SceneNode, errors: string[]): void {
  const targets: { depth: number; node: InstanceNode }[] = []
  collectDetachTargets(root, 0, targets)
  targets.sort((a, b) => b.depth - a.depth)
  for (const target of targets) {
    if (target.node.removed) continue
    try {
      target.node.detachInstance()
    } catch (error) {
      errors.push(`${layerName(target.node)}: ${errorMessage(error)}`)
    }
  }
}

function collectDetachTargets(
  node: SceneNode,
  depth: number,
  into: { depth: number; node: InstanceNode }[],
): boolean {
  let childNeeds = false
  for (const child of childrenOf(node)) {
    if (collectDetachTargets(child, depth + 1, into)) childNeeds = true
  }
  if (node.type === 'INSTANCE' && childNeeds) into.push({ depth, node })
  return childNeeds || nodeNeedsDirectMotionEdit(node)
}

function nodeNeedsDirectMotionEdit(node: SceneNode): boolean {
  if (motionList(node.animationStyles).length > 0) return true
  const animations = motionMap<Animations>(node.animations)
  return animations ? hasDirectAnimation(animations) : false
}

function hasDirectAnimation(animations: Animations): boolean {
  for (const key of Object.keys(animations)) {
    if (key === 'fills' || key === 'strokes') {
      const paints = animations[key]
      if (!paints) continue
      for (const paint of Object.values(paints)) {
        if (paint && isAnimationBinding(paint) && paint.tracks.length > 0) return true
      }
      continue
    }
    if (key === 'effects') {
      const effects = animations.effects
      if (!effects) continue
      for (const effect of Object.values(effects)) {
        if (!effect) continue
        for (const field of Object.keys(effect)) {
          if (field === 'properties') continue
          const binding = effect[field as EffectKeyframeFieldName]
          if (binding && binding.tracks.length > 0) return true
        }
      }
      continue
    }
    const binding = animations[key as KeyframePropertyFieldName]
    if (binding && binding.tracks.length > 0) return true
  }
  return false
}

function isAnimationBinding(value: object): value is KeyframeBinding {
  return 'tracks' in value && 'timelineDuration' in value
}

function removeManual(node: SceneNode, errors: string[]): void {
  const tracks = motionMap<ManualKeyframeTracks>(node.manualKeyframeTracks)
  if (!tracks) return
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

function isManualBinding(value: object): value is ManualKeyframeBinding {
  return 'keyframes' in value && 'baseValue' in value
}

function eachNode(node: SceneNode, visit: (node: SceneNode) => void): void {
  visit(node)
  for (const child of childrenOf(node)) eachNode(child, visit)
}

function childrenOf(node: SceneNode): readonly SceneNode[] {
  if ('children' in node) return node.children
  return []
}

function layerName(node: { name: string }): string {
  return node.name.replace(/\s+/g, ' ')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

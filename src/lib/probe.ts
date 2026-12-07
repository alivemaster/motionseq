const RESERVED = new Set(['fills', 'strokes', 'effects'])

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

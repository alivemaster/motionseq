// Not called from the export path. Figma Motion has no keyframe control on a native gradient's
// handles or stops, so this cannot be checked against a real track yet.
//
// gradientTransform maps the layer's normalized box into gradient space.
// The three unit handles there are (0, 0.5), (1, 0.5), and (0, 1).
// Handle positions are those points through the inverse transform. That is the
// published conversion used for REST gradientHandlePositions. Building the
// transform multiplies the unit-handle matrix by the inverse of the handle matrix.

type Row3 = [number, number, number]
type Matrix3 = [Row3, Row3, Row3]

const UNIT_HANDLES: [Vector, Vector, Vector] = [
  { x: 0, y: 0.5 },
  { x: 1, y: 0.5 },
  { x: 0, y: 1 },
]

const SINGULAR = 1e-8

export function readId(value: object): string | undefined {
  if (!('id' in value)) return undefined
  const id = value.id
  if (typeof id !== 'string' || id.length === 0) return undefined
  return id
}

export function handlesFromTransform(transform: Transform): [Vector, Vector, Vector] | null {
  const inverse = invertAffine(transform)
  if (!inverse) return null
  return [
    applyAffine(inverse, UNIT_HANDLES[0]),
    applyAffine(inverse, UNIT_HANDLES[1]),
    applyAffine(inverse, UNIT_HANDLES[2]),
  ]
}

export function transformFromHandles(handles: [Vector, Vector, Vector]): Transform | null {
  if (samePoint(handles[0], handles[1])) return null
  const inverse = invert3([
    [handles[0].x, handles[1].x, handles[2].x],
    [handles[0].y, handles[1].y, handles[2].y],
    [1, 1, 1],
  ])
  if (!inverse) return null
  const product = multiply3(
    [
      [UNIT_HANDLES[0].x, UNIT_HANDLES[1].x, UNIT_HANDLES[2].x],
      [UNIT_HANDLES[0].y, UNIT_HANDLES[1].y, UNIT_HANDLES[2].y],
      [1, 1, 1],
    ],
    inverse,
  )
  return [product[0], product[1]]
}

export function lineHandles(
  line: { x: number; y: number; x2: number; y2: number },
  third: Vector,
): [Vector, Vector, Vector] {
  return [
    { x: line.x, y: line.y },
    { x: line.x2, y: line.y2 },
    { x: third.x, y: third.y },
  ]
}

export function circleHandles(
  circle: { x: number; y: number; radius: number },
  third: Vector,
): [Vector, Vector, Vector] {
  return [
    { x: circle.x, y: circle.y },
    { x: circle.x + circle.radius, y: circle.y },
    { x: third.x, y: third.y },
  ]
}

// Positive degrees turn the radius handle counterclockwise. Y grows downward,
// matching node.rotation, so a small positive angle moves that handle upward.
export function circlePointHandles(
  point: { x: number; y: number; radius: number; angle: number },
  third: Vector,
): [Vector, Vector, Vector] {
  const radians = (point.angle * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return [
    { x: point.x, y: point.y },
    { x: point.x + point.radius * cos, y: point.y - point.radius * sin },
    { x: third.x, y: third.y },
  ]
}

export function gradientPosition(transform: Transform, point: Vector): number {
  return applyAffine(transform, point).x
}

export function applyAffine(transform: Transform, point: Vector): Vector {
  return {
    x: transform[0][0] * point.x + transform[0][1] * point.y + transform[0][2],
    y: transform[1][0] * point.x + transform[1][1] * point.y + transform[1][2],
  }
}

function samePoint(a: Vector, b: Vector): boolean {
  return Math.abs(a.x - b.x) <= SINGULAR && Math.abs(a.y - b.y) <= SINGULAR
}

function invertAffine(transform: Transform): Transform | null {
  const inverse = invert3([
    [transform[0][0], transform[0][1], transform[0][2]],
    [transform[1][0], transform[1][1], transform[1][2]],
    [0, 0, 1],
  ])
  if (!inverse) return null
  return [inverse[0], inverse[1]]
}

function invert3(matrix: Matrix3): Matrix3 | null {
  const [a00, a01, a02] = matrix[0]
  const [a10, a11, a12] = matrix[1]
  const [a20, a21, a22] = matrix[2]
  const det = a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20)
  if (!Number.isFinite(det) || Math.abs(det) < SINGULAR) return null
  const inv = 1 / det
  return [
    [(a11 * a22 - a12 * a21) * inv, (a02 * a21 - a01 * a22) * inv, (a01 * a12 - a02 * a11) * inv],
    [(a12 * a20 - a10 * a22) * inv, (a00 * a22 - a02 * a20) * inv, (a02 * a10 - a00 * a12) * inv],
    [(a10 * a21 - a11 * a20) * inv, (a01 * a20 - a00 * a21) * inv, (a00 * a11 - a01 * a10) * inv],
  ]
}

function multiply3(left: Matrix3, right: Matrix3): Matrix3 {
  return [multiplyRow(left[0], right), multiplyRow(left[1], right), multiplyRow(left[2], right)]
}

function multiplyRow(line: Row3, right: Matrix3): Row3 {
  return [
    line[0] * right[0][0] + line[1] * right[1][0] + line[2] * right[2][0],
    line[0] * right[0][1] + line[1] * right[1][1] + line[2] * right[2][1],
    line[0] * right[0][2] + line[1] * right[1][2] + line[2] * right[2][2],
  ]
}

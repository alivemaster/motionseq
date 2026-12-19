import { FRAME_LIMIT_TEXT, MAX_FRAMES, frameCount } from './interpolate'
import { isImageFormat, type ExportItem, type ExportRequest, type FrameReport, type ImageFormat, type ScaleRow } from './messages'

const ILLEGAL = /[\\/:*?"<>|]/g

export const DEFAULT_ITEM: ExportItem = {
  format: 'PNG',
  scale: 1,
  fps: 30,
  prefix: '',
  suffix: '',
  connector: '-',
  start: 0,
  digits: 0,
  ignoreBackground: false,
}

export function itemFromScale(row: ScaleRow): ExportItem {
  return { ...DEFAULT_ITEM, format: row.format, scale: row.scale, suffix: row.suffix }
}

export function clearsBackground(item: ExportItem): boolean {
  return item.format === 'PNG' && item.ignoreBackground
}

export function sanitize(value: string): string {
  return value.replace(ILLEGAL, '_')
}

export function fileStem(name: string): string {
  const stem = sanitize(name).trim()
  return stem.length > 0 ? stem : 'frame'
}

export function resolvedPrefix(typed: string, frameName: string): string {
  const trimmed = typed.trim()
  return trimmed.length > 0 ? trimmed : fileStem(frameName)
}

export function formatIndex(number: number, digits: number): string {
  const text = String(number)
  if (digits <= 0) return text
  const negative = text.startsWith('-')
  const body = negative ? text.slice(1) : text
  const padded = body.padStart(digits, '0')
  return negative ? `-${padded}` : padded
}

export function fileName(
  prefix: string,
  connector: string,
  number: number,
  digits: number,
  suffix: string,
  format: ImageFormat,
): string {
  const extension = format === 'JPG' ? 'jpg' : 'png'
  return `${sanitize(prefix)}${sanitize(connector)}${formatIndex(number, digits)}${sanitize(suffix)}.${extension}`
}

export function zipPath(folder: string | null, name: string): string {
  return folder ? `${folder}/${name}` : name
}

export function foldersFor(frameNames: string[]): (string | null)[] {
  if (frameNames.length <= 1) return frameNames.map(() => null)
  const used = new Set<string>()
  return frameNames.map((name) => {
    const base = fileStem(name)
    let folder = base
    let extra = 2
    while (used.has(folder)) {
      folder = `${base}-${extra}`
      extra += 1
    }
    used.add(folder)
    return folder
  })
}

export function zipNameFor(frameNames: string[]): string {
  if (frameNames.length === 1) return `${fileStem(frameNames[0] ?? 'frame')}.zip`
  return 'MotionSeq.zip'
}

export function formatScale(value: number): string {
  if (!Number.isFinite(value)) return ''
  return String(Math.round(value * 1e6) / 1e6)
}

export function skipReason(frame: FrameReport, items: ExportItem[] | null): string | null {
  if (frame.issue) return frame.issue
  if (frame.duration === null) return `Frame "${frame.name}" cannot be exported.`
  if (!items && frame.scaleError) return `${frame.name}: ${frame.scaleError}`
  const rows = items ?? frame.scales.map((row) => itemFromScale(row))
  const problem = itemsProblem(rows, frame.duration, frame.name)
  if (problem) return frame.name.length > 0 ? `${frame.name}: ${problem}` : problem
  return null
}

export function itemsProblem(items: ExportItem[], duration: number, frameName: string): string | null {
  if (items.length === 0) return 'Add at least one export row.'
  const counts: number[] = []
  for (const item of items) {
    const problem = itemProblem(item)
    if (problem) return problem
    const count = frameCount(duration, item.fps)
    if (count > MAX_FRAMES) return FRAME_LIMIT_TEXT
    if (count === 0) return 'Frame rate must be a finite number greater than 0.'
    counts.push(count)
  }
  for (let left = 0; left < items.length; left += 1) {
    for (let right = left + 1; right < items.length; right += 1) {
      const a = items[left]
      const b = items[right]
      if (!a || !b) continue
      if (namesCollide(a, b, counts[left] ?? 0, counts[right] ?? 0, frameName)) {
        return 'Two export rows would write the same file name.'
      }
    }
  }
  return null
}

export function itemProblem(item: ExportItem): string | null {
  if (!isImageFormat(item.format)) return 'Format must be PNG or JPG.'
  if (!Number.isFinite(item.scale) || item.scale <= 0) return 'Scale must be a finite number greater than 0.'
  if (!Number.isFinite(item.fps) || item.fps <= 0) return 'Frame rate must be a finite number greater than 0.'
  if (!Number.isSafeInteger(item.start)) return 'Start must be an integer.'
  if (!Number.isSafeInteger(item.digits) || item.digits < 0 || item.digits > 16) {
    return 'Digits must be an integer from 0 through 16.'
  }
  return null
}

export interface ItemForm {
  format: string
  scale: string
  fps: string
  prefix: string
  suffix: string
  connector: string
  start: string
  digits: string
  ignoreBackground: boolean
}

export interface ExportForm {
  debug: boolean
  itemsLocked: boolean
  items: ItemForm[]
}

export function requestFromForm(form: ExportForm): { request: ExportRequest } | { error: string } {
  const items = form.itemsLocked ? parseItems(form.items) : { rows: [] as ExportItem[] }
  if ('error' in items) return items
  const request: ExportRequest = {
    type: 'export',
    debug: form.debug,
    itemsLocked: form.itemsLocked,
    items: items.rows,
  }
  const error = invalidRequest(request)
  if (error) return { error }
  return { request }
}

export function invalidRequest(request: ExportRequest): string | null {
  if (!request.itemsLocked) return null
  if (request.items.length === 0) return 'Add at least one export row.'
  for (const item of request.items) {
    const problem = itemProblem(item)
    if (problem) return problem
  }
  return null
}

function namesCollide(left: ExportItem, right: ExportItem, countLeft: number, countRight: number, frameName: string): boolean {
  const names = new Set<string>()
  for (let index = 0; index < countLeft; index += 1) names.add(rowFile(left, frameName, index))
  for (let index = 0; index < countRight; index += 1) {
    if (names.has(rowFile(right, frameName, index))) return true
  }
  return false
}

function rowFile(item: ExportItem, frameName: string, index: number): string {
  return fileName(
    resolvedPrefix(item.prefix, frameName),
    item.connector,
    item.start + index,
    item.digits,
    item.suffix,
    item.format,
  )
}

function parseItems(raw: ItemForm[]): { rows: ExportItem[] } | { error: string } {
  if (raw.length === 0) return { error: 'Add at least one export row.' }
  const rows: ExportItem[] = []
  for (const row of raw) {
    if (!isImageFormat(row.format)) return { error: 'Format must be PNG or JPG.' }
    const scale = parsePositive(row.scale, 'x', 'Scale')
    if (typeof scale !== 'number') return { error: scale }
    const fps = parsePositive(row.fps, 'fps', 'Frame rate')
    if (typeof fps !== 'number') return { error: fps }
    const startText = row.start.trim()
    if (!/^-?\d+$/.test(startText)) return { error: 'Start must be an integer.' }
    const start = Number(startText)
    if (!Number.isSafeInteger(start)) return { error: 'Start must be an integer.' }
    const digitsText = row.digits.trim()
    if (!/^\d+$/.test(digitsText)) return { error: 'Digits must be an integer from 0 through 16.' }
    const digits = Number(digitsText)
    if (!Number.isSafeInteger(digits) || digits > 16) return { error: 'Digits must be an integer from 0 through 16.' }
    rows.push({
      format: row.format,
      scale,
      fps,
      prefix: row.prefix.trim(),
      suffix: row.suffix,
      connector: parseConnector(row.connector),
      start,
      digits,
      ignoreBackground: row.ignoreBackground,
    })
  }
  return { rows }
}

function parsePositive(text: string, unit: string, label: string): number | string {
  const trimmed = text.trim().replace(new RegExp(`${unit}$`, 'i'), '').trim()
  if (trimmed.length === 0) return `Enter a ${label.toLowerCase()}.`
  const value = Number(trimmed)
  if (!Number.isFinite(value) || value <= 0) return `${label} must be a finite number greater than 0.`
  return value
}

function parseConnector(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === 'none') return ''
  return trimmed
}

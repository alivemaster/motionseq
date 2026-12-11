export type ImageFormat = 'PNG' | 'JPG'

export function isImageFormat(value: unknown): value is ImageFormat {
  return value === 'PNG' || value === 'JPG'
}

export interface ScaleRow {
  format: ImageFormat
  scale: number
  suffix: string
}

export interface ExportItem {
  format: ImageFormat
  scale: number
  fps: number
  prefix: string
  suffix: string
  connector: string
  start: number
  digits: number
  ignoreBackground: boolean
}

export interface ExportRequest {
  type: 'export'
  debug: boolean
  itemsLocked: boolean
  items: ExportItem[]
}

export interface CancelRequest {
  type: 'cancel'
}

export interface FrameAck {
  type: 'frame-ack'
  token: number
  index: number
  error?: string
}

export interface FrameReport {
  name: string
  duration: number | null
  scales: ScaleRow[]
  scaleError: string | null
  issue: string | null
  notes: string[]
}

export interface SummaryMessage {
  type: 'summary'
  notice: string | null
  frames: FrameReport[]
}

export interface ExportBegin {
  type: 'export-begin'
  token: number
  count: number
  zipName: string
}

export interface ExportFrameMessage {
  type: 'export-frame'
  token: number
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
}

export interface ExportDone {
  type: 'export-done'
  token: number
  notes: string[]
  debugFile?: string
}

export interface ExportFailed {
  type: 'export-failed'
  token: number
  text: string
}

export interface ExportCancelledMessage {
  type: 'export-cancelled'
  token: number
}

export type HostMessage = ExportRequest | CancelRequest | FrameAck

export type UiMessage =
  | SummaryMessage
  | ExportBegin
  | ExportFrameMessage
  | ExportDone
  | ExportFailed
  | ExportCancelledMessage

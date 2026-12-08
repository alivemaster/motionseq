export interface ExportRequest {
  type: 'export'
  debug: boolean
}

export interface CancelRequest {
  type: 'cancel'
}

export interface SummaryMessage {
  type: 'summary'
  frames: number
  images: number
}

export interface ExportBegin {
  type: 'export-begin'
  count: number
  zipName: string
}

export interface ExportFrameMessage {
  type: 'export-frame'
  name: string
  bytes: Uint8Array
  index: number
  count: number
}

export interface ExportDone {
  type: 'export-done'
  notes: string[]
  debugFile?: string
}

export interface ExportFailed {
  type: 'export-failed'
  text: string
}

export interface ExportCancelledMessage {
  type: 'export-cancelled'
}

export type UiMessage =
  | SummaryMessage
  | ExportBegin
  | ExportFrameMessage
  | ExportDone
  | ExportFailed
  | ExportCancelledMessage

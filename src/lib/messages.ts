export interface ProbeResult {
  type: 'probe'
  text: string
}

export interface RefreshRequest {
  type: 'refresh'
}

export interface ExportRequest {
  type: 'export'
}

export interface CancelRequest {
  type: 'cancel'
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
}

export interface ExportFailed {
  type: 'export-failed'
  text: string
}

export interface ExportCancelledMessage {
  type: 'export-cancelled'
}

export type UiMessage = ProbeResult | ExportBegin | ExportFrameMessage | ExportDone | ExportFailed | ExportCancelledMessage

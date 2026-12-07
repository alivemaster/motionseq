import type { CancelRequest, ExportRequest } from './lib/messages'
import { ExportCancelledError, exportSelection, removeActiveClone } from './lib/sequence'

const uiWidth = 480
const uiHeight = 156

figma.showUI(__html__, {
  width: uiWidth,
  height: uiHeight,
  themeColors: true,
  title: 'MotionSeq',
})

let exporting = false
let cancelExport = false

function messageType(message: unknown): string | null {
  if (typeof message !== 'object' || message === null || !('type' in message)) return null
  return typeof message.type === 'string' ? message.type : null
}

async function startExport(debug: boolean): Promise<void> {
  if (exporting) return
  exporting = true
  cancelExport = false
  try {
    const result = await exportSelection({
      debug,
      isCancelled: () => cancelExport,
      onBegin: (info) => {
        figma.ui.postMessage({ type: 'export-begin', count: info.count, zipName: info.zipName })
      },
      onFrame: (frame) => {
        figma.ui.postMessage({
          type: 'export-frame',
          name: frame.name,
          bytes: frame.bytes,
          index: frame.index,
          count: frame.count,
        })
      },
    })
    figma.ui.postMessage({
      type: 'export-done',
      notes: result.notes,
      ...(result.debugFile ? { debugFile: result.debugFile } : {}),
    })
  } catch (error) {
    if (error instanceof ExportCancelledError) {
      figma.ui.postMessage({ type: 'export-cancelled' })
      return
    }
    const text = error instanceof Error ? error.message : String(error)
    figma.ui.postMessage({ type: 'export-failed', text })
  } finally {
    exporting = false
    cancelExport = false
  }
}

figma.ui.onmessage = (message: unknown) => {
  const type = messageType(message)
  if (type === 'export') {
    const request = message as ExportRequest
    if (request.type !== 'export') return
    void startExport(request.debug === true)
    return
  }
  if (type === 'cancel') {
    const request = message as CancelRequest
    if (request.type !== 'cancel') return
    cancelExport = true
  }
}

figma.on('close', () => {
  removeActiveClone()
})

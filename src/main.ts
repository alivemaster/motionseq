import type { CancelRequest, ExportRequest, SummaryMessage } from './lib/messages'
import { ExportCancelledError, exportSelection, removeActiveClone, selectionSummary } from './lib/sequence'

const uiWidth = 480
const uiHeight = 48

figma.showUI(__html__, {
  width: uiWidth,
  height: uiHeight,
  themeColors: true,
  title: 'MotionSeq',
})

let exporting = false
let cancelExport = false
let lastKey: string | null = null

function selectionKey(): string {
  return figma.currentPage.selection.map((node) => node.id).join('\n')
}

function publish(): void {
  if (exporting) return
  const key = selectionKey()
  if (key === lastKey) return
  lastKey = key
  const summary = selectionSummary()
  const message: SummaryMessage = { type: 'summary', frames: summary.frames, images: summary.images }
  figma.ui.postMessage(message)
}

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
    if (selectionKey() !== lastKey) {
      lastKey = null
      publish()
    }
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

figma.on('selectionchange', () => {
  publish()
})

publish()

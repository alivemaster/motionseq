import type { CancelRequest, ExportRequest, ProbeResult, RefreshRequest } from './lib/messages'
import { probeSelection } from './lib/probe'
import { ExportCancelledError, exportSelection, removeActiveClone } from './lib/sequence'

const uiWidth = 480
const uiHeight = 720

figma.showUI(__html__, {
  width: uiWidth,
  height: uiHeight,
  themeColors: true,
  title: 'MotionSeq',
})

let lastKey: string | null = null
let running = false
let exporting = false
let cancelExport = false

function selectionKey(): string {
  return figma.currentPage.selection.map((node) => node.id).join('\n')
}

function publish(): void {
  if (running || exporting) return
  const key = selectionKey()
  if (key === lastKey) return
  running = true
  lastKey = key
  try {
    const text = probeSelection()
    console.log(text)
    const message: ProbeResult = { type: 'probe', text }
    figma.ui.postMessage(message)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    console.error(text)
    const message: ProbeResult = { type: 'probe', text: `Probe failed\n${text}` }
    figma.ui.postMessage(message)
  } finally {
    running = false
    if (!exporting && selectionKey() !== lastKey) {
      lastKey = null
      publish()
    }
  }
}

function messageType(message: unknown): string | null {
  if (typeof message !== 'object' || message === null || !('type' in message)) return null
  return typeof message.type === 'string' ? message.type : null
}

async function startExport(): Promise<void> {
  if (exporting) return
  exporting = true
  cancelExport = false
  try {
    const notes = await exportSelection({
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
    figma.ui.postMessage({ type: 'export-done', notes })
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
  if (type === 'refresh') {
    const request = message as RefreshRequest
    if (request.type !== 'refresh') return
    lastKey = null
    publish()
    return
  }
  if (type === 'export') {
    const request = message as ExportRequest
    if (request.type !== 'export') return
    void startExport()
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

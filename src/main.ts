import { ExportCancelledError, exportSelection, removeActiveClone, selectionReport } from './lib/sequence'
import { isImageFormat, type ExportItem, type ExportRequest } from './lib/messages'
import { invalidRequest } from './lib/names'

const uiWidth = 400
const uiHeight = 280

figma.showUI(__html__, {
  width: uiWidth,
  height: uiHeight,
  themeColors: true,
  title: 'MotionSeq',
})

let exporting = false
let cancelExport = false
let lastKey: string | null = null
let run = 0
let pending: { token: number; index: number; finish: (result: { cancelled: boolean; error?: string }) => void } | null = null

function selectionKey(): string {
  return figma.currentPage.selection.map((node) => node.id).join('\n')
}

function publish(): void {
  if (exporting) return
  const key = selectionKey()
  if (key === lastKey) return
  lastKey = key
  figma.ui.postMessage(selectionReport())
}

function messageType(message: unknown): string | null {
  if (typeof message !== 'object' || message === null || !('type' in message)) return null
  return typeof message.type === 'string' ? message.type : null
}

function release(result: { cancelled: boolean; error?: string }): void {
  pending?.finish(result)
}

function waitAck(token: number, index: number): Promise<void> {
  return new Promise((resolve, reject) => {
    pending = {
      token,
      index,
      finish: (result) => {
        pending = null
        if (result.cancelled) reject(new ExportCancelledError())
        else if (result.error) reject(new Error(result.error))
        else resolve()
      },
    }
  })
}

function readItem(row: unknown): ExportItem | null {
  if (typeof row !== 'object' || row === null) return null
  if (!('format' in row) || !isImageFormat(row.format)) return null
  if (!('scale' in row) || typeof row.scale !== 'number') return null
  if (!('fps' in row) || typeof row.fps !== 'number') return null
  if (!('prefix' in row) || typeof row.prefix !== 'string') return null
  if (!('suffix' in row) || typeof row.suffix !== 'string') return null
  if (!('connector' in row) || typeof row.connector !== 'string') return null
  if (!('start' in row) || typeof row.start !== 'number') return null
  if (!('digits' in row) || typeof row.digits !== 'number') return null
  if (!('ignoreBackground' in row) || typeof row.ignoreBackground !== 'boolean') return null
  return {
    format: row.format,
    scale: row.scale,
    fps: row.fps,
    prefix: row.prefix,
    suffix: row.suffix,
    connector: row.connector,
    start: row.start,
    digits: row.digits,
    ignoreBackground: row.ignoreBackground,
  }
}

function readExport(message: unknown): ExportRequest | null {
  if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'export') return null
  if (!('itemsLocked' in message) || typeof message.itemsLocked !== 'boolean') return null
  if (!('debug' in message) || typeof message.debug !== 'boolean') return null
  if (!('items' in message) || !Array.isArray(message.items)) return null
  const items: ExportItem[] = []
  for (const row of message.items) {
    const item = readItem(row)
    if (!item) return null
    items.push(item)
  }
  return { type: 'export', debug: message.debug, itemsLocked: message.itemsLocked, items }
}

async function startExport(request: ExportRequest): Promise<void> {
  if (exporting) return
  const error = invalidRequest(request)
  if (error) {
    figma.ui.postMessage({ type: 'export-failed', token: run, text: error })
    return
  }
  exporting = true
  cancelExport = false
  run += 1
  const token = run
  try {
    const result = await exportSelection({
      job: request,
      isCancelled: () => cancelExport,
      onBegin: (info) => {
        figma.ui.postMessage({ type: 'export-begin', token, count: info.count, zipName: info.zipName })
      },
      onFrame: async (frame) => {
        figma.ui.postMessage({ type: 'export-frame', token, ...frame })
        await waitAck(token, frame.index)
        if (cancelExport) throw new ExportCancelledError()
      },
    })
    figma.ui.postMessage({
      type: 'export-done',
      token,
      notes: result.notes,
      ...(result.debugFile ? { debugFile: result.debugFile } : {}),
    })
  } catch (caught) {
    if (caught instanceof ExportCancelledError || cancelExport) {
      figma.ui.postMessage({ type: 'export-cancelled', token })
      return
    }
    const text = caught instanceof Error ? caught.message : String(caught)
    figma.ui.postMessage({ type: 'export-failed', token, text })
  } finally {
    exporting = false
    cancelExport = false
    pending = null
    if (selectionKey() !== lastKey) {
      lastKey = null
      publish()
    }
  }
}

figma.ui.onmessage = (message: unknown) => {
  const type = messageType(message)
  if (type === 'export') {
    const request = readExport(message)
    if (!request) {
      figma.ui.postMessage({ type: 'export-failed', token: run, text: 'Export settings were incomplete.' })
      return
    }
    void startExport(request)
    return
  }
  if (type === 'cancel') {
    cancelExport = true
    release({ cancelled: true })
    return
  }
  if (type === 'frame-ack') {
    if (
      pending &&
      typeof message === 'object' &&
      message !== null &&
      'token' in message &&
      message.token === pending.token &&
      'index' in message &&
      message.index === pending.index
    ) {
      const error = 'error' in message && typeof message.error === 'string' ? message.error : ''
      release({ cancelled: false, ...(error.length > 0 ? { error } : {}) })
    }
    return
  }
}

figma.on('close', () => {
  cancelExport = true
  release({ cancelled: true })
  removeActiveClone()
})

figma.on('selectionchange', () => {
  publish()
})

publish()

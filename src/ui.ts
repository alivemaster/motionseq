import { Zip, ZipPassThrough } from 'fflate'
import type { CancelRequest, ExportRequest, UiMessage } from './lib/messages'

const debugBox = document.querySelector('#debug')
const exportButton = document.querySelector('#export')
const cancelButton = document.querySelector('#cancel')
const status = document.querySelector('#status')
if (
  !(debugBox instanceof HTMLElement) ||
  !(exportButton instanceof HTMLElement) ||
  !(cancelButton instanceof HTMLElement) ||
  !(status instanceof HTMLElement)
) {
  throw new Error('MotionSeq UI is missing its root nodes')
}

const controls = { debugBox, exportButton, cancelButton, status }
let session: ZipSession | null = null
let uiFailed = false

const failExport = (text: string): void => {
  uiFailed = true
  session?.discard()
  session = null
  setBusy(false)
  status.textContent = text
  const message = { type: 'cancel' } satisfies CancelRequest
  parent.postMessage({ pluginMessage: message }, '*')
}

exportButton.addEventListener('click', () => {
  uiFailed = false
  const debug = checked(controls.debugBox)
  setBusy(true)
  status.textContent = 'Preparing export…'
  const message = { type: 'export', debug } satisfies ExportRequest
  parent.postMessage({ pluginMessage: message }, '*')
})

cancelButton.addEventListener('click', () => {
  const message = { type: 'cancel' } satisfies CancelRequest
  parent.postMessage({ pluginMessage: message }, '*')
})

window.onmessage = (event: MessageEvent<{ pluginMessage?: UiMessage }>) => {
  const message = event.data?.pluginMessage
  if (!message) return
  if (message.type === 'export-begin') {
    uiFailed = false
    session?.discard()
    session = new ZipSession(message.zipName, (error) => {
      failExport(error)
    })
    status.textContent = `Exporting 0/${message.count}`
    return
  }
  if (message.type === 'export-frame') {
    if (!session || uiFailed) return
    try {
      session.add(message.name, toBytes(message.bytes))
      status.textContent = `Exporting ${message.index + 1}/${message.count}`
    } catch (error) {
      failExport(error instanceof Error ? error.message : String(error))
    }
    return
  }
  if (message.type === 'export-done') {
    const current = session
    session = null
    if (uiFailed) return
    if (!current) {
      setBusy(false)
      status.textContent = 'Export finished without a zip.'
      return
    }
    const count = current.count
    if (message.debugFile) {
      try {
        current.add('debug.jsonc', new TextEncoder().encode(message.debugFile))
      } catch (error) {
        failExport(error instanceof Error ? error.message : String(error))
        return
      }
    }
    const saved = current.finish()
    setBusy(false)
    if (!saved || uiFailed) return
    status.textContent = [`Exported ${count} PNGs.`, ...message.notes].join('\n')
    return
  }
  if (message.type === 'export-failed' || message.type === 'export-cancelled') {
    session?.discard()
    session = null
    setBusy(false)
    if (uiFailed) return
    status.textContent = message.type === 'export-cancelled' ? 'Export cancelled.' : message.text
  }
}

class ZipSession {
  count = 0
  private readonly chunks: Uint8Array<ArrayBuffer>[] = []
  private readonly zip: Zip
  private discarded = false
  private saved = false

  constructor(
    private readonly filename: string,
    private readonly onError: (message: string) => void,
  ) {
    this.zip = new Zip((error, data, final) => {
      if (this.discarded) return
      if (error) {
        this.discarded = true
        this.onError(error.message)
        return
      }
      this.chunks.push(new Uint8Array(data))
      if (final) this.save()
    })
  }

  add(name: string, bytes: Uint8Array): void {
    if (this.discarded) return
    const file = new ZipPassThrough(name)
    this.zip.add(file)
    if (this.discarded) return
    file.push(bytes, true)
    this.count += 1
  }

  finish(): boolean {
    if (this.discarded) return false
    this.zip.end()
    return this.saved && !this.discarded
  }

  discard(): void {
    if (this.discarded) return
    this.discarded = true
    this.zip.terminate()
  }

  private save(): void {
    if (this.saved || this.discarded) return
    this.saved = true
    const blob = new Blob(this.chunks, { type: 'application/zip' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = this.filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Array.isArray(value)) return Uint8Array.from(value)
  throw new Error('Export frame was missing PNG bytes')
}

function checked(element: HTMLElement): boolean {
  return 'checked' in element && element.checked === true
}

function setBusy(busy: boolean): void {
  setDisabled(controls.debugBox, busy)
  setDisabled(controls.exportButton, busy)
  setDisabled(controls.cancelButton, !busy)
}

function setDisabled(element: HTMLElement, disabled: boolean): void {
  if (disabled) element.setAttribute('disabled', '')
  else element.removeAttribute('disabled')
}

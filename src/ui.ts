import { Zip, ZipPassThrough } from 'fflate'
import { frameCount } from './lib/interpolate'
import type { CancelRequest, ExportDone, ExportFrameMessage, ExportItem, FrameAck, FrameReport, SummaryMessage, UiMessage } from './lib/messages'
import { DEFAULT_ITEM, formatScale, itemFromScale, requestFromForm, skipReason, type ExportForm, type ItemForm } from './lib/names'

const required = {
  app: document.querySelector('#app'),
  status: document.querySelector('#status'),
  debugBox: document.querySelector('#debug'),
  action: document.querySelector('#action'),
  addScale: document.querySelector('#add-scale'),
  scales: document.querySelector('#scales'),
  message: document.querySelector('#message'),
}

const controls = mapControls(required)

interface AnchoredPopup extends HTMLElement {
  anchor: Element | string | null
  showPopup: () => void
  hidePopup: () => void
}

let summary: SummaryMessage | null = null
let itemsDirty = false
let filling = false
let exporting = false
let uiFailed = false
let begun = false
let runToken = 0
let live = 0
let exportableCount = 0
let counted = { frames: 0, images: 0 }
let session: ZipSession | null = null
let chain: Promise<void> = Promise.resolve()

showRows([DEFAULT_ITEM])

controls.action.addEventListener('click', () => {
  if (exporting) {
    live += 1
    session?.discard()
    session = null
    const message = { type: 'cancel' } satisfies CancelRequest
    parent.postMessage({ pluginMessage: message }, '*')
    return
  }
  const parsed = requestFromForm(readForm())
  if ('error' in parsed || exportableCount === 0) {
    update()
    return
  }
  uiFailed = false
  begun = false
  closePopups()
  setBusy(true)
  controls.status.textContent = pendingExportStatus()
  parent.postMessage({ pluginMessage: parsed.request }, '*')
})

controls.addScale.addEventListener('click', () => {
  if (exporting) return
  filling = true
  appendRow(DEFAULT_ITEM)
  itemsDirty = true
  queueMicrotask(() => {
    filling = false
    update()
  })
})

controls.scales.addEventListener('click', (event) => {
  if (filling || exporting) return
  const target = event.target
  if (!(target instanceof Element)) return
  const more = target.closest('.more')
  if (more instanceof HTMLElement) {
    const popup = asPopup(more.closest('.scale-row')?.querySelector('dialog') ?? null)
    if (popup) {
      closePopups(popup)
      popup.anchor = more
      popup.showPopup()
      requestAnimationFrame(() => fitRowPopup(popup))
    }
    return
  }
  const close = target.closest('.close-popup')
  if (close instanceof HTMLElement) {
    asPopup(close.closest('dialog'))?.hidePopup()
    return
  }
  const button = target.closest('.remove')
  if (!(button instanceof HTMLElement)) return
  button.closest('.scale-row')?.remove()
  itemsDirty = true
  update()
})

controls.app.addEventListener('input', onEdit)
controls.app.addEventListener('change', onEdit)

window.onmessage = (event: MessageEvent<{ pluginMessage?: UiMessage }>) => {
  const message = event.data?.pluginMessage
  if (!message) return
  if (message.type === 'summary') {
    summary = message
    if (!itemsDirty) {
      const scales = message.frames[0]?.scales
      const items = scales && scales.length > 0 ? scales.map((row) => itemFromScale(row)) : [DEFAULT_ITEM]
      showRows(items)
    } else if (!exporting) update()
    return
  }
  if (message.type === 'export-begin') {
    if (!exporting) return
    live += 1
    begun = true
    runToken = message.token
    uiFailed = false
    session?.discard()
    session = new ZipSession(message.zipName, (error) => {
      failExport(error)
    })
    controls.status.textContent = pendingExportStatus()
    return
  }
  if (message.type === 'export-frame') {
    if (!exporting || message.token !== runToken) return
    const ticket = live
    enqueue(ticket, () => acceptFrame(message, ticket))
    return
  }
  if (message.type === 'export-done') {
    if (!exporting || message.token !== runToken) return
    const ticket = live
    enqueue(ticket, () => finishExport(message))
    return
  }
  if (message.type === 'export-failed') {
    if (!exporting) return
    if (begun && message.token !== runToken) return
    live += 1
    session?.discard()
    session = null
    setBusy(false)
    controls.status.textContent = 'Export failed'
    setText(controls.message, message.text, true)
    return
  }
  if (message.type === 'export-cancelled') {
    if (!exporting) return
    if (begun && message.token !== runToken) return
    live += 1
    session?.discard()
    session = null
    setBusy(false)
    if (uiFailed) return
    update()
  }
}

function onEdit(event: Event): void {
  applyMenuChoice(event)
  if (filling || exporting) return
  const target = event.target
  if (target instanceof Element && target.closest('#scales')) itemsDirty = true
  update()
}

function update(): void {
  if (exporting) return
  const frames = summary?.frames ?? []
  const parsed = requestFromForm(readForm())
  if ('error' in parsed) {
    counted = { frames: 0, images: 0 }
    exportableCount = 0
    showCount()
    setText(controls.message, parsed.error, true)
    return
  }

  if (!summary) {
    counted = { frames: 0, images: 0 }
    exportableCount = 0
    showCount()
    setText(controls.message, '', false)
    return
  }

  const request = parsed.request
  const locked = request.itemsLocked ? request.items : null
  const exportable: { frame: FrameReport; rows: ExportItem[] }[] = []
  const skipped: string[] = []
  for (const frame of frames) {
    const reason = skipReason(frame, locked)
    if (reason) {
      skipped.push(reason)
      continue
    }
    const rows = locked ?? frame.scales.map((row) => itemFromScale(row))
    exportable.push({ frame, rows })
  }
  exportableCount = exportable.length
  counted = { frames: 0, images: 0 }
  for (const board of exportable) {
    const duration = board.frame.duration ?? 0
    let longest = 0
    for (const item of board.rows) {
      const count = frameCount(duration, item.fps)
      counted.images += count
      if (count > longest) longest = count
    }
    counted.frames += longest
  }
  showCount()

  if (exportable.length === 0) {
    const reasons = [summary.notice, ...skipped].filter((line): line is string => Boolean(line && line.length > 0))
    setText(controls.message, reasons.join('\n') || 'Nothing to export.', true)
  } else {
    setText(controls.message, '', false)
  }
}

function readForm(): ExportForm {
  return {
    debug: checked(controls.debugBox),
    itemsLocked: itemsDirty,
    items: readRows(),
  }
}

function readRows(): ItemForm[] {
  return Array.from(controls.scales.querySelectorAll('.scale-row')).map((line) => ({
    format: readChoice(field(line, '.format')),
    scale: readControl(field(line, '.scale')),
    fps: readControl(field(line, '.fps')),
    prefix: readValue(field(line, '.prefix')),
    suffix: readValue(field(line, '.suffix')),
    connector: readControl(field(line, '.connector')),
    start: readValue(field(line, '.start')),
    digits: readValue(field(line, '.digits')),
    ignoreBackground: checked(field(line, '.ignore-background')),
  }))
}

function showRows(rows: ExportItem[]): void {
  filling = true
  controls.scales.replaceChildren()
  const list = rows.length > 0 ? rows : [DEFAULT_ITEM]
  for (const row of list) appendRow(row)
  queueMicrotask(() => {
    filling = false
    update()
  })
}

function appendRow(row: ExportItem): void {
  const line = document.createElement('fig-field')
  line.className = 'scale-row'

  const scale = comboInput('scale', 'Scale', ['0.5x', '0.75x', '1x', '1.5x', '2x'], 'x')
  const fps = comboInput('fps', 'Frame rate', ['12fps', '24fps', '25fps', '30fps'], 'fps')
  const format = choiceInput('format', 'File type', ['PNG', 'JPG'])

  const actions = document.createElement('div')
  actions.className = 'row-actions'
  actions.setAttribute('slot', 'trailing')

  const more = document.createElement('fig-button')
  more.className = 'more'
  more.setAttribute('variant', 'ghost')
  more.setAttribute('icon', '')
  more.setAttribute('aria-label', 'Export options')
  const moreIcon = document.createElement('fig-icon')
  moreIcon.setAttribute('name', 'more')
  more.append(moreIcon)

  const remove = document.createElement('fig-button')
  remove.className = 'remove'
  remove.setAttribute('variant', 'ghost')
  remove.setAttribute('icon', '')
  remove.setAttribute('aria-label', 'Remove export')
  const icon = document.createElement('fig-icon')
  icon.setAttribute('name', 'minus')
  remove.append(icon)

  const popup = document.createElement('dialog', { is: 'fig-popup' })
  popup.setAttribute('is', 'fig-popup')
  popup.className = 'row-popup'
  popup.setAttribute('variant', 'popover')
  popup.setAttribute('popover', 'manual')
  popup.setAttribute('position', 'bottom right')

  const header = document.createElement('fig-header')
  const title = document.createElement('h3')
  title.textContent = 'Export'
  const close = document.createElement('fig-button')
  close.className = 'close-popup'
  close.setAttribute('variant', 'ghost')
  close.setAttribute('icon', '')
  close.setAttribute('aria-label', 'Close')
  const closeIcon = document.createElement('fig-icon')
  closeIcon.setAttribute('name', 'close')
  close.append(closeIcon)
  header.append(title, close)

  const body = document.createElement('div')
  body.className = 'row-popup-body'
  const prefix = labeledField('Prefix', textInput('prefix', '(Frame name)'))
  const suffix = labeledField('Suffix', textInput('suffix', 'Suffix'))
  const connector = labeledField('Connector', comboInput('connector', 'Connector', ['None', '-', '_']))
  const start = labeledField('Start', textInput('start', ''))
  const digits = labeledField('Digits', textInput('digits', ''))
  const ignoreRow = document.createElement('fig-field')
  const ignore = document.createElement('fig-checkbox')
  ignore.className = 'ignore-background'
  ignore.setAttribute('label', 'Ignore background')
  setChecked(ignore, row.ignoreBackground)
  ignoreRow.append(ignore)
  body.append(prefix, suffix, connector, start, digits, ignoreRow)
  popup.append(header, body)
  actions.append(more, remove, popup)

  line.append(scale, fps, format, actions)
  controls.scales.append(line)
  writeCombo(scale, `${formatScale(row.scale)}x`)
  writeCombo(fps, `${formatScale(row.fps)}fps`)
  writeChoice(format, row.format)
  syncRowBackground(line)
  writeValue(field(popup, '.prefix'), row.prefix)
  writeValue(field(popup, '.suffix'), row.suffix)
  writeCombo(field(popup, '.connector'), row.connector.length === 0 ? 'None' : row.connector)
  writeValue(field(popup, '.start'), String(row.start))
  writeValue(field(popup, '.digits'), String(row.digits))
  const menus = line.querySelectorAll('fig-menu')
  for (let index = 0; index < menus.length; index += 1) {
    const menu = menus[index]
    if (menu instanceof HTMLElement) matchMenuWidth(menu)
  }
}

function comboInput(className: string, label: string, options: string[], unit?: string): HTMLElement {
  const root = document.createElement('div')
  root.className = `combo ${className}`
  const combo = document.createElement('div')
  combo.className = 'input-combo'
  const input = document.createElement('fig-input-text')
  input.setAttribute('aria-label', label)
  if (unit) bindMeasuredInput(input, unit)
  combo.append(input, menuControl(`${label} options`, options, true))
  root.append(combo)
  return root
}

function bindMeasuredInput(input: HTMLElement, unit: string): void {
  input.addEventListener('focusin', () => {
    requestAnimationFrame(() => {
      const field = input.querySelector('input')
      if (field instanceof HTMLInputElement && document.activeElement === field) field.select()
    })
  })
  input.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && input.contains(event.relatedTarget)) return
    const shown = measuredValue(readValue(input), unit)
    if (shown === null || shown === readValue(input)) return
    writeValue(input, shown)
  })
}

function measuredValue(raw: string, unit: string): string | null {
  const body = raw.trim().replace(new RegExp(`${unit}$`, 'i'), '').trim()
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(body)) return null
  const value = Number(body)
  if (!Number.isFinite(value) || value <= 0) return null
  return `${formatScale(value)}${unit}`
}

function choiceInput(className: string, label: string, options: string[]): HTMLElement {
  const root = document.createElement('div')
  root.className = `choice ${className}`
  root.append(menuControl(label, options, false))
  return root
}

function menuControl(label: string, options: string[], icon: boolean): HTMLElement {
  const menu = document.createElement('fig-menu')
  menu.setAttribute('position', 'bottom left')
  const trigger = document.createElement('fig-button')
  trigger.setAttribute('slot', 'trigger')
  trigger.setAttribute('type', 'select')
  trigger.setAttribute('variant', icon ? 'input' : 'secondary')
  trigger.setAttribute('aria-label', label)
  if (icon) trigger.setAttribute('icon', '')
  if (!icon) {
    const value = document.createElement('span')
    value.className = 'choice-value'
    value.setAttribute('slot', 'label')
    trigger.append(value)
  }
  const glyph = document.createElement('fig-icon')
  glyph.setAttribute('name', 'chevron')
  glyph.setAttribute('size', 'small')
  glyph.setAttribute('slot', 'append')
  trigger.append(glyph)
  menu.append(trigger)
  for (const option of options) {
    const item = document.createElement('fig-menu-item')
    item.setAttribute('value', option)
    item.textContent = option
    menu.append(item)
  }
  trigger.addEventListener('click', () => {
    requestAnimationFrame(() => matchMenuWidth(menu))
  })
  return menu
}

function writeCombo(root: HTMLElement, value: string): void {
  const input = root.querySelector('fig-input-text')
  if (input instanceof HTMLElement) writeValue(input, value)
}

function writeChoice(root: HTMLElement, value: string): void {
  const menu = root.querySelector('fig-menu')
  if (menu instanceof HTMLElement) writeValue(menu, value)
  const label = root.querySelector('.choice-value')
  if (label) label.textContent = value
}

function fitRowPopup(popup: HTMLElement): void {
  const margin = 8
  const room = Math.floor(window.innerHeight - popup.getBoundingClientRect().top - margin)
  if (room < 1) return
  popup.style.maxHeight = `${room}px`
}

function matchMenuWidth(menu: HTMLElement): void {
  const box = menu.closest('.combo, .choice')
  if (!(box instanceof HTMLElement)) return
  menu.style.setProperty('--menu-width', `${Math.round(box.getBoundingClientRect().width)}px`)
  const popup = menu.shadowRoot?.querySelector('dialog')
  if (!(popup instanceof HTMLElement)) return
  popup.setAttribute('position', 'bottom left')
  if ('anchor' in popup) (popup as HTMLElement & { anchor: Element }).anchor = box
}

function applyMenuChoice(event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLElement) || target.localName !== 'fig-menu') return
  const value = readValue(target)
  const label = target.querySelector('.choice-value')
  if (label) {
    label.textContent = value
    const line = target.closest('.scale-row')
    if (line instanceof HTMLElement && target.closest('.format')) syncRowBackground(line)
    return
  }
  const input = target.parentElement?.querySelector('fig-input-text')
  if (input instanceof HTMLElement) writeValue(input, value)
}

function readChoice(element: HTMLElement): string {
  const menu = element.querySelector('fig-menu')
  return menu instanceof HTMLElement ? readValue(menu) : ''
}

function textInput(className: string, placeholder: string): HTMLElement {
  const input = document.createElement('fig-input-text')
  input.className = className
  input.setAttribute('full', '')
  if (placeholder.length > 0) input.setAttribute('placeholder', placeholder)
  return input
}

function labeledField(label: string, control: HTMLElement): HTMLElement {
  const fieldRow = document.createElement('fig-field')
  fieldRow.setAttribute('direction', 'horizontal')
  const caption = document.createElement('label')
  caption.textContent = label
  fieldRow.append(caption, control)
  return fieldRow
}

async function acceptFrame(message: ExportFrameMessage, ticket: number): Promise<void> {
  if (ticket !== live || !session) return
  const png = toBytes(message.bytes)
  let bytes = png
  if (message.format === 'JPG') {
    try {
      bytes = await jpegFromPng(png, message.name)
    } catch (caught) {
      if (ticket !== live) return
      const text = caught instanceof Error ? caught.message : String(caught)
      postAck(message, text)
      return
    }
  }
  if (ticket !== live || !session) return
  session.add(message.name, bytes)
  controls.status.textContent = exportStatus(message.frame, message.frameCount, message.row, message.rowCount)
  postAck(message)
}

function postAck(message: ExportFrameMessage, error?: string): void {
  const ack = {
    type: 'frame-ack',
    token: message.token,
    index: message.index,
    ...(error ? { error } : {}),
  } satisfies FrameAck
  parent.postMessage({ pluginMessage: ack }, '*')
}

const JPEG_QUALITY = 0.92

async function jpegFromPng(bytes: Uint8Array, name: string): Promise<Uint8Array> {
  const bitmap = await decodePng(bytes, name)
  try {
    return await encodeJpeg(bitmap, name)
  } finally {
    bitmap.close()
  }
}

async function decodePng(bytes: Uint8Array, name: string): Promise<ImageBitmap> {
  try {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return await createImageBitmap(new Blob([copy], { type: 'image/png' }))
  } catch {
    throw new Error(`Could not read the PNG for "${name}".`)
  }
}

async function encodeJpeg(bitmap: ImageBitmap, name: string): Promise<Uint8Array> {
  const width = bitmap.width
  const height = bitmap.height
  const failure = `Could not encode "${name}" at ${width}x${height}.`
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    if (canvas.width !== width || canvas.height !== height) throw new Error(failure)
    const context = canvas.getContext('2d')
    if (!context) throw new Error(failure)
    context.fillStyle = '#000000'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY)
    })
    if (!blob) throw new Error(failure)
    return new Uint8Array(await blob.arrayBuffer())
  } catch (caught) {
    if (caught instanceof Error && caught.message === failure) throw caught
    throw new Error(failure)
  }
}

function finishExport(message: ExportDone): void {
  const current = session
  session = null
  if (uiFailed) {
    setBusy(false)
    return
  }
  if (!current) {
    setBusy(false)
    controls.status.textContent = 'Export failed'
    setText(controls.message, 'Export finished without a zip.', true)
    return
  }
  if (message.debugFile) current.add('debug.jsonc', new TextEncoder().encode(message.debugFile))
  const saved = current.finish()
  setBusy(false)
  if (!saved || uiFailed) return
  showCount()
  setText(controls.message, '', false)
}

function failExport(text: string): void {
  if (uiFailed) return
  uiFailed = true
  live += 1
  session?.discard()
  session = null
  setBusy(false)
  controls.status.textContent = 'Export failed'
  setText(controls.message, text, true)
  const message = { type: 'cancel' } satisfies CancelRequest
  parent.postMessage({ pluginMessage: message }, '*')
}

function enqueue(ticket: number, work: () => Promise<void> | void): void {
  chain = chain
    .then(async () => {
      if (ticket !== live || uiFailed) return
      await work()
    })
    .catch((error: unknown) => {
      if (ticket !== live) return
      failExport(error instanceof Error ? error.message : String(error))
    })
}

function showCount(): void {
  controls.status.textContent = `${counted.frames} frames, ${counted.images} images`
}

function pendingExportStatus(): string {
  const leading = leadingExport()
  return exportStatus(0, leading.frames, 1, leading.rows)
}

function exportStatus(frame: number, total: number, row: number, rows: number): string {
  const progress = `Exporting ${frame} of ${total}...`
  if (rows < 2) return progress
  return `(${row} of ${rows}) ${progress}`
}

function leadingExport(): { frames: number; rows: number } {
  const frames = summary?.frames ?? []
  const parsed = requestFromForm(readForm())
  if ('error' in parsed) return { frames: 0, rows: 1 }
  const locked = parsed.request.itemsLocked ? parsed.request.items : null
  for (const frame of frames) {
    if (skipReason(frame, locked)) continue
    const rows = locked ?? frame.scales.map((row) => itemFromScale(row))
    const first = rows[0]
    const duration = frame.duration
    if (!first || duration === null) continue
    return { frames: frameCount(duration, first.fps), rows: rows.length }
  }
  return { frames: 0, rows: 1 }
}

function setBusy(busy: boolean): void {
  exporting = busy
  controls.action.textContent = busy ? 'Cancel' : 'Export'
  const found = controls.app.querySelectorAll(
    'fig-menu, fig-input-text, fig-checkbox, fig-button',
  )
  for (let index = 0; index < found.length; index += 1) {
    const control = found[index]
    if (control === controls.action) continue
    if (control instanceof HTMLElement) setDisabled(control, busy)
  }
  syncFormatLocks()
}

function syncFormatLocks(): void {
  const lines = controls.scales.querySelectorAll('.scale-row')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line instanceof HTMLElement) syncRowBackground(line)
  }
}

function syncRowBackground(line: HTMLElement): void {
  const box = line.querySelector('.ignore-background')
  if (!(box instanceof HTMLElement)) return
  const jpg = readChoice(field(line, '.format')) === 'JPG'
  if (jpg) setChecked(box, false)
  setDisabled(box, exporting || jpg)
}

function closePopups(except?: Element): void {
  const dialogs = controls.scales.querySelectorAll('dialog')
  for (let index = 0; index < dialogs.length; index += 1) {
    const dialog = dialogs[index]
    if (!dialog || dialog === except) continue
    asPopup(dialog)?.hidePopup()
  }
}

function asPopup(element: Element | null): AnchoredPopup | null {
  if (!(element instanceof HTMLElement)) return null
  if (typeof (element as AnchoredPopup).showPopup !== 'function') return null
  if (typeof (element as AnchoredPopup).hidePopup !== 'function') return null
  return element as AnchoredPopup
}

function setText(element: HTMLElement, text: string, error: boolean): void {
  element.textContent = text
  element.classList.toggle('is-error', error && text.length > 0)
  setHidden(element, text.length === 0)
}

function setHidden(element: HTMLElement, hidden: boolean): void {
  if (hidden) element.setAttribute('hidden', '')
  else element.removeAttribute('hidden')
}

function setDisabled(element: HTMLElement, disabled: boolean): void {
  if (disabled) element.setAttribute('disabled', '')
  else element.removeAttribute('disabled')
}

function readControl(element: HTMLElement): string {
  const inner = element.querySelector('fig-input-number, fig-input-text')
  if (inner instanceof HTMLElement && 'value' in inner) {
    const value = (inner as HTMLElement & { value: unknown }).value
    if (typeof value === 'number' || typeof value === 'string') return String(value)
  }
  return readValue(element)
}

function readValue(element: HTMLElement): string {
  if ('value' in element && (typeof element.value === 'string' || typeof element.value === 'number')) {
    return String(element.value)
  }
  return element.getAttribute('value') ?? ''
}

function writeValue(element: HTMLElement, value: string): void {
  element.setAttribute('value', value)
  if ('value' in element) (element as HTMLElement & { value: string }).value = value
}

function checked(element: HTMLElement): boolean {
  return 'checked' in element && element.checked === true
}

function setChecked(element: HTMLElement, value: boolean): void {
  element.toggleAttribute('checked', value)
  if ('checked' in element) (element as HTMLElement & { checked: boolean }).checked = value
}

function field(line: Element, selector: string): HTMLElement {
  const element = line.querySelector(selector)
  if (!(element instanceof HTMLElement)) throw new Error('Export row is missing a field.')
  return element
}

function mapControls<T extends Record<string, Element | null>>(found: T): { [K in keyof T]: HTMLElement } {
  const mapped = {} as { [K in keyof T]: HTMLElement }
  for (const key of Object.keys(found) as (keyof T)[]) {
    const element = found[key]
    if (!(element instanceof HTMLElement)) throw new Error('MotionSeq UI is missing its root nodes')
    mapped[key] = element
  }
  return mapped
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (Array.isArray(value)) return Uint8Array.from(value)
  throw new Error('Export frame was missing PNG bytes')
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

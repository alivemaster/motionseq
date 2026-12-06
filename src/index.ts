import type { ProbeResult, RefreshRequest } from './lib/messages'
import { probeSelection } from './lib/probe'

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

function selectionKey(): string {
  return figma.currentPage.selection.map((node) => node.id).join('\n')
}

function publish(): void {
  if (running) return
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
    if (selectionKey() !== lastKey) {
      lastKey = null
      publish()
    }
  }
}

function isRefresh(message: unknown): message is RefreshRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'refresh'
  )
}

figma.ui.onmessage = (message: unknown) => {
  if (!isRefresh(message)) return
  lastKey = null
  publish()
}

figma.on('selectionchange', () => {
  publish()
})

publish()

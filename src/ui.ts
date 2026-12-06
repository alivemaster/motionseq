import type { ProbeResult, RefreshRequest } from './lib/messages'

const output = document.querySelector('#out')
const refresh = document.querySelector('#refresh')
if (!(output instanceof HTMLPreElement) || !(refresh instanceof HTMLElement)) {
  throw new Error('MotionSeq UI is missing its root nodes')
}

refresh.addEventListener('click', () => {
  const message = { type: 'refresh' } satisfies RefreshRequest
  parent.postMessage({ pluginMessage: message }, '*')
})

window.onmessage = (event: MessageEvent<{ pluginMessage?: ProbeResult }>) => {
  const message = event.data?.pluginMessage
  if (!message || message.type !== 'probe') return
  output.textContent = message.text
}

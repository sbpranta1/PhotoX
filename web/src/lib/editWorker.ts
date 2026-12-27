/// <reference lib="webworker" />
// Renders the editor preview off the main thread. The source pixels are sent once and
// kept here; every render copies them, applies the edits and transfers the result back.
import { processPixels, type EditValues, type Frame } from './editmath'

type Init = { type: 'source'; width: number; height: number; buffer: ArrayBuffer }
type Render = { type: 'render'; id: number; edits: Partial<EditValues>; frame?: Frame }
export type EditWorkerIn = Init | Render
export type EditWorkerOut = { id: number; width: number; height: number; buffer: ArrayBuffer }

let source: Uint8ClampedArray | null = null
let width = 0, height = 0

self.onmessage = (ev: MessageEvent<EditWorkerIn>) => {
  const msg = ev.data
  if (msg.type === 'source') {
    source = new Uint8ClampedArray(msg.buffer)
    width = msg.width
    height = msg.height
    return
  }
  if (!source) return
  const out = new Uint8ClampedArray(source)
  processPixels(out, width, height, 4, msg.edits, msg.frame)
  const reply: EditWorkerOut = { id: msg.id, width, height, buffer: out.buffer as ArrayBuffer }
  ;(self as unknown as Worker).postMessage(reply, [reply.buffer])
}

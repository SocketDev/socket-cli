import type { CliRenderer } from '@opentui/core'

// Only collect synchronous frame listeners. Animation ticks between menu
// paints must reach the terminal immediately, even when the menu is idle.
const pending = new WeakMap<CliRenderer, string>()

export function writeHelpFrame(renderer: CliRenderer, data: string) {
  const frame = pending.get(renderer)
  if (frame === undefined) {
    process.stderr.write(data)
  } else {
    pending.set(renderer, frame + data)
  }
}

// Register after the header and selection listeners. Start synchronized
// output before OpenTUI paints, then send all placements and the end together.
export function batchHelpFrame(renderer: CliRenderer, output = process.stderr) {
  let syncing = false
  renderer.addPostProcessFn(() => {
    if (!syncing) {
      syncing = true
      output.write('\x1b[?2026h')
    }
  })
  renderer.prependListener('frame', () => pending.set(renderer, ''))
  function flush() {
    const data = pending.get(renderer) ?? ''
    pending.delete(renderer)
    if (syncing || data) {
      output.write(data + (syncing ? '\x1b[?2026l' : ''))
      syncing = false
    }
  }
  renderer.on('frame', flush)
  renderer.on('frame:dropped', flush)
  renderer.once('destroy', flush)
}

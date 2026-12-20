import { mintRgb } from '../../utils/terminal/help/palette.mts'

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

// OpenTUI supports solid underlines. SGR 4:4 gives links the dotted browser style.
const linkStyle = '\x1b[4:4m\x1b[38;2;' + mintRgb.join(';') + 'm'

export function writeLinkFrame(
  renderer: CliRenderer,
  x: number,
  y: number,
  text: string,
  bold = false,
  active = true,
) {
  if (
    x < 0 ||
    y < 0 ||
    y >= renderer.height ||
    x + text.length > renderer.width
  ) {
    return
  }
  writeHelpFrame(
    renderer,
    `\x1b7\x1b[${y + 1};${x + 1}H\x1b[0${bold ? ';1' : ''}m${active ? linkStyle : ''}${text}\x1b8`,
  )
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

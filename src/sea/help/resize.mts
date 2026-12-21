import { batchHelpFrame } from './frame.mts'
import {
  helpResizeDelay,
  minHelpColumns,
} from '../../utils/terminal/help/resize.mts'

import type { getHelpLogo } from '../../utils/terminal/header/render.mts'
import type { BoxRenderable, CliRenderer } from '@opentui/core'

// iTerm can reflow old rows over the logo while dragging. Blank once and
// wait for both the last size change and OpenTUI's layout to settle.
export function watchHelpResize(
  renderer: CliRenderer,
  panel: BoxRenderable,
  graphics?: ReturnType<typeof getHelpLogo>,
  animate = false,
  output = process.stdout,
  limitWidth = true,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  if (limitWidth) {
    panel.minWidth = minHelpColumns
  }
  let canRetry = false
  if (graphics && animate) {
    renderer.prependInputHandler(sequence => {
      if (graphics.discardMissingLights(sequence)) {
        renderer.requestRender()
        return true
      }
      if (!graphics.missing(sequence)) {
        return false
      }
      // Retry once per resize so a rejected upload cannot start a loop.
      if (canRetry) {
        canRetry = false
        output.write(graphics.upload())
        renderer.requestRender()
      }
      return true
    })
  }
  function restore() {
    if (
      !timer &&
      renderer.width === output.columns &&
      renderer.height === output.rows
    ) {
      panel.visible = true
    }
  }
  function resize() {
    if (timer) {
      timer.refresh()
      return
    }
    panel.visible = false
    if (graphics && animate) {
      // iTerm frees unplaced images on a full erase (ED 2). Erase rows
      // individually so the next frame can reuse the sheet by ID.
      output.write(
        graphics.hide() +
          '\x1b[H' +
          '\x1b[2K\x1b[B'.repeat(output.rows) +
          '\x1b[H',
      )
      canRetry = true
    } else {
      output.write('\x1b[2J\x1b[H')
      graphics?.clear()
    }
    // Returning to the original size skips OpenTUI's resize event.
    timer = setTimeout(() => {
      timer = undefined
      restore()
    }, helpResizeDelay)
  }
  if (graphics) {
    batchHelpFrame(renderer)
  }
  output.on('resize', resize)
  renderer.on('resize', restore)
  renderer.once('destroy', () => {
    renderer.off('resize', restore)
    output.off('resize', resize)
    clearTimeout(timer)
  })
}

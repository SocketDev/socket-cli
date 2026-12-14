import type { CliRenderer, RawMouseEvent } from '@opentui/core'

const sizeQuery = '\x1b]1337;ReportCellSize\x07'
const sizeReply =
  // eslint-disable-next-line no-control-regex -- Match the full iTerm OSC response.
  /^\x1b\]1337;ReportCellSize=([\d.]+);([\d.]+)(?:;[\d.]+)?(?:\x07|\x1b\\)$/u

function requestCellSize() {
  process.stderr.write(sizeQuery)
}

export function watchPointer(renderer: CliRenderer) {
  // OpenTUI 0.9 dispatches parsed mouse events before public input handlers.
  // Adapt just this renderer so the header, scrollbar and clicks still get
  // cell coordinates. Keep normal cell reporting if this hook is unavailable.
  const input = renderer as unknown as {
    processSingleMouseEvent(event: RawMouseEvent): boolean
  }
  const dispatch = input.processSingleMouseEvent
  if (typeof dispatch !== 'function') {
    return undefined
  }
  let enabled = false
  let height = 0
  let width = 0
  let edge = 0
  function receive(sequence: string) {
    const size = sizeReply.exec(sequence)
    if (!size) {
      return false
    }
    // The graphics path already requires iTerm 3.7+, which supports 1016.
    // Mouse positions and cell sizes are both in points, even on Retina.
    const h = Number(size[1])
    const w = Number(size[2])
    if (!(h >= 1 && w >= 1 && Number.isFinite(h + w))) {
      return true
    }
    height = h
    width = w
    if (!enabled) {
      enabled = true
      input.processSingleMouseEvent = event => {
        const y = event.y / height
        event.x = Math.floor(event.x / width)
        event.y = Math.floor(y)
        edge = y - event.y < 0.5 ? -1 : 1
        return dispatch.call(renderer, event)
      }
      process.stderr.write('\x1b[?1016h')
    }
    return true
  }
  renderer.prependInputHandler(receive)
  renderer.on('resize', requestCellSize)
  renderer.once('destroy', () => {
    renderer.off('resize', requestCellSize)
    renderer.removeInputHandler(receive)
    if (enabled) {
      input.processSingleMouseEvent = dispatch
      process.stderr.write('\x1b[?1016l')
    }
  })
  requestCellSize()
  return () => edge
}

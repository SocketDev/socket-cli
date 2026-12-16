import { execFile } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  ImageRenderable,
  NativeImage,
  RGBA,
  StyledText,
  TextAttributes,
  TextRenderable,
} from '@opentui/core'

import { watchModifier } from './modifiers.mts'
import { animatedTextLogo } from './text-logo.mts'
import {
  copyFeedbackMs,
  headerLayers,
  headerLogoGap,
  headerRows,
  headerTextColumns,
} from '../../utils/terminal/header/art.mts'
import { detectTerminalFps } from '../../utils/terminal/header/cadence.mts'
import { headerLabels } from '../../utils/terminal/header/metadata.mts'
import { transferSheet } from '../../utils/terminal/kitty/transfer.mts'
import { isMac } from '../../utils/terminal/session.mts'

import type { getHelpLogo } from '../../utils/terminal/header/render.mts'
import type { CliRenderer, MouseEvent, TextChunk } from '@opentui/core'

// Translate the foreground, background, and bold styles emitted by the CLI header.
function styledHeader(header: string): StyledText {
  // eslint-disable-next-line no-control-regex -- Split SGR styles from their text.
  const spans = header.split(/\x1b\[([0-9;]*)m/u)
  const chunks: TextChunk[] = []
  let fg: RGBA | undefined
  let bg: RGBA | undefined
  let attributes = 0
  for (let i = 0; i < spans.length; i += 2) {
    const text = stripVTControlCharacters(spans[i]!)
    if (text) {
      chunks.push({
        __isChunk: true,
        text,
        attributes,
        ...(fg && { fg }),
        ...(bg && { bg }),
      })
    }
    const style = spans[i + 1]
    if (!style) {
      continue
    }
    if (style.startsWith('38;2;')) {
      const [, , r, g, b] = style.split(';').map(Number)
      fg = RGBA.fromInts(r!, g!, b!)
    } else if (style.startsWith('48;2;')) {
      const [, , r, g, b] = style.split(';').map(Number)
      bg = RGBA.fromInts(r!, g!, b!)
    } else if (style === '49') {
      bg = undefined
    } else if (style === '39') {
      fg = undefined
    } else if (style === '1' || style === '22') {
      attributes = style === '1' ? TextAttributes.BOLD : 0
    } else if (style === '0') {
      attributes = 0
      fg = undefined
      bg = undefined
    } else if (style === '90') {
      fg = RGBA.fromIndex(8)
    } else if (/^3[0-7]$/u.test(style)) {
      fg = RGBA.fromIndex(Number(style) - 30)
    }
  }
  return new StyledText(chunks)
}

async function copyCommand(
  renderer: CliRenderer,
  command: string,
  localClipboard: boolean,
) {
  // iTerm can block OSC 52 even when it advertises clipboard support.
  if (localClipboard) {
    const copied = await new Promise<boolean>(resolve => {
      const child = execFile('/usr/bin/pbcopy', { timeout: 1500 }, error =>
        resolve(!error),
      )
      child.stdin?.on('error', () => resolve(false)).end(command)
    })
    if (copied) {
      return true
    }
  }
  return !renderer.isDestroyed && renderer.copyToClipboardOSC52(command)
}

export function helpDetails(
  renderer: CliRenderer,
  text: string,
  command: string,
  localClipboard: boolean,
  panel: BoxRenderable,
) {
  const normal = styledHeader(text)
  const label = new TextRenderable(renderer.root.ctx, {
    content: normal,
    selectable: false,
    flexShrink: 0,
  })
  const lines = stripVTControlCharacters(text).split('\n')
  const row = lines.findIndex(line =>
    line.includes(command + ' ' + headerLabels.dot + ' cwd:'),
  )
  if (row >= 0) {
    const line = lines[row]!
    const start = Array.from(line.slice(0, line.indexOf(command))).length
    const commandRow = () => {
      const { lineSources, lineWidthCols } = label.lineInfo
      const visualRow = lineSources.indexOf(row)
      return (lineWidthCols[visualRow] ?? 0) >= start + command.length
        ? visualRow
        : -1
    }
    const overCommand = (event: MouseEvent) => {
      const visualRow = commandRow()
      const col = event.x - label.x
      return (
        visualRow >= 0 &&
        event.y - label.y === visualRow &&
        col >= start &&
        col < start + command.length
      )
    }
    const offset = text.indexOf(
      command,
      text.lastIndexOf('\n', text.indexOf('cwd:')) + 1,
    )
    const before = text.slice(0, offset)
    const after = text.slice(offset + command.length)
    let restore: ReturnType<typeof setTimeout> | undefined
    // iTerm maps Command to the SGR mouse Meta bit (8), named alt by OpenTUI.
    const copyModifier = (event: MouseEvent) =>
      isMac
        ? event.modifiers.alt && !event.modifiers.ctrl
        : event.modifiers.ctrl
    const modifierKey = (name: string) =>
      isMac
        ? name === 'leftsuper' || name === 'rightsuper'
        : name === 'leftctrl' || name === 'rightctrl'
    let hovering = false
    let active = false
    let decorated = false
    let feedback: string | undefined
    const setActive = (next: boolean) => {
      if (active === next) {
        return
      }
      active = next
      renderer.setMousePointer(active && !feedback ? 'pointer' : 'default')
      renderer.requestRender()
    }
    // OpenTUI only supports solid underlines. Apply SGR 4:4 after the
    // renderer commits, and restore the original cells on modifier release.
    renderer.on('frame', () => {
      if (!panel.visible) {
        return
      }
      const underline = active && !feedback
      if (!underline && !decorated) {
        return
      }
      decorated = underline
      const x = label.x + start
      const visualRow = commandRow()
      const y = label.y + visualRow
      if (
        visualRow < 0 ||
        x + command.length > renderer.width ||
        y >= renderer.height
      ) {
        return
      }
      // OpenTUI skips unchanged cells (such as the 'o' in both 'socket' and
      // 'Copied!'). Clear the entire decorated span, including its padding.
      process.stderr.write(
        `\x1b7\x1b[${y + 1};${x + 1}H\x1b[0;1m${underline ? '\x1b[4:4m' : ''}${feedback ?? command}\x1b8`,
      )
    })
    const modifier = localClipboard ? watchModifier(setActive) : undefined
    const leave = () => {
      modifier?.stop()
      hovering = false
      setActive(false)
    }
    renderer.on('blur', leave)
    renderer.keyInput.on('keypress', key => {
      if (modifierKey(key.name)) {
        modifier?.reported()
        setActive(hovering)
      }
    })
    renderer.keyInput.on('keyrelease', key => {
      if (modifierKey(key.name)) {
        modifier?.reported()
        setActive(false)
      }
    })
    renderer.once('destroy', () => {
      modifier?.stop()
      clearTimeout(restore)
    })
    label.onMouseOver = label.onMouseMove = event => {
      if (!overCommand(event)) {
        leave()
        return
      }
      hovering = true
      modifier?.start()
      setActive(copyModifier(event))
    }
    label.onMouseOut = leave
    label.onMouseDown = async event => {
      if (!copyModifier(event) || event.button !== 0 || !overCommand(event)) {
        return
      }
      const copied = await copyCommand(renderer, command, localClipboard)
      if (renderer.isDestroyed) {
        return
      }
      clearTimeout(restore)
      feedback = (copied ? 'Copied!' : 'Copy failed').padEnd(command.length)
      renderer.setMousePointer('default')
      label.content = styledHeader(before + feedback + after)
      restore = setTimeout(() => {
        feedback = undefined
        renderer.setMousePointer(active ? 'pointer' : 'default')
        label.content = normal
      }, copyFeedbackMs)
    }
  }
  return label
}

export function addHelpTextLogo(
  renderer: CliRenderer,
  panel: BoxRenderable,
  details: string,
  command: string,
  localClipboard: boolean,
) {
  const context = renderer.root.ctx
  const header = new BoxRenderable(context, {
    width: '100%',
    minHeight: headerRows.length,
    flexDirection: 'row',
    flexShrink: 0,
    gap: 1,
  })
  let previous = animatedTextLogo(0)
  const logo = new TextRenderable(context, {
    content: styledHeader(previous),
    width: headerTextColumns,
    height: headerRows.length,
    selectable: false,
    flexShrink: 0,
  })
  header.add(logo)
  const label = helpDetails(renderer, details, command, localClipboard, panel)
  label.flexShrink = 1
  header.add(label)
  panel.add(header)

  const started = performance.now()
  // Text colors change at cell resolution. Let OpenTUI repaint the logo
  // with the rest of the screen and skip work while resize has it hidden.
  const timer = setInterval(() => {
    if (!panel.visible || renderer.isDestroyed) {
      return
    }
    const frame = animatedTextLogo(performance.now() - started)
    if (frame !== previous) {
      previous = frame
      logo.content = styledHeader(frame)
    }
  }, 50)
  renderer.once('destroy', () => clearInterval(timer))
}

export function addHelpLogo(
  renderer: CliRenderer,
  panel: BoxRenderable,
  details: string,
  command: string,
  graphics: ReturnType<typeof getHelpLogo>,
  {
    animate,
    env,
    localClipboard,
  }: {
    animate: boolean
    env: NodeJS.ProcessEnv
    localClipboard: boolean
  },
) {
  const { columns, rows } = graphics
  const playing = animate && graphics.frameEnds.length > 0
  const context = renderer.root.ctx
  const detailRows = details.split('\n').length
  const header = new BoxRenderable(context, {
    width: '100%',
    height: Math.max(rows, detailRows),
    flexDirection: 'row',
    flexShrink: 0,
    gap: headerLogoGap,
  })
  const logo = new BoxRenderable(context, {
    width: columns,
    marginRight: graphics.inkColumns - columns,
    height: rows,
    flexShrink: 0,
  })
  header.add(logo)
  const metadata = helpDetails(
    renderer,
    details,
    command,
    localClipboard,
    panel,
  )
  metadata.marginTop = Math.max(0, Math.floor((rows - detailRows) / 2))
  header.add(metadata)
  panel.add(header)
  if (!playing) {
    const source = NativeImage.decode(Buffer.from(graphics.dots, 'base64'))
    void renderer.closed.then(() => source.dispose())
    logo.add(
      new ImageRenderable(context, {
        width: columns,
        height: rows,
        fit: 'fit',
        protocol: 'kitty',
        source,
      }),
    )
    return
  }

  animateLogo(renderer, panel, logo, graphics, env)
}

function animateLogo(
  renderer: CliRenderer,
  panel: BoxRenderable,
  logo: BoxRenderable,
  graphics: ReturnType<typeof getHelpLogo>,
  env: NodeJS.ProcessEnv,
) {
  let previous = -1
  let previousOverlay = -1
  let redraw = true
  let timer: ReturnType<typeof setTimeout> | undefined
  // Paint with the menu, before the display probes and atlas transfer.
  let playing = false
  let started = 0
  renderer.on('frame', () => {
    if (!panel.visible) {
      return
    }
    // OpenTUI can repaint the alternate screen several times as terminal
    // replies arrive. The animation clock alone only replaces the shield.
    redraw = true
    if (playing) {
      clearTimeout(timer)
      advance()
    } else {
      process.stderr.write(graphics.preview(logo.x, logo.y))
    }
  })
  renderer.once('destroy', () => {
    clearTimeout(timer)
    graphics.clear()
  })

  function advance() {
    // Resume on the first frame at the new size, using the live clock.
    if (!playing || renderer.isDestroyed || !panel.visible) {
      return
    }
    const elapsed = performance.now() - started
    const { base, delay, overlay } = headerLayers(
      graphics.frameEnds,
      graphics.loopFrame,
      elapsed,
    )
    if (
      (base !== previous || overlay !== previousOverlay || redraw) &&
      !process.stderr.writableNeedDrain
    ) {
      const refresh = redraw || (previousOverlay >= 0 && overlay < 0)
      process.stderr.write(
        graphics.place(base, overlay, logo.x, logo.y, refresh, elapsed),
      )
      previous = base
      previousOverlay = overlay
      redraw = false
    }
    if (delay || redraw || previousOverlay !== overlay) {
      // Rendering and writing the strip consume part of this frame.
      const remaining = started + elapsed + delay - performance.now()
      timer = setTimeout(advance, Math.max(1, Math.ceil(remaining)))
    }
  }

  // Probe while the preview paints. Choose the sheet before writing it so
  // a 60 Hz terminal never receives the intervening 120 Hz frames.
  const rate = detectTerminalFps(true, env)
  async function startAnimation() {
    const fps = await rate
    if (renderer.isDestroyed) {
      return
    }
    graphics.setRate(fps)
    await transferSheet(renderer, graphics, env)
    if (!renderer.isDestroyed) {
      playing = true
      started = performance.now()
      advance()
    }
  }
  timer = setTimeout(() => void startAnimation(), 32)
}

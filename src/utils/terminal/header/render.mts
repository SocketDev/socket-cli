import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import {
  gleamDuration,
  gleamInterval,
  gleamPosition,
  headerRow,
  headerRows,
} from './art.mts'
import sprites from './sprites.generated.json' with { type: 'json' }
import constants from '../../../constants.mts'

const headerHeight = headerRows.length
const restingFrame = -1
// Give Kitty a width only so the terminal preserves the SVG's proportions.
const imageColumns = 30
const inlineDetailColumn = imageColumns + 2
const introFrameMs = 33
const gleamFrameMs = 40
const imageChunkLength = 4096
const graphicsStart = '\x1b_Ga=T,'
// iTerm2 uses s/v for the aspect ratio of width-only PNG placements.
const frameSize = `s=${sprites.width},v=${sprites.height}`
const introDuration = sprites.introFrames * introFrameMs
const stillId = process.pid * 128
const sheetId = stillId + 1
const uploadedImageIds = new Set<number>()
let placedImage: number | undefined

export function supportsHeaderColor(): boolean {
  return (
    !('NO_COLOR' in process.env) && Boolean(process.stderr.hasColors?.(1 << 24))
  )
}

function claimIntro(): boolean {
  const directory = constants.socketAppDataPath
  if (!directory) {
    return false
  }
  try {
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(path.join(directory, 'header-intro-seen'), '', {
      flag: 'wx',
    })
    return true
  } catch {
    // Another process may have displayed the intro, or settings may be read-only.
    return false
  }
}

function formatDottedHeader(
  details: [string, string, string],
  color: boolean,
): string {
  return details
    .map((detail, row) => `${headerRow(row, color)} ${detail}`)
    .join('\n')
}

export type HeaderMode = 'animated' | 'help' | 'static'

export type HeaderDetails = [string, string, string]

export function getHelpLogo() {
  const { gleamFrames, height, introFrames, sheet, width } = sprites
  return {
    sheet,
    crop: { left: 0, top: introFrames * height, width, height },
    frames: gleamFrames,
    interval: gleamFrameMs,
    columns: imageColumns,
    rows: headerHeight,
  }
}

export function supportsInlineHeader(details: HeaderDetails): boolean {
  const { env, stderr } = process
  const [major = 0, minor = 0] = (env['TERM_PROGRAM_VERSION'] ?? '')
    .split('.')
    .map(Number)
  return (
    env['TERM_PROGRAM'] === 'iTerm.app' &&
    (major > 3 || (major === 3 && minor >= 7)) &&
    supportsHeaderColor() &&
    !env['TMUX'] &&
    !env['STY'] &&
    details.every(detail => {
      const plain = stripVTControlCharacters(detail)
      return (
        /^[ -~]+$/u.test(plain) &&
        plain.length + inlineDetailColumn < stderr.columns
      )
    })
  )
}

export function renderTerminalHeader(
  details: HeaderDetails,
  mode: HeaderMode = 'static',
): string {
  const { env, stderr } = process
  if (mode === 'help' || !supportsInlineHeader(details)) {
    return formatDottedHeader(details, supportsHeaderColor())
  }

  const padding = ' '.repeat(inlineDetailColumn)
  const text = details.map(detail => padding + detail).join('\n')
  const playIntro =
    mode === 'animated' &&
    process.stdout.isTTY &&
    stderr.rows >= headerHeight + 2 &&
    !env['NO_MOTION'] &&
    claimIntro()
  const frame = playIntro ? 0 : restingFrame
  return text + repaintInlineImage(frame, headerHeight - 1, true)
}

function deleteInlineImage(id: number, free: boolean): string {
  return `\x1b_Ga=d,d=${free ? 'I' : 'i'},i=${id},q=2;\x1b\\`
}

function releaseInlineImages(keepPlaced = false): string {
  let output = ''
  for (const id of uploadedImageIds) {
    if (!keepPlaced || id !== placedImage) {
      output += deleteInlineImage(id, true)
      uploadedImageIds.delete(id)
    }
  }
  if (!keepPlaced) {
    placedImage = undefined
  }
  return output
}

export function clearTerminalHeaderImage(): void {
  if (uploadedImageIds.size) {
    process.stderr.write(releaseInlineImages())
  }
}

function uploadInlineImage(id: number, placement = ''): string {
  const png = id === stillId ? sprites.dots : sprites.sheet
  const action = placement ? 'T' : 't'
  const command = `\x1b_Ga=${action},f=100,t=d,i=${id},${frameSize},${placement}`
  let result = ''
  for (let offset = 0; offset < png.length; offset += imageChunkLength) {
    const end = offset + imageChunkLength
    result += `${offset ? '\x1b_G' : command}q=2,m=${end < png.length ? 1 : 0};${png.slice(offset, end)}\x1b\\`
  }
  uploadedImageIds.add(id)
  return result
}

function repaintInlineImage(
  frame: number,
  rowsUp?: number,
  initial = false,
): string {
  const reset = initial ? releaseInlineImages() : ''
  const id = frame === restingFrame ? stillId : sheetId
  const crop =
    frame === restingFrame
      ? ''
      : `x=0,y=${frame * sprites.height},w=${sprites.width},h=${sprites.height},`
  // Reusing the placement ID replaces the previous crop in the same three rows.
  const placement = `p=${id},${crop}c=${imageColumns},C=1,`
  const display = uploadedImageIds.has(id)
    ? `\x1b_Ga=p,i=${id},${placement}q=2;\x1b\\`
    : uploadInlineImage(id, placement)
  const remove =
    placedImage !== undefined && placedImage !== id
      ? deleteInlineImage(placedImage, false)
      : ''
  placedImage = id
  return `\x1b[?2026h${repaintMark(`${reset}\x1b[1C${display}`, rowsUp)}${remove}\x1b[?2026l`
}

function repaintMark(art: string, rowsUp = headerHeight + 1) {
  return `\x1b7\r\x1b[${rowsUp}A${art}\x1b8`
}

function textFrameIndex(phase: number) {
  return phase < gleamDuration ? Math.floor(phase / 65) : restingFrame
}

function dottedMark(position?: number) {
  return headerRows
    .map((_row, i) => headerRow(i, true, position))
    .join('\x1b[1B\r')
}

// A spinner adds a blank status line below the banner. Help animates in place
// before printing any text below it.
export function trackWorkingHeader(
  header: string,
  help?: { text: string; rows: number },
) {
  const once = help !== undefined
  const { stderr, stdout } = process
  const { columns, rows } = stderr
  const graphic = header.includes(graphicsStart)
  const [banner] = header.split('\x1b7', 1)
  const lines = stripVTControlCharacters(banner!).split('\n')
  if (
    !stderr.isTTY ||
    !stdout.isTTY ||
    !supportsHeaderColor() ||
    process.env['NO_MOTION'] ||
    lines.length !== headerHeight ||
    rows < headerHeight + 2 ||
    lines.some(
      line =>
        !(graphic
          ? line.startsWith(' '.repeat(inlineDetailColumn)) &&
            /^[ -~]+$/u.test(line)
          : /^[\u2801-\u28ff][\u2801-\u28ff ]* [ -~]+$/u.test(line)) ||
        line.length >= columns,
    )
  ) {
    return undefined
  }
  const intro = graphic && header.includes(`i=${sheetId},${frameSize},`)
  const delay = once ? 0 : intro ? introDuration + gleamInterval : 600
  const rowsUp = headerHeight + (help?.rows ?? 1)
  if (help) {
    stdout.write(help.text)
  }
  const stdoutBytes = stdout.bytesWritten
  let stderrBytes = stderr.bytesWritten
  let lastFrame = intro ? 0 : restingFrame
  let lastText: string | undefined
  const visible = () =>
    stderr.columns === columns &&
    stderr.rows === rows &&
    stderr.bytesWritten === stderrBytes &&
    stdout.bytesWritten === stdoutBytes
  function write(data: string) {
    stderr.write(data)
    stderrBytes = stderr.bytesWritten
  }
  return {
    interval: graphic ? introFrameMs : undefined,
    visible,
    render(text: string, elapsed: number) {
      if (!visible() || /[^ -~]/u.test(text) || text.length >= columns) {
        if (graphic) {
          write(releaseInlineImages(true))
        }
        return false
      }
      let output = ''
      if (!once && text !== lastText) {
        output = `\r\x1b[K${text}`
        lastText = text
      }
      const time = elapsed - delay
      if (graphic) {
        const phase = time % gleamInterval
        // Decode the other PNG before it replaces the current placement.
        if (intro && !uploadedImageIds.has(stillId)) {
          output += uploadInlineImage(stillId)
        } else if (
          time >= -4 * gleamFrameMs &&
          time < 0 &&
          !uploadedImageIds.has(sheetId)
        ) {
          output += uploadInlineImage(sheetId)
        }
        let frame = restingFrame
        if (intro && elapsed < introDuration) {
          frame = Math.floor(elapsed / introFrameMs)
        } else if (time >= 0 && phase < gleamDuration) {
          frame =
            sprites.introFrames +
            Math.min(sprites.gleamFrames - 1, Math.floor(phase / gleamFrameMs))
        }
        if (frame !== lastFrame) {
          output += repaintInlineImage(frame, rowsUp)
          lastFrame = frame
        }
      } else if (time >= 0) {
        const phase = time % gleamInterval
        const frame = textFrameIndex(phase)
        if (frame !== lastFrame) {
          output += repaintMark(dottedMark(gleamPosition(phase)), rowsUp)
          lastFrame = frame
        }
      }
      if (output) {
        write(output)
      }
      return true
    },
    stop() {
      if (lastFrame !== restingFrame && visible()) {
        write(
          graphic
            ? repaintInlineImage(restingFrame, rowsUp)
            : repaintMark(dottedMark(), rowsUp),
        )
      }
      if (graphic) {
        const unused = releaseInlineImages(true)
        if (unused) {
          write(unused)
        }
      }
      lastFrame = restingFrame
      lastText = undefined
    },
  }
}

export function getHelpPreview(help: string) {
  const { columns, rows } = process.stderr
  const lines = help.split('\n')
  const maxRows = Math.min(lines.length, rows - headerHeight - 1)
  // Keep the header on screen while help starts printing. Leave any remaining
  // lines for after the repaint so they can scroll normally.
  let count = 0
  while (count < maxRows) {
    const line = stripVTControlCharacters(lines[count]!)
    if (line.length >= columns || /[^ -~]/u.test(line)) {
      break
    }
    count += 1
  }
  if (!count || !lines.slice(0, count).some(line => line.trim())) {
    return undefined
  }
  return {
    text: lines.slice(0, count).join('\n') + '\n',
    rows: count,
    rest: count < lines.length ? lines.slice(count).join('\n') + '\n' : '',
  }
}

export async function animateHelpHeader(
  banner: string,
  help: string,
): Promise<boolean> {
  const preview = getHelpPreview(help)
  if (!preview) {
    return false
  }
  const header = trackWorkingHeader(banner, preview)
  if (!header) {
    return false
  }
  const started = performance.now()
  try {
    let elapsed = 0
    while (elapsed < gleamDuration && header.render('', elapsed)) {
      // eslint-disable-next-line no-await-in-loop -- Show each frame in order.
      await new Promise<void>(resolve => setTimeout(resolve, 65))
      elapsed = performance.now() - started
    }
  } finally {
    header.stop()
  }
  if (preview.rest) {
    process.stdout.write(preview.rest)
  }
  return true
}

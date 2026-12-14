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
import { isSeaBuild } from '../../../build-target.mts'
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

export function renderTerminalHeader(
  details: [string, string, string],
  animate = true,
): string {
  const { env, stderr } = process
  const color = supportsHeaderColor()
  // The inline placement uses three physical rows. Wrapped or wide text makes
  // cursor offsets ambiguous, so those headers use the ordinary dotted mark.
  const [major = 0, minor = 0] = (env['TERM_PROGRAM_VERSION'] ?? '')
    .split('.')
    .map(Number)
  if (
    env['TERM_PROGRAM'] !== 'iTerm.app' ||
    !(major > 3 || (major === 3 && minor >= 7)) ||
    !color ||
    env['TMUX'] ||
    env['STY'] ||
    details.some(detail => {
      const plain = stripVTControlCharacters(detail)
      return (
        /[^ -~]/u.test(plain) ||
        plain.length + inlineDetailColumn >= stderr.columns
      )
    })
  ) {
    return formatDottedHeader(details, color)
  }

  const padding = ' '.repeat(inlineDetailColumn)
  const text = details.map(detail => padding + detail).join('\n')
  // Only the SEA spinner advances the intro. npm always displays the still image.
  const frame =
    isSeaBuild() && animate && !env['NO_MOTION'] && claimIntro()
      ? 0
      : restingFrame
  return text + repaintInlineImage(frame, headerHeight - 1)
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

function repaintInlineImage(frame: number, rowsUp?: number): string {
  const reset = rowsUp === undefined ? '' : releaseInlineImages()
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

// Called immediately after the banner and its blank line. Repaint only while
// the cursor is still on our status line and all three logo rows fit above it.
export function trackWorkingHeader(header: string) {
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
  const delay = intro ? introDuration + gleamInterval : 600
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
      if (text !== lastText) {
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
          output += repaintInlineImage(frame)
          lastFrame = frame
        }
      } else if (time >= 0) {
        const phase = time % gleamInterval
        const frame = textFrameIndex(phase)
        if (frame !== lastFrame) {
          output += repaintMark(dottedMark(gleamPosition(phase)))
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
            ? repaintInlineImage(restingFrame)
            : repaintMark(dottedMark()),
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

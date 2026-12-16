import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { brotliDecompressSync, deflateSync } from 'node:zlib'

import {
  frameSchedule,
  gleamDuration,
  gleamInterval,
  gleamPosition,
  headerFps,
  headerImageColumns,
  headerInkColumns,
  headerLayers,
  headerRow,
  headerRows,
  headerTextColumns,
  particleCrops,
  spriteCrop,
  useCompactSheet,
} from './art.mts'
import { canProbeDisplay, detectTerminalFps } from './cadence.mts'
import { createMaskReader, lightStrip, paintStrip } from './light.mts'
import { overrideLabel } from './metadata.mts'
import { sheetUrl } from './sheet.mts'
import sprites from './sprites.generated.json' with { type: 'json' }
import rowCorners from '../help/row-corners.generated.json' with {
  type: 'json',
}
import {
  deleteInlineImage,
  directImage,
  localImage,
} from '../kitty/commands.mts'
import { shareImage } from '../kitty/memory.mts'
import { supportsLocalImages } from '../kitty/transfer.mts'

const headerHeight = headerRows.length
// A terminal cell is roughly twice as tall as it is wide.
const imageRows = Math.ceil(
  (headerImageColumns * sprites.height) / (2 * sprites.width),
)
const restingFrame = -1
const inlineDetailColumn = headerImageColumns + 2
const textPadding = ' '.repeat(headerTextColumns + 1)
const inlinePadding = ' '.repeat(inlineDetailColumn)
const { frameEnds } = sprites
const graphicDuration = sprites.loopStartMs ?? frameEnds.at(-1) ?? 0
const graphicCycle = Math.max(gleamInterval, graphicDuration)
const graphicsStart = '\x1b_Ga=T,'
// iTerm2 uses s/v for the aspect ratio of width-only PNG placements.
const frameSize = `s=${sprites.width},v=${sprites.height}`
const stillId = process.pid * 128
const sheetId = stillId + 1
const uploadedImageIds = new Set<number>()
let placedImage: number | undefined

export function supportsHeaderColor(env = process.env): boolean {
  return !('NO_COLOR' in env) && Boolean(process.stderr.hasColors?.(1 << 24))
}

function formatTextHeader(details: HeaderDetails, color: boolean): string {
  // The text logo still needs all three rows beside two lines of text.
  const lines = details.length < headerHeight ? [...details, ''] : details
  return lines
    .map((detail, row) => {
      const prefix =
        row < headerHeight ? headerRow(row, color) + ' ' : textPadding
      return prefix + detail
    })
    .join('\n')
}

export type HeaderMode = 'help' | 'static'

export type HeaderDetails = [string, ...string[], string]

export function headerVersionLines(
  version: string,
  names: readonly string[],
  warning: (text: string) => string,
  divider: string,
): [string, ...string[]] {
  const lines: [string, ...string[]] = [version]
  const width = process.stderr.columns - inlineDetailColumn - 1
  // Wrap at commas, keeping the label together with the first name.
  for (let i = 0; i < names.length; i++) {
    const label = i === 0 ? overrideLabel(names.length) + ' ' : ''
    const item = label + warning(names[i]!) + (i + 1 < names.length ? ',' : '')
    const next = lines.at(-1)! + (i === 0 ? ` ${divider} ` : ' ') + item
    if (stripVTControlCharacters(next).length > width) {
      lines.push(item)
    } else {
      lines[lines.length - 1] = next
    }
  }
  return lines
}

// Each corner includes the five antialiased browser pixels plus one sample
// of the straight edge and interior. Reflect it across the other corners.
const corners: Record<string, string> = rowCorners
const barCellHeight = 16

export function helpBarPixels(
  columns: number,
  fill?: string,
  border?: string,
  lines = 1,
) {
  const corner = Buffer.from(
    corners[`${fill ?? ''}/${border ?? ''}`]!,
    'base64',
  )
  const width = Math.min(columns, 512) * 10
  const height = (lines + 2) * barCellHeight
  const pixels = Buffer.alloc(width * height * 4)
  const inset = barCellHeight / 2
  for (let y = inset; y < height - inset; y++) {
    const cy = Math.min(y - inset, height - inset - 1 - y, 5)
    // OpenTUI paints the text cells. Only their outer edge needs the image.
    const middle = y >= barCellHeight && y < height - barCellHeight
    const count = middle ? 1 : Math.ceil(width / 2)
    for (let x = 0; x < count; x++) {
      const rgba = corner.readUInt32BE((cy * 6 + Math.min(x, 5)) * 4)
      pixels.writeUInt32BE(rgba, (y * width + x) * 4)
      pixels.writeUInt32BE(rgba, (y * width + width - x - 1) * 4)
    }
  }
  return { width, height, pixels }
}

// A placement moves with the scrollbox. Reuse its uploaded pixels until
// the palette or column count changes, independently of the logo clock.
function helpBar(id: number) {
  // Keep only the last compressed row. Focus and height changes can force
  // a fresh upload without changing any of its pixels.
  let cached:
    | { key: string; data: string; width: number; height: number }
    | undefined
  let last = ''
  return (
    x: number,
    y: number,
    columns: number,
    fill?: string,
    border?: string,
    repaint = false,
    view?: { lines: number; offset: number; rows: number },
  ) => {
    if (columns <= 0) {
      if (!last) {
        return ''
      }
      last = ''
      return deleteInlineImage(id, false)
    }
    const { lines, offset, rows } = view ?? { lines: 1, offset: 0, rows: 3 }
    const key = `${columns}:${lines}:${fill}:${border}`
    const placement = `${key}:${x}:${y}:${offset}:${rows}`
    repaint ||= !uploadedImageIds.has(id)
    if (!repaint && last === placement) {
      return ''
    }
    last = placement
    const crop =
      rows < lines + 2
        ? `y=${offset * barCellHeight},h=${rows * barCellHeight},`
        : ''
    const params = `i=${id},p=1,${crop}c=${columns},r=${rows},z=-1,C=1,`
    let image
    const changed = key !== cached?.key
    if (!cached || changed) {
      const { height, pixels, width } = helpBarPixels(
        columns,
        fill,
        border,
        lines,
      )
      const data = deflateSync(pixels, compression).toString('base64')
      cached = { key, data, width, height }
    }
    if (repaint || changed) {
      const { data, height, width } = cached
      image = transmit(
        id,
        `\x1b_Ga=T,f=32,o=z,t=d,s=${width},v=${height},${params}`,
        data,
      )
    } else {
      image = `\x1b_Ga=p,${params}q=2;\x1b\\`
    }
    return `\x1b7\x1b[${y + 1};${x + 1}H${image}\x1b8`
  }
}

// Only open the PNG when uploading. Plain commands and still headers
// never need to read, parse or decode the animation.
export function sheetForRate(fps: number) {
  const png = readFileSync(sheetUrl)
  if (!useCompactSheet(sprites.periods, fps)) {
    return png
  }
  // The browser stores the shared range in complete Base64 groups.
  const { end, prefix, suffix } = sprites.compact
  return Buffer.concat([
    Buffer.from(prefix, 'base64'),
    png.subarray((prefix.length / 4) * 3, (end / 4) * 3),
    Buffer.from(suffix, 'base64'),
  ])
}

export function getHelpLogo(fps = headerFps) {
  let schedule = frameSchedule(sprites, fps)
  return {
    // Keep resize retries on the same sheet as the animation. Independent
    // particle clocks can seek off the sampled timeline, so keep all tiles.
    setRate(rate: number) {
      schedule = frameSchedule(sprites, rate)
      fps = rate
    },
    selection: helpBar(sheetId + 3),
    hover: helpBar(sheetId + 4),
    commandFocus: helpBar(sheetId + 5),
    commandHover: helpBar(sheetId + 6),
    commandOpen: helpBar(sheetId + 7),
    dots: sprites.dots,
    get frameEnds() {
      return schedule.frameEnds
    },
    loopStartMs: sprites.loopStartMs,
    get loopFrame() {
      return schedule.loopFrame
    },
    preview: (x: number, y: number) =>
      `\x1b7\x1b[${y + 1};${x + 1}H` + placeStill(1) + '\x1b8',
    sheetId,
    get sheet() {
      return sheetForRate(fps)
    },
    upload(name?: string, medium?: 's' | 't') {
      if (!name || !medium) {
        return uploadSheet(fps)
      }
      uploadedImageIds.add(sheetId)
      return localImage(sheetId, name, medium)
    },
    hide() {
      // Lowercase d=i removes placements but keeps the sprite sheet.
      return releaseInlineImages(sheetId) + deleteInlineImage(sheetId, false)
    },
    missing(sequence: string) {
      return sequence.startsWith('\x1b_Gi=' + sheetId + ',p=1;ENOENT:')
    },
    place: (
      base: number,
      overlay: number,
      x: number,
      y: number,
      redraw: boolean,
      elapsed: number,
    ) =>
      `\x1b7\x1b[${y + 1};${x + 1}H` +
      placeLayers(
        schedule.source(base),
        schedule.source(overlay),
        redraw,
        elapsed,
        'help',
      ) +
      (redraw && uploadedImageIds.delete(stillId)
        ? deleteInlineImage(stillId, true)
        : '') +
      '\x1b8',
    clear: clearTerminalHeaderImage,
    columns: headerImageColumns,
    inkColumns: headerInkColumns(sprites.width, sprites.light.right),
    rows: Math.round(
      (headerImageColumns * sprites.height) / (2 * sprites.width),
    ),
  }
}

// Synchronous compression consumes this view before the next placement.
// Grow only to the widest illuminated strip encountered.
let lightPixels = new Uint8Array(0)
// Level 4 uses longer matches for repeated rows in the bars and light strips.
// An 8 KiB window covers nearby rows without a full 32 KiB history.
const compression = { level: 4, memLevel: 7, windowBits: 13, chunkSize: 8192 }

// Keep just the current block per part. A gleam can start at any point
// in the loop, including the final, partially filled block.
function maskReader(blocks: readonly string[]) {
  const { framesPerBlock } = sprites.masks
  return createMaskReader(
    framesPerBlock,
    sprites.frameEnds.length - sprites.loopFrame,
    (block, maxOutputLength) =>
      brotliDecompressSync(Buffer.from(blocks[block]!, 'base64'), {
        maxOutputLength,
      }),
  )
}

type LightLayer = {
  mask: ReturnType<typeof maskReader>
  base: number
  overlay: number
  output: string
}
const layers: Partial<Record<'shield' | 'word', LightLayer>> = {}

// The particle loop can run indefinitely after a single sweep. Drop the
// decoded mask and scratch pixels as soon as the last highlight leaves.
function releaseLight(part: 'shield' | 'word') {
  delete layers[part]
  if (lightPixels.length && !layers.shield && !layers.word) {
    lightPixels = new Uint8Array(0)
  }
}

function atColumn(column: number, image: string) {
  return column ? `\x1b[${column}C${image}\x1b[${column}D` : image
}

// Only the illuminated strip changes at runtime. iTerm accepts zlib RGBA
// directly, so a moving dot needs no PNG re-encoding or full atlas upload.
function liveLight(base: number, overlay: number, part: 'shield' | 'word') {
  const id = sheetId + (part === 'shield' ? 1 : 2)
  // A menu repaint can land between two animation ticks. Resend the
  // strip without decoding, painting and compressing the same frame.
  let layer = layers[part]
  if (
    layer?.base === base &&
    layer.overlay === overlay &&
    uploadedImageIds.has(id)
  ) {
    return layer.output
  }
  const position = sprites.light.positions[overlay]
  const strip =
    position === undefined
      ? undefined
      : lightStrip(position, part, sprites.width, sprites.light)
  if (!strip || base < 0) {
    if (!uploadedImageIds.delete(id)) {
      return ''
    }
    releaseLight(part)
    return deleteInlineImage(id, true)
  }
  if (!layer) {
    layer = {
      mask: maskReader(sprites.masks[part]),
      base: -1,
      overlay: -1,
      output: '',
    }
    layers[part] = layer
  }
  const mask = layer.mask(
    base - sprites.loopFrame,
    strip.stride * sprites.height,
  )
  const bytes = strip.width * sprites.height * 4
  if (lightPixels.length < bytes) {
    lightPixels = new Uint8Array(bytes)
  }
  const pixels = lightPixels.subarray(0, bytes)
  paintStrip(mask, strip, sprites.height, pixels)
  const data = deflateSync(pixels, compression).toString('base64')
  const cell = sprites.width / headerImageColumns
  const move = strip.left / cell
  const command = `\x1b_Ga=T,f=32,o=z,t=d,i=${id},p=1,s=${strip.width},v=${sprites.height},c=${strip.width / cell},z=2,C=1,`
  const image = transmit(id, command, data)
  layer.base = base
  layer.overlay = overlay
  layer.output = atColumn(move, image)
  return layer.output
}

function placeLayers(
  base: number,
  overlay: number,
  redraw: boolean,
  elapsed: number,
  mode: 'help' | 'inline',
) {
  const tracks = particleCrops(sprites, elapsed + (sprites.loopStartMs ?? 0))
  const { height, left, top, width } =
    tracks?.shield ?? spriteCrop(sprites, base)
  const cols = (headerImageColumns * width) / sprites.width
  // Only interactive help can handle an error reply on redraw.
  const quiet = mode === 'help' && redraw ? 1 : 2
  let output = `\x1b_Ga=p,i=${sheetId},p=1,x=${left},y=${top},w=${width},h=${height},c=${cols},C=1,q=${quiet};\x1b\\`
  if (overlay >= 0 || (redraw && sprites.loopFrame)) {
    const light = spriteCrop(sprites, Math.max(0, overlay))
    const cell = sprites.width / headerImageColumns
    const move = light.offset / cell
    const placement = `\x1b_Ga=p,i=${sheetId},p=3,x=${light.left},y=${light.top},w=${light.width},h=${height},c=${light.width / cell},z=1,C=1,q=2;\x1b\\`
    output += atColumn(move, placement)
  }
  if (sprites.light.shield && (overlay >= 0 || redraw)) {
    output += liveLight(tracks?.shield.index ?? base, overlay, 'shield')
  }
  if (sprites.light.word && (overlay >= 0 || redraw)) {
    output += liveLight(tracks?.word.index ?? base, overlay, 'word')
  }
  if ((tracks || redraw) && width < sprites.width) {
    output += `\x1b[${cols}C\x1b_Ga=p,i=${sheetId},p=2,x=${tracks?.word.left ?? width},y=${tracks?.word.top ?? 0},w=${sprites.width - width},h=${height},c=${headerImageColumns - cols},C=1,q=2;\x1b\\`
  }
  return output
}

// Only accept single-cell header text so image placement and mouse offsets agree.
function isHeaderText(line: string) {
  return /^[ -~│·]+$/u.test(line)
}

export function supportsInlineHeader(
  details: HeaderDetails,
  env = process.env,
): boolean {
  const { stderr } = process
  const [major = 0, minor = 0] = (env['TERM_PROGRAM_VERSION'] ?? '')
    .split('.')
    .map(Number)
  return (
    env['TERM_PROGRAM'] === 'iTerm.app' &&
    (major > 3 || (major === 3 && minor >= 7)) &&
    supportsHeaderColor(env) &&
    !env['TMUX'] &&
    !env['STY'] &&
    stderr.rows >= imageRows + 2 &&
    details.length <= imageRows &&
    details.every(detail => {
      const plain = stripVTControlCharacters(detail)
      return (
        isHeaderText(plain) &&
        plain.length + inlineDetailColumn < stderr.columns
      )
    })
  )
}

export function renderTerminalHeader(
  details: HeaderDetails,
  mode: HeaderMode = 'static',
  env = process.env,
): string {
  if (mode === 'help' || !supportsInlineHeader(details, env)) {
    return formatTextHeader(details, supportsHeaderColor(env))
  }

  const lines = details.map(detail => inlinePadding + detail)
  while (lines.length < imageRows) {
    lines.push(inlinePadding)
  }
  const text = lines.join('\n')
  return text + repaintInlineImage(imageRows - 1, true)
}

function releaseInlineImages(keepId?: number): string {
  releaseLight('shield')
  releaseLight('word')
  let output = ''
  for (const id of uploadedImageIds) {
    if (id !== keepId) {
      output += deleteInlineImage(id, true)
      uploadedImageIds.delete(id)
    }
  }
  if (keepId !== placedImage) {
    placedImage = undefined
  }
  return output
}

export function clearTerminalHeaderImage(): void {
  if (uploadedImageIds.size) {
    process.stderr.write(releaseInlineImages())
  }
}

function uploadSheet(fps: number) {
  return uploadInlineImage(sheetId, '', sheetForRate(fps).toString('base64'))
}

function uploadInlineImage(id: number, placement: string, png: string): string {
  const action = placement ? 'T' : 't'
  const command = `\x1b_Ga=${action},f=100,t=d,i=${id},${frameSize},${placement}`
  return transmit(id, command, png)
}

function transmit(id: number, command: string, png: string) {
  uploadedImageIds.add(id)
  return directImage(command, png)
}

function placeStill(placementId: number): string {
  const placement = `p=${placementId},c=${headerImageColumns},C=1,`
  return uploadedImageIds.has(stillId)
    ? `\x1b_Ga=p,i=${stillId},${placement}q=2;\x1b\\`
    : uploadInlineImage(stillId, placement, sprites.dots)
}

function repaintInlineImage(rowsUp: number, initial = false): string {
  const reset = initial ? releaseInlineImages() : ''
  const display = placeStill(stillId)
  const remove =
    placedImage === sheetId ? deleteInlineImage(sheetId, false) : ''
  placedImage = stillId
  return `\x1b[?2026h${repaintMark(`${reset}\x1b[1C${display}`, rowsUp)}${remove}\x1b[?2026l`
}

function repaintMark(art: string, rowsUp = headerHeight + 1) {
  return `\x1b7\r\x1b[${rowsUp}A${art}\x1b8`
}

function textFrameIndex(phase: number) {
  return phase < gleamDuration ? Math.floor(phase / 65) : restingFrame
}

function textMark(position?: number) {
  return headerRows
    .map((_row, i) => headerRow(i, true, position))
    .join('\x1b[1B\r')
}

function countBannerRows(header: string) {
  if (header.includes(graphicsStart)) {
    return imageRows
  }
  return headerHeight + header.split('\n' + textPadding).length - 1
}

// A spinner adds a blank status line below the banner. Help animates in place
// before printing any text below it.
export function trackWorkingHeader(
  header: string,
  help?: { text: string; rows: number },
) {
  const once = help !== undefined
  const { env, stderr, stdout } = process
  const { columns, rows } = stderr
  const graphic = header.includes(graphicsStart)
  const bannerRows = countBannerRows(header)
  const [banner] = header.split('\x1b7', 1)
  const lines = stripVTControlCharacters(banner!).split('\n')
  if (
    !stderr.isTTY ||
    !stdout.isTTY ||
    !supportsHeaderColor(env) ||
    env['NO_MOTION'] ||
    lines.length !== bannerRows ||
    rows < bannerRows + 2 ||
    lines.some(
      (line, row) =>
        !(graphic
          ? line.startsWith(inlinePadding) && isHeaderText(line)
          : row >= headerHeight
            ? line.startsWith(textPadding) && isHeaderText(line)
            : line.startsWith(headerRows[row]! + ' ') &&
              isHeaderText(
                Array.from(line)
                  .slice(headerTextColumns + 1)
                  .join(''),
              )) || Array.from(line).length >= columns,
    )
  ) {
    return undefined
  }
  let playback = frameSchedule(sprites, 60)
  // Start at 60 Hz, but keep every tile if the probe is still pending at
  // upload time. A late 120 Hz result can then use the same image ID.
  let uploadRate = canProbeDisplay(env) ? headerFps : 60
  async function selectRate() {
    uploadRate = await detectTerminalFps(false, env)
    if (uploadRate !== 60) {
      playback = frameSchedule(sprites, uploadRate)
    }
  }
  let probing = uploadRate === 60
  let pending: ReturnType<typeof shareImage>
  function releasePending() {
    const consumed = pending?.release()
    pending = undefined
    return consumed
  }
  const delay = once ? 0 : 600
  const rowsUp = bannerRows + (help?.rows ?? 1)
  if (help) {
    stdout.write(help.text)
  }
  const stdoutBytes = stdout.bytesWritten
  let stderrBytes = stderr.bytesWritten
  let lastOverlay = restingFrame
  let lastFrame = restingFrame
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
    interval: graphic ? 1000 / headerFps : undefined,
    visible,
    render(text: string, elapsed: number) {
      if (!visible() || /[^ -~]/u.test(text) || text.length >= columns) {
        if (graphic) {
          releasePending()
          write(releaseInlineImages(placedImage))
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
        if (!probing && time >= -160) {
          probing = true
          void selectRate()
        }
        const { frameEnds, source } = playback
        const phase = time % graphicCycle
        // Decode the sheet shortly before it replaces the resting image.
        if (
          !uploadedImageIds.has(sheetId) &&
          frameEnds.length &&
          (time >= 0 || (graphicDuration > 0 && time >= -160))
        ) {
          // Use the preload window to hand off the sheet without reading
          // stdin. A missed preload goes straight to the reliable stream.
          if (time < 0 && supportsLocalImages(env)) {
            pending = shareImage(sheetForRate(uploadRate))
          }
          if (pending) {
            uploadedImageIds.add(sheetId)
            output += localImage(sheetId, pending.name, 's', true)
          } else {
            output += uploadSheet(uploadRate)
          }
        }
        if (time >= 0 && frameEnds.length) {
          if (pending && !releasePending()) {
            output += uploadSheet(uploadRate)
          }
          const tick = headerLayers(frameEnds, playback.loopFrame, time, phase)
          const base = source(tick.base)
          const overlay = source(tick.overlay)
          const redraw =
            placedImage !== sheetId || (overlay < 0 && lastOverlay >= 0)
          if (redraw || base !== lastFrame || overlay !== lastOverlay) {
            const layers = placeLayers(base, overlay, redraw, time, 'inline')
            const remove =
              placedImage === stillId ? deleteInlineImage(stillId, false) : ''
            output += `\x1b[?2026h${repaintMark('\x1b[1C' + layers, rowsUp)}${remove}\x1b[?2026l`
            placedImage = sheetId
            lastFrame = base
            lastOverlay = overlay
          }
        }
      } else if (time >= 0) {
        const phase = time % gleamInterval
        const frame = textFrameIndex(phase)
        if (frame !== lastFrame) {
          output += repaintMark(textMark(gleamPosition(phase)), rowsUp)
          lastFrame = frame
        }
      }
      if (output) {
        write(output)
      }
      return true
    },
    stop() {
      releasePending()
      if (
        (graphic ? placedImage === sheetId : lastFrame !== restingFrame) &&
        visible()
      ) {
        write(
          graphic
            ? repaintInlineImage(rowsUp)
            : repaintMark(textMark(), rowsUp),
        )
      }
      if (graphic) {
        const unused = releaseInlineImages(placedImage)
        if (unused) {
          write(unused)
        }
      }
      lastFrame = restingFrame
      lastText = undefined
    },
  }
}

export function getHelpPreview(
  help: string,
  bannerRows: number = headerHeight,
) {
  const { columns, rows } = process.stderr
  const lines = help.split('\n')
  const maxRows = Math.min(lines.length, rows - bannerRows - 1)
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
  const preview = getHelpPreview(help, countBannerRows(banner))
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

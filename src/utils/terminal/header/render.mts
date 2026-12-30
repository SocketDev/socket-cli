import { closeSync, openSync, readFileSync, readSync } from 'node:fs'
import { brotliDecompressSync, constants, deflateSync } from 'node:zlib'

import {
  createHeaderPlayback,
  frameSchedule,
  headerCrops,
  headerFps,
  headerImageColumns,
  headerInkColumns,
  headerLogoGap,
  headerTiming,
  sheetPatch,
  spriteCrop,
} from './art.mts'
import {
  blockSweepMs,
  createBlockFrame,
  encodeBlockCells,
  fitBlockGap,
  headerRow,
  headerRows,
  headerTextColumns,
  logoGleamColors,
} from './block-logo.mts'
import { canProbeDisplay, detectTerminalFps } from './cadence.mts'
import { createMaskReader, lightStrip, paintStrip } from './light.mts'
import { overrideLabel } from './metadata.mts'
import {
  type HighlightEntry,
  highlightKey,
  readHighlights,
  sheetUrl,
} from './sheet.mts'
import sprites from './sprites.generated.json' with { type: 'json' }
import { sanitizeTerminalText, stripAnsi } from '../../strings.mts'
import { helpCornerKey } from '../help/palette.mts'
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
const inlineDetailColumn = headerImageColumns + headerLogoGap
const textPadding = ' '.repeat(headerTextColumns + 1)
const inlinePadding = ' '.repeat(inlineDetailColumn)
const {
  cycleMs: graphicCycle,
  duration: graphicDuration,
  replayLights,
} = headerTiming(sprites)
const graphicsStart = '\x1b_Ga=T,'
// iTerm2 uses s/v for the aspect ratio of width-only PNG placements.
const frameSize = `s=${sprites.width},v=${sprites.height}`
const stillId = process.pid * 128
const sheetId = stillId + 1
const placeSheet = '\x1b_Ga=p,i=' + sheetId + ',p='
// The shield uses the same dimensions on every tick of the particle loop.
const loopColumns = (headerImageColumns * sprites.loopWidth) / sprites.width
const loopSize = `w=${sprites.loopWidth},h=${sprites.height},c=${loopColumns},C=1,q=`
const uploadedImageIds = new Set<number>()
let placedImage: number | undefined

export function supportsHeaderColor(env = process.env): boolean {
  return !('NO_COLOR' in env) && Boolean(process.stderr.hasColors?.(1 << 24))
}

function formatTextHeader(details: HeaderDetails, color: boolean): string {
  const lines = Array.from(
    { length: Math.max(headerHeight, details.length) },
    (_, row) => details[row] ?? '',
  )
  const width = Math.max(...lines.map(line => stripAnsi(line).length))
  const gap = ' '.repeat(fitBlockGap((process.stderr.columns ?? 0) - 1, width))
  const blank = ' '.repeat(headerTextColumns)
  return lines
    .map((detail, row) => {
      const prefix = row < headerHeight ? headerRow(row, color) : blank
      return prefix + gap + detail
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
    const item =
      label +
      warning(sanitizeTerminalText(names[i]!)) +
      (i + 1 < names.length ? ',' : '')
    const next = lines.at(-1)! + (i === 0 ? ` ${divider} ` : ' ') + item
    if (stripAnsi(next).length > width) {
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
  const encoded = corners[helpCornerKey(fill, border)]
  if (typeof encoded !== 'string') {
    return undefined
  }
  const corner = Buffer.from(encoded, 'base64')
  if (corner.length !== 6 * 6 * 4) {
    return undefined
  }
  const width = Math.min(columns, 512) * 10
  const height = (lines + 2) * barCellHeight
  const pixels = Buffer.alloc(width * height * 4)
  const inset = barCellHeight / 2
  for (let y = inset; y < height - inset; y++) {
    const cy = Math.min(y - inset, height - inset - 1 - y, 5)
    // OpenTUI paints the text cells. Only their outer edge needs the image.
    const middle = y >= barCellHeight && y < height - barCellHeight
    const count = middle ? 1 : Math.min(5, width / 2)
    if (!middle && width > 10) {
      const start = (cy * 6 + 5) * 4
      pixels.fill(
        corner.subarray(start, start + 4),
        (y * width + 5) * 4,
        ((y + 1) * width - 5) * 4,
      )
    }
    for (let x = 0; x < count; x++) {
      const rgba = corner.readUInt32BE((cy * 6 + x) * 4)
      pixels.writeUInt32BE(rgba, (y * width + x) * 4)
      pixels.writeUInt32BE(rgba, (y * width + width - x - 1) * 4)
    }
  }
  return { width, height, pixels }
}

// A placement moves with the scrollbox. Reuse its uploaded pixels until
// the palette or column count changes, independently of the logo clock.
function helpBar(index: number, missingRows: Set<string>) {
  // Keep two image IDs per bar so moving back to a shorter command only
  // moves a placement. The sheet and its two light strips occupy IDs 0–2.
  const first = sheetId + 3 + index * 2
  type Bar = {
    id: number
    key: string
    data: string
    width: number
    height: number
  }
  let cached: Bar | undefined
  let previous: Bar | undefined
  let last = ''
  let placed = first
  function hide(repaint: boolean) {
    if (repaint) {
      cached = undefined
    }
    if (!last) {
      return ''
    }
    last = ''
    return deleteInlineImage(placed, false)
  }
  return (
    x: number,
    y: number,
    columns: number,
    fill?: string,
    border?: string,
    repaint = false,
    view?: { lines: number; offset: number; rows: number },
  ) => {
    if (repaint) {
      // A screen clear may have evicted the hidden image too.
      previous = undefined
    }
    if (columns <= 0) {
      return hide(repaint)
    }
    const { lines, offset, rows } = view ?? { lines: 1, offset: 0, rows: 3 }
    const key = `${columns}:${lines}:${fill}:${border}`
    const placement = `${key}:${x}:${y}:${offset}:${rows}`
    if (!repaint && last === placement && uploadedImageIds.has(placed)) {
      return ''
    }
    if (previous?.key === key) {
      const match = previous
      previous = cached
      cached = match
    } else if (!cached || cached.key !== key) {
      const image = helpBarPixels(columns, fill, border, lines)
      if (!image) {
        missingRows.add(helpCornerKey(fill, border))
        // OpenTUI still paints the text and fill. Remove any old outline.
        return hide(repaint)
      }
      previous = repaint ? undefined : cached
      repaint = true
      const { height, pixels, width } = image
      // Fit three RGBA scanlines in the history to match repeating edges.
      const windowBits = Math.max(
        13,
        Math.min(15, Math.ceil(Math.log2(width * 4 * 3))),
      )
      const data = deflateSync(pixels, { ...compression, windowBits }).toString(
        'base64',
      )
      const id = previous?.id === first ? first + 1 : first
      cached = { id, key, data, width, height }
    }
    const { id } = cached
    const remove = last && placed !== id ? deleteInlineImage(placed, false) : ''
    placed = id
    last = placement
    const crop =
      rows < lines + 2
        ? `y=${offset * barCellHeight},h=${rows * barCellHeight},`
        : ''
    const params = `i=${id},p=1,${crop}c=${columns},r=${rows},z=-1,C=1,`
    let image
    if (repaint || !uploadedImageIds.has(id)) {
      const { data, height, width } = cached
      image = transmit(
        id,
        `\x1b_Ga=T,f=32,o=z,t=d,s=${width},v=${height},${params}`,
        data,
      )
    } else {
      image = `\x1b_Ga=p,${params}q=2;\x1b\\`
    }
    return `${remove}\x1b7\x1b[${y + 1};${x + 1}H${image}\x1b8`
  }
}

// Only open the PNG when uploading. Plain commands and still headers
// never need to read, parse or decode the animation.
export function sheetForRate(fps: number) {
  const patch = sheetPatch(sprites.crops, fps)
  if (!patch) {
    return readFileSync(sheetUrl)
  }
  // Both boundaries are whole Base64 groups. Read only the compressed
  // rows that survive the crop directly into the final transfer buffer.
  const { end, prefix, suffix } = patch
  const offset = (end / 4) * 3
  const tail = Buffer.from(suffix, 'base64')
  const png = Buffer.allocUnsafe(offset + tail.length)
  let start = png.write(prefix, 'base64')
  const fd = openSync(sheetUrl, 'r')
  try {
    while (start < offset) {
      const count = readSync(fd, png, start, offset - start, start)
      if (!count) {
        throw new Error('Incomplete header image. Rebuild the header sprites.')
      }
      start += count
    }
  } finally {
    closeSync(fd)
  }
  png.set(tail, offset)
  return png
}

export function getHelpLogo(fps = headerFps) {
  const missingRows = new Set<string>()
  const transport: LightTransport = {}
  let schedule = frameSchedule(sprites, fps)
  return {
    // Keep resize retries on the same sheet as the animation. Independent
    // particle clocks can seek off the sampled timeline, so keep all tiles.
    setRate(rate: number) {
      schedule = frameSchedule(sprites, rate)
      fps = rate
    },
    missingRows,
    selection: helpBar(0, missingRows),
    hover: helpBar(1, missingRows),
    commandFocus: helpBar(2, missingRows),
    commandHover: helpBar(3, missingRows),
    commandOpen: helpBar(4, missingRows),
    dots: sprites.dots,
    get frameEnds() {
      return schedule.frameEnds
    },
    loopStartMs: sprites.loopStartMs,
    sweepMs: graphicDuration,
    cycleMs: graphicCycle,
    get loopFrame() {
      return schedule.loopFrame
    },
    preview: (x: number, y: number) =>
      `\x1b7\x1b[${y + 1};${x + 1}H` + placeStill(1) + '\x1b8',
    sheetId,
    get sheet() {
      return sheetForRate(fps)
    },
    useSharedLights(share: typeof shareImage) {
      transport.share = share
    },
    prepareLights: () => prepareLights(transport, fps),
    upload(sheet: Buffer = sheetForRate(fps)) {
      delete transport.share
      return uploadSheet(sheet)
    },
    markLocalUploaded() {
      uploadedImageIds.add(sheetId)
    },
    uploadLocal(name: string, medium: 's' | 't') {
      return localImage(sheetId, name, medium)
    },
    hide() {
      // Lowercase d=i removes placements but keeps the sprite sheet.
      return (
        releaseInlineImages(sheetId, replayLights) +
        deleteInlineImage(sheetId, false)
      )
    },
    discardMissingLights(sequence: string) {
      if (
        !sequence.startsWith(`\x1b_Gi=${openingId},p=1;ENOENT:`) &&
        !sequence.startsWith(`\x1b_Gi=${openingId},p=2;ENOENT:`)
      ) {
        return false
      }
      // The terminal evicted this image. Paint live on the next frame.
      releaseOpening()
      return true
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
        transport,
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
const compression = { level: 4, memLevel: 7, chunkSize: 8192 }
// A direct command fits 3,072 compressed bytes before Base64 expansion.
// Use a deeper search for the moving strips to avoid splitting more frames.
const lightCompression = {
  ...compression,
  level: 6,
  windowBits: 14,
  strategy: constants.Z_FILTERED,
}

// Keep one block per part. The final sweep block can be short.
function maskReader(blocks: readonly string[]) {
  const { frameCount, framesPerBlock } = sprites.masks
  return createMaskReader(
    framesPerBlock,
    frameCount,
    (block, maxOutputLength) =>
      brotliDecompressSync(Buffer.from(blocks[block]!, 'base64'), {
        maxOutputLength,
      }),
  )
}

type LightTransport = {
  gleamVisible?: boolean
  share?: typeof shareImage
}

type LightLayer = {
  pending: Array<() => boolean>
  mask: ReturnType<typeof maskReader>
  base: number
  overlay: number
  move: number
  columns: number
}
const layers: Partial<Record<'shield' | 'word', LightLayer>> = {}

// The particle loop can run indefinitely after a single sweep. Drop the
// decoded mask and scratch pixels as soon as the last highlight leaves.
function releaseLight(part: 'shield' | 'word') {
  for (const release of layers[part]?.pending ?? []) {
    release()
  }
  delete layers[part]
  if (lightPixels.length && !layers.shield && !layers.word) {
    lightPixels = new Uint8Array(0)
  }
}

function atColumn(column: number, image: string, restore = true) {
  if (!column) {
    return image
  }
  return `\x1b[${column}C${image}` + (restore ? `\x1b[${column}D` : '')
}

// IDs 3–12 after the sheet belong to the five two-size menu bars.
const openingId = sheetId + 13
const pickupFrames = 4
let opening:
  | {
      index: Record<string, number>
      width: number
      shield: boolean
      word: boolean
      release?: () => boolean
      grace: number
    }
  | undefined

function releaseOpening() {
  opening?.release?.()
  opening = undefined
  return uploadedImageIds.delete(openingId)
    ? deleteInlineImage(openingId, true)
    : ''
}

// Send the selected strips together before starting the clock. Retain only
// their positions. A cache miss still paints the exact live frame.
function prepareLights(transport: LightTransport, fps: number) {
  const entries: Record<number, HighlightEntry> = sprites.opening
  if (opening) {
    return ''
  }
  const entry =
    entries[fps] ??
    Object.values(entries).find(item => item.rates?.includes(fps))
  const cache = readHighlights(entry)
  if (!cache) {
    return ''
  }
  const { data, height, index, width } = cache
  const shared = transport.share?.(data)
  if (transport.share && !shared) {
    delete transport.share
    return ''
  }
  opening = {
    index,
    width,
    shield: false,
    word: false,
    grace: pickupFrames,
    ...(shared && { release: shared.release }),
  }
  return transmitLight(
    openingId,
    't',
    `i=${openingId},s=${width},v=${height},`,
    data,
    shared,
  )
}

function transmitLight(
  id: number,
  action: 't' | 'T',
  params: string,
  data: Buffer,
  shared: ReturnType<typeof shareImage>,
) {
  const command = `\x1b_Ga=${action},f=32,o=z,t=`
  if (shared) {
    uploadedImageIds.add(id)
    const name = Buffer.from(shared.name).toString('base64')
    return `${command}s,S=${data.length},${params}q=2;${name}\x1b\\`
  }
  return transmit(id, `${command}d,${params}`, data.toString('base64'))
}

// Kitty defaults both source coordinates to zero on each placement.
export function cropOrigin(x: number, y: number) {
  return (x ? `x=${x},` : '') + (y ? `y=${y},` : '')
}

function placeLight(
  base: number,
  overlay: number,
  part: 'shield' | 'word',
  transport: LightTransport,
  mode: 'help' | 'inline',
  restore: boolean,
) {
  if (!opening) {
    return liveLight(base, overlay, part, transport)
  }
  const tile = opening.index[highlightKey(part, base, overlay)]
  const placement = part === 'shield' ? 1 : 2
  const { height } = sprites
  const position = sprites.light.positions[overlay]
  const strip =
    tile !== undefined && tile >= 0 && position !== undefined
      ? lightStrip(position, part, sprites.width, sprites.height, sprites.light)
      : undefined
  if (strip && tile !== undefined) {
    const id = sheetId + placement
    if (layers[part]) {
      releaseLight(part)
    }
    const clear = uploadedImageIds.delete(id) ? deleteInlineImage(id, true) : ''
    // Check the first placement after a gap. Inline commands own stdin.
    const quiet = mode === 'help' && !opening[part] ? 1 : 2
    opening[part] = true
    const cell = sprites.width / headerImageColumns
    return (
      clear +
      atColumn(
        strip.left / cell,
        `\x1b_Ga=p,i=${openingId},p=${placement},${cropOrigin(tile % opening.width, Math.floor(tile / opening.width))}w=${strip.width},h=${height},c=${strip.width / cell},z=2,C=1,q=${quiet};\x1b\\`,
        restore,
      )
    )
  }
  // Clear only this part when switching to a live strip or crossing a gap.
  const clear = opening[part]
    ? `\x1b_Ga=d,d=i,i=${openingId},p=${placement},q=2;\x1b\\`
    : ''
  opening[part] = false
  return clear + liveLight(base, tile === -1 ? -1 : overlay, part, transport)
}

// Only the illuminated strip changes at runtime. iTerm accepts zlib RGBA
// directly, so a moving dot needs no PNG re-encoding or full atlas upload.
function liveLight(
  base: number,
  overlay: number,
  part: 'shield' | 'word',
  transport: LightTransport,
) {
  const id = sheetId + (part === 'shield' ? 1 : 2)
  // Reposition the existing strip if a menu paint falls between ticks.
  // Hiding or clearing the logo invalidates its image ID.
  let layer = layers[part]
  if (
    layer?.base === base &&
    layer.overlay === overlay &&
    uploadedImageIds.has(id)
  ) {
    return atColumn(
      layer.move,
      `\x1b_Ga=p,i=${id},p=1,c=${layer.columns},z=2,C=1,q=2;\x1b\\`,
    )
  }
  const position = sprites.light.positions[overlay]
  const strip =
    position === undefined
      ? undefined
      : lightStrip(position, part, sprites.width, sprites.height, sprites.light)
  // A stale light paired with a frame in the pause must clear the
  // placement without reading past the last saved mask.
  const frame = base - sprites.loopFrame
  if (!strip || frame < 0 || frame >= sprites.masks.frameCount) {
    if (layer) {
      releaseLight(part)
    }
    return uploadedImageIds.delete(id) ? deleteInlineImage(id, true) : ''
  }
  if (!layer) {
    layer = {
      mask: maskReader(sprites.masks[part]),
      pending: [],
      base: -1,
      overlay: -1,
      move: 0,
      columns: 0,
    }
    layers[part] = layer
  }
  const mask = layer.mask(frame, strip.stride * sprites.height)
  const bytes = strip.width * sprites.height * 4
  if (lightPixels.length < bytes) {
    lightPixels = new Uint8Array(bytes)
  }
  const pixels = lightPixels.subarray(0, bytes)
  if (!paintStrip(mask, strip, sprites.height, logoGleamColors, pixels)) {
    return uploadedImageIds.delete(id) ? deleteInlineImage(id, true) : ''
  }
  const data = deflateSync(pixels, lightCompression)
  // Leave a few frames for the terminal to open each name. An unclaimed
  // strip or a failed allocation switches this session back to direct writes.
  const oldest =
    layer.pending.length === pickupFrames ? layer.pending.shift() : undefined
  if (oldest && !oldest()) {
    delete transport.share
  }
  const cell = sprites.width / headerImageColumns
  const move = strip.left / cell
  const columns = strip.width / cell
  const params = `i=${id},p=1,s=${strip.width},v=${sprites.height},c=${columns},z=2,C=1,`
  const shared = transport.share?.(data)
  if (shared) {
    layer.pending.push(shared.release)
  } else if (transport.share) {
    delete transport.share
  }
  const image = transmitLight(id, 'T', params, data, shared)
  layer.base = base
  layer.overlay = overlay
  layer.move = move
  layer.columns = columns
  return atColumn(move, image)
}

function placeLayers(
  base: number,
  overlay: number,
  redraw: boolean,
  elapsed: number,
  mode: 'help' | 'inline',
  transport: LightTransport,
) {
  // Independent clocks need fresh light strips after the opening sweep.
  let clear = ''
  if (opening) {
    if (!replayLights && elapsed >= graphicDuration) {
      clear = releaseOpening()
    } else if (opening.release && --opening.grace === 0) {
      const claimed = opening.release()
      delete opening.release
      if (!claimed) {
        delete transport.share
        clear = releaseOpening()
      }
    }
  }
  const { gleam, shield, shieldFrame, word, wordFrame } = headerCrops(
    sprites,
    base,
    overlay,
    elapsed,
  )
  const { height, left, top, width } = shield
  const cols = (headerImageColumns * width) / sprites.width
  // Only interactive help can handle an error reply on redraw.
  const quiet = mode === 'help' && redraw ? 1 : 2
  const size =
    width === sprites.loopWidth
      ? loopSize
      : `w=${width},h=${height},c=${cols},C=1,q=`
  let output =
    clear + `${placeSheet}1,x=${left},y=${top},${size}${quiet};\x1b\\`
  // The frame restores the cursor. Only return to the origin if a later
  // layer still needs to be positioned relative to it.
  const drawWord = (word || redraw) && width < sprites.width
  let tail = ''
  if (sprites.light.shield && (overlay >= 0 || redraw)) {
    tail += placeLight(
      shieldFrame,
      overlay,
      'shield',
      transport,
      mode,
      sprites.light.word || drawWord,
    )
  }
  if (sprites.light.word && (overlay >= 0 || redraw)) {
    tail += placeLight(wordFrame, overlay, 'word', transport, mode, drawWord)
  }
  if (drawWord) {
    tail += `\x1b[${cols}C${placeSheet}2,${cropOrigin(word?.left ?? width, word?.top ?? 0)}w=${sprites.width - width},h=${height},c=${headerImageColumns - cols},C=1,q=2;\x1b\\`
  }
  // While only the live dots are lit the baked sweep can be transparent.
  // Place a blank tile once to erase a previous sweep, even after a stall.
  if (gleam || transport.gleamVisible) {
    transport.gleamVisible = Boolean(gleam)
    const light = gleam ?? spriteCrop(sprites, Math.max(0, overlay))
    const cell = sprites.width / headerImageColumns
    const move = light.offset / cell
    const placement = `${placeSheet}3,${cropOrigin(light.left, light.top)}w=${light.width},h=${height},c=${light.width / cell},z=1,C=1,q=2;\x1b\\`
    // Both callers restore the cursor at the end of a frame. Only step
    // back here if another layer still needs the logo origin.
    output += atColumn(move, placement, tail.length > 0)
  }
  return output + tail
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
      const plain = stripAnsi(detail)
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

export function releaseInlineImages(
  keepId?: number,
  keepLights = false,
): string {
  releaseLight('shield')
  releaseLight('word')
  let output = ''
  if (keepLights && opening) {
    // Unplace the highlights for resize, keeping their pixels in iTerm.
    opening.shield = false
    opening.word = false
    output = deleteInlineImage(openingId, false)
  } else {
    output = releaseOpening()
  }
  for (const id of uploadedImageIds) {
    if (id !== keepId && id !== openingId) {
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

function uploadSheet(sheet: Buffer) {
  return uploadInlineImage(sheetId, '', sheet.toString('base64'))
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

// Start each changed row at its first changed cell.
export function inlineBlockUpdate(
  frame: ReturnType<typeof createBlockFrame>,
  rowsUp = headerHeight + 1,
) {
  let output = ''
  let cursor = 0
  for (const [row, { cells, dirty, end, start }] of frame.rows.entries()) {
    if (!end) {
      continue
    }
    if (row > cursor) {
      output += row === cursor + 1 ? '\x1b[E' : `\x1b[${row - cursor}E`
    }
    if (start) {
      output += start === 1 ? '\x1b[C' : `\x1b[${start}C`
    }
    // Reset the foreground just once after the last changed row.
    output += encodeBlockCells(cells, start, end, dirty, false)
    cursor = row
  }
  return output && repaintMark(output + '\x1b[39m', rowsUp)
}

function countBannerRows(header: string) {
  if (header.includes(graphicsStart)) {
    return imageRows
  }
  return headerHeight + header.split('\n' + textPadding).length - 1
}

export function spinInterval(fps: number) {
  return Math.min(80, 1000 / fps)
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
  const lines = stripAnsi(banner!).split('\n')
  if (
    !stderr.isTTY ||
    !stdout.isTTY ||
    !supportsHeaderColor(env) ||
    env['NO_MOTION'] ||
    lines.length !== bannerRows ||
    rows < bannerRows + 2 ||
    lines.some((line, row) => {
      const prefix = graphic
        ? inlinePadding
        : headerRows[row] === undefined
          ? textPadding
          : headerRows[row] + ' '
      const detail = line.slice(prefix.length)
      return (
        !line.startsWith(prefix) ||
        (detail.length > 0 && !isHeaderText(detail)) ||
        Array.from(line).length >= columns
      )
    })
  ) {
    return undefined
  }
  const transport: LightTransport = {}
  let playback = graphic ? frameSchedule(sprites, 60) : undefined
  let fps = 60
  // Start at 60 Hz, but keep every tile if the probe is still pending at
  // upload time. A late 120 Hz result can then use the same image ID.
  let rateKnown = !canProbeDisplay(env)
  let probing = false
  async function selectRate() {
    fps = await detectTerminalFps(false, env)
    rateKnown = true
    if (graphic && fps !== 60) {
      playback = frameSchedule(sprites, fps)
    }
  }
  const preload = graphic && !once && supportsLocalImages(env)
  let pending: { release?: () => boolean; sheet: Buffer } | undefined
  function releasePending() {
    const retry = pending && !pending.release?.() ? pending.sheet : undefined
    pending = undefined
    return retry
  }
  const delay = once ? 0 : 600
  let waiting = !once
  let triedLights = false
  const rowsUp = bannerRows + (help?.rows ?? 1)
  if (help) {
    stdout.write(help.text)
  }
  const stdoutBytes = stdout.bytesWritten
  let stderrBytes = stderr.bytesWritten
  const advanceFrame = createHeaderPlayback()
  let lastFrame = restingFrame
  let lastText: string | undefined
  let blocks: ReturnType<typeof createBlockFrame> | undefined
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
    // While only the status is visible, check for changes at 40 ms intervals.
    get interval() {
      return waiting ? 40 : spinInterval(fps)
    },
    visible,
    stream: stderr,
    render(text: string, elapsed: number) {
      if (!visible() || /[^ -~]/u.test(text) || text.length >= columns) {
        if (graphic) {
          releasePending()
          const unused = releaseInlineImages(placedImage)
          if (unused) {
            write(unused)
          }
        }
        return false
      }
      let output = ''
      if (!once && text !== lastText) {
        output = `\r\x1b[K${text}`
        lastText = text
      }
      const time = elapsed - delay
      waiting = time < -160
      if (!rateKnown && !probing && !waiting) {
        probing = true
        void selectRate()
      }
      if (stderr.writableNeedDrain) {
        // Keep status changes, then catch up to the live clock on the next tick.
        if (output) {
          write(output)
        }
        return true
      }
      if (playback) {
        const { frameEnds, source } = playback
        const phase = time % graphicCycle
        // Decode the sheet shortly before it replaces the resting image.
        if (
          !uploadedImageIds.has(sheetId) &&
          frameEnds.length &&
          !pending &&
          (time >= 0 ||
            (preload && rateKnown && graphicDuration > 0 && !waiting))
        ) {
          // Only shared memory needs a head start. A command can finish
          // before animation starts, so hold direct bytes until first paint.
          const sheet = sheetForRate(rateKnown ? fps : headerFps)
          if (time < 0) {
            const shared = shareImage(sheet)
            pending = { sheet }
            if (shared) {
              pending.release = shared.release
              uploadedImageIds.add(sheetId)
              output += localImage(sheetId, shared.name, 's', true)
            }
          } else {
            output += uploadSheet(sheet)
          }
        }
        if (time >= 0 && frameEnds.length) {
          if (pending) {
            const retry = releasePending()
            if (retry) {
              output += uploadSheet(retry)
            } else {
              transport.share = shareImage
            }
          }
          // A late spinner can miss the first sweep. Wait for the next
          // aligned one and try once, even if the terminal rejects it.
          if (
            !triedLights &&
            rateKnown &&
            (replayLights ? phase : time) < frameEnds[0]!
          ) {
            triedLights = true
            output += prepareLights(transport, fps)
          }
          const tick = advanceFrame(
            playback,
            time,
            phase,
            placedImage !== sheetId,
          )
          if (tick.changed) {
            const layers = placeLayers(
              source(tick.base),
              source(tick.overlay),
              tick.redraw,
              time,
              'inline',
              transport,
            )
            const remove =
              placedImage === stillId ? deleteInlineImage(stillId, false) : ''
            output += `\x1b[?2026h${repaintMark('\x1b[1C' + layers, rowsUp)}${remove}\x1b[?2026l`
            placedImage = sheetId
          }
        }
      } else if (time >= 0) {
        const frame = Math.floor((time * fps) / 1000)
        if (frame !== lastFrame) {
          blocks ??= createBlockFrame()
          if (blocks.update(time)) {
            output += inlineBlockUpdate(blocks, rowsUp)
          }
          lastFrame = frame
        }
      }
      if (output) {
        write(output)
      }
      return true
    },
    stop(ending = '') {
      releasePending()
      let output = ''
      if (graphic) {
        if (placedImage === sheetId && visible()) {
          output = repaintInlineImage(rowsUp)
        }
        output += releaseInlineImages(placedImage)
      } else if (blocks && visible()) {
        const still = headerRows.map((_, row) => headerRow(row, true))
        output = repaintMark(still.join('\x1b[1B\r'), rowsUp)
      }
      if (output || ending) {
        write(output + ending)
      }
      lastFrame = restingFrame
      blocks = undefined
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
    const line = stripAnsi(lines[count]!)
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
    while (
      elapsed <
        (banner.includes(graphicsStart) ? graphicDuration : blockSweepMs) &&
      header.render('', elapsed)
    ) {
      // eslint-disable-next-line no-await-in-loop -- Show each frame in order.
      await new Promise<void>(resolve => setTimeout(resolve, header.interval))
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

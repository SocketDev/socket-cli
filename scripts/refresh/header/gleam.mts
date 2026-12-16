import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brotliCompressSync, constants as zlib } from 'node:zlib'

import { decodePngRgba, encodePng } from '@termless/core'

import { designPath, prepareHeaderArtwork, readLogo } from './artwork.mts'
import { parseDesign } from './design.mts'
import { textMotionSource } from './motion-asset.mts'
import { headerRowsSource } from './text-fallback.mts'
import { animationTiming, mapGleamPhase } from './timing.mts'
import {
  frameSchedule,
  gleamChannel,
  gleamDuration,
  gleamPosition,
  gleamWeight,
  headerColumns,
  headerFps,
  headerImageColumns,
  spriteCrop,
} from '../../../src/utils/terminal/header/art.mts'
import {
  inkMask,
  lightBounds,
} from '../../../src/utils/terminal/header/light.mts'
import { sheetUrl } from '../../../src/utils/terminal/header/sheet.mts'
import { optimizeLosslessPng } from '../../assets/oxipng.mts'
import { writeAssetAtomically } from '../../assets/write.mts'
import { isMainModule } from '../../lib/is-main-module.mts'

import type { Design } from './design.mts'
import type { RgbaImage } from '@termless/core'

const frameMs = 1000 / headerFps

export const headerSources = [
  'scripts/refresh/header/full.generated.png',
  'scripts/refresh/header/pixelated.generated.png',
  'scripts/refresh/header/dotted.generated.png',
] as const
export const headerSprites = 'src/utils/terminal/header/sprites.generated.json'

// Read the ink bounds from the resting image. Its right padding is outside the letters.
function createGleamPainter({ data, height, width }: RgbaImage) {
  const ink: Array<{
    offset: number
    x: number
    opacity: number
    pale: boolean
  }> = []
  let left = width
  let right = 0
  for (let offset = 0; offset < data.length; offset += 4) {
    const r = data[offset]!
    const g = data[offset + 1]!
    const b = data[offset + 2]!
    if (!data[offset + 3]) {
      continue
    }
    const x = (offset / 4) % width
    left = Math.min(left, x)
    right = Math.max(right, x)
    ink.push({
      offset,
      x,
      opacity: (data[offset + 3]! / 255) * Math.min(1, Math.max(r, g, b) / 200),
      pale: Math.max(r, g, b) - Math.min(r, g, b) < 60,
    })
  }

  // Every ink pixel in a column receives the same sweep weight.
  const span = Math.max(1, right - left)
  const columns = Array.from(
    { length: right - left + 1 },
    (_, x) => (x / span) * (headerColumns - 1),
  )
  const paint = (
    elapsed: number,
    enabled = (_column: number) => true,
    light?: RgbaImage,
  ) => {
    const position = gleamPosition(elapsed)
    const weights = columns.map(column => gleamWeight(column, position))
    const pixels = light?.data ?? new Uint8Array(data.length)
    for (const { offset, opacity, pale, x } of ink) {
      const weight = weights[x - left]!
      if (!weight || !enabled(columns[x - left]!)) {
        continue
      }
      // Source-over the sweep onto the bolt light. No base logo pixels
      // belong in this layer, including at the edges of the moving dots.
      const center = Math.max(0, (weight - 0.8) / 0.2)
      const alpha = weight + (1 - weight) * center
      const lit = alpha * opacity
      const behind = (pixels[offset + 3]! / 255) * (1 - lit)
      const total = lit + behind
      for (let channel = 0; channel < 3; channel++) {
        const color = Math.min(
          255,
          gleamChannel(0, channel, weight, pale) / alpha,
        )
        pixels[offset + channel] = Math.round(
          (color * lit + pixels[offset + channel]! * behind) / total,
        )
      }
      pixels[offset + 3] = Math.round(255 * total)
    }
    return { data: pixels, width, height }
  }
  return { paint, left, right }
}

export function gleamFrames(image: RgbaImage) {
  return paintGleamFrames(createGleamPainter(image).paint)
}

function paintGleamFrames(
  paint: ReturnType<typeof createGleamPainter>['paint'],
) {
  return Array.from(
    { length: Math.round(gleamDuration / frameMs) + 1 },
    (_, i) => paint(i * frameMs),
  )
}

interface HeaderMotionSheet {
  frames: RgbaImage[]
  ends: number[]
  loopStartMs: number | null
  periods?: { shield: number; word: number }
}

export async function buildHeaderMotion(
  artwork: Awaited<ReturnType<typeof prepareHeaderArtwork>>,
  design: Design,
  painter = createGleamPainter(decodePngRgba(artwork.images[2])),
): Promise<HeaderMotionSheet | undefined> {
  if (!artwork.animated && design.gleam === undefined) {
    return undefined
  }
  const rates = design.gleam ?? { shield: 1, word: 1 }
  const timing = animationTiming(design, artwork.fields)
  const { base, loopMs, periods, splitColumn, sweepMs: sweep } = timing
  const samples: number[] = []
  const ends: number[] = []
  // Derive each timestamp from its index so fractional milliseconds never drift.
  for (const [duration, count] of [
    [sweep, timing.sweepFrames],
    [loopMs, timing.loopFrames],
  ] as const) {
    const start = ends.at(-1) ?? 0
    for (let i = 0; i < count; i++) {
      samples.push(start + (i * duration) / count)
      ends.push(
        start + (i + 1 === count ? duration : ((i + 1) * duration) / count),
      )
    }
  }
  const frames: RgbaImage[] = []
  const enabled = (column: number) =>
    column < splitColumn
      ? Boolean(rates.shield && !periods.shield)
      : Boolean(rates.word && !periods.word)
  for (let i = 0; i < samples.length; i += 4) {
    // eslint-disable-next-line no-await-in-loop -- Bound the number of simultaneous rasterizations.
    const batch = await Promise.all(
      samples.slice(i, i + 4).map(async time => {
        if (time >= sweep) {
          // The particle clock starts at zero, alongside the opening gleam.
          return decodePngRgba(await artwork.frame(time - sweep))
        }
        const gleamTime = mapGleamPhase(time, timing.sweep, base)
        const light = await artwork.lightFrame(gleamTime)
        return painter.paint(gleamTime, enabled, light && decodePngRgba(light))
      }),
    )
    frames.push(...batch)
  }
  return { frames, ends, periods, loopStartMs: loopMs ? sweep : null }
}

export function buildHeaderSprites(
  dottedPng: Uint8Array,
  motion?: HeaderMotionSheet,
) {
  const dotted = decodePngRgba(dottedPng)
  return {
    ...packHeaderSprites(dotted, motion?.frames ?? gleamFrames(dotted), motion),
    dots: encodePng(dotted),
  }
}

function packHeaderSprites(
  dotted: RgbaImage,
  frames: RgbaImage[],
  motion?: Omit<HeaderMotionSheet, 'frames'>,
) {
  const { height, width } = dotted
  const frameEnds = motion?.ends ?? frames.map((_, i) => (i + 1) * frameMs)
  const loopStartMs = motion?.loopStartMs ?? null
  const loopFrame =
    loopStartMs === null ? frames.length : frameEnds.indexOf(loopStartMs) + 1
  // Fit 100 shield tiles per row. At 28,000 bytes per RGBA row, DEFLATE
  // can still match pixels on the previous row in its 32 KiB window.
  const sheetWidth = Math.max(
    width,
    Math.min(7000, (frames.length + 1) * width),
  )
  // A sweep lights only a few cells. Keep whole cells so Kitty and canvas
  // can place the compact tiles without scaling or shifting any pixels.
  const cell = Number.isInteger(width / headerImageColumns)
    ? width / headerImageColumns
    : width
  const gleamWidths: number[] = []
  const gleamOffsets = frames.slice(0, loopFrame).map(({ data }) => {
    let left = width
    let right = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] || data[i + 1] || data[i + 2] || data[i + 3]) {
        const x = (i / 4) % width
        left = Math.min(left, x)
        right = Math.max(right, x + 1)
      }
    }
    const start = right ? Math.floor(left / cell) * cell : 0
    // A blank tile still clears the previous Kitty placement.
    gleamWidths.push(Math.max(cell, Math.ceil(right / cell) * cell - start))
    return start
  })
  const split = (width * 7) / headerImageColumns
  let loopWidth = width
  if (Number.isInteger(split) && loopFrame < frames.length) {
    const still = Buffer.from(
      dotted.data.buffer,
      dotted.data.byteOffset,
      dotted.data.byteLength,
    )
    const stationary = frames.slice(loopFrame).every(frame => {
      for (let y = 0; y < height; y++) {
        const start = (y * width + split) * 4
        const end = (y + 1) * width * 4
        if (still.compare(frame.data, start, end, start, end) !== 0) {
          return false
        }
      }
      return true
    })
    if (stationary) {
      loopWidth = split
    }
  }
  // Pack the 60 Hz timeline first. Its PNG is a crop of the full sheet,
  // so every playback rate can use the original frame numbers and masks.
  const schedule = frameSchedule({ frameEnds, loopFrame }, 60)
  const sampled = new Set(schedule.frameEnds.map((_, i) => schedule.source(i)))
  const tileStarts = new Array<number>(frames.length)
  let rows = 0
  function pack(first: number, end: number, selected: boolean, x = 0) {
    // Reserve the resting logo once. Keep each tile on one row so the
    // terminal and canvas can both paint it with a single crop.
    for (let i = first; i < end; i++) {
      if (sampled.has(i) !== selected) {
        continue
      }
      const tile = gleamWidths[i] ?? loopWidth
      if (x + tile > sheetWidth) {
        rows++
        x = 0
      }
      tileStarts[i] = rows * sheetWidth + x
      x += tile
    }
    if (x) {
      rows++
    }
  }
  // Start the particle rows on a clean boundary. DEFLATE can then
  // match the same columns across successive scanlines.
  pack(0, loopFrame, true, width)
  pack(loopFrame, frames.length, true)
  const compactHeight = rows * height
  pack(0, loopFrame, false)
  pack(loopFrame, frames.length, false)
  const sheetHeight = rows * height
  const layout = {
    width,
    height,
    sheetWidth,
    sheetHeight,
    gleamWidths,
    gleamOffsets,
    loopWidth,
    tileStarts,
    loopFrame,
  }
  const data = Buffer.alloc(sheetWidth * sheetHeight * 4)
  for (let i = -1; i < frames.length; i++) {
    const pixels = i < 0 ? dotted.data : frames[i]!.data
    const { left, offset, top, width: tile } = spriteCrop(layout, i)
    for (let y = 0; y < height; y++) {
      const start = (y * width + offset) * 4
      data.set(
        pixels.subarray(start, start + tile * 4),
        ((top + y) * sheetWidth + left) * 4,
      )
    }
  }
  return {
    ...layout,
    frameEnds,
    loopStartMs,
    periods: motion?.periods ?? { shield: 0, word: 0 },
    sheet: encodePng({ width: sheetWidth, height: sheetHeight, data }),
    compactPng: encodePng({
      width: sheetWidth,
      height: compactHeight,
      data: data.subarray(0, sheetWidth * compactHeight * 4),
    }),
  }
}

// One full mask, then one bit per pixel. Only pixels that change need
// a run of signed differences. Keep each run together for Brotli.
export function encodeMaskBlock(masks: readonly Uint8Array[]) {
  const first = masks[0]!
  const size = first.length
  const bits = Math.ceil(size / 8)
  const data = Buffer.alloc(size * masks.length + bits)
  data.set(first)
  let end = size + bits
  for (let p = 0; p < size; p++) {
    const start = end
    let changed = false
    let previous = first[p]!
    let previousStep = 0
    for (let i = 1; i < masks.length; i++) {
      const value = masks[i]![p]!
      // A steady fade has a constant step. Store its second difference
      // so those runs become zeros, just like motionless pixels.
      const step = value - previous
      data[end++] = step - previousStep
      previousStep = step
      changed ||= step !== 0
      previous = value
    }
    if (changed) {
      const index = size + (p >> 3)
      data[index] = data[index]! | (1 << (p & 7))
    } else {
      end = start
    }
  }
  return data.subarray(0, end)
}

export async function refreshHeaderGleam(check = false, config?: string) {
  const root = new URL('../../../', import.meta.url)
  const design = parseDesign(await readFile(config ?? designPath, 'utf8'))
  const artwork = await prepareHeaderArtwork(await readLogo(), design)
  const images = artwork.images
  const dotted = decodePngRgba(images[2])
  const painter = createGleamPainter(dotted)
  const motion = await buildHeaderMotion(artwork, design, painter)
  const frames = motion?.frames ?? paintGleamFrames(painter.paint)
  const {
    compactPng: small,
    sheet,
    ...layout
  } = packHeaderSprites(dotted, frames, motion)
  const [packed, still, animation, compactPng] = await Promise.all([
    Promise.all(images.map(image => optimizeLosslessPng(image))),
    optimizeLosslessPng(encodePng(dotted), 'zopfli'),
    optimizeLosslessPng(sheet, 6),
    optimizeLosslessPng(small, 6),
  ])
  const timing = animationTiming(design, artwork.fields)
  const { left, right } = painter
  const positions = layout.frameEnds
    .slice(0, layout.loopFrame)
    .map((_, i) =>
      gleamPosition(
        mapGleamPhase(layout.frameEnds[i - 1] ?? 0, timing.sweep, timing.base),
      ),
    )
  // Nearby frames share most of their ink. Compress them together, keeping
  // each block small enough to seek directly to a mid-loop gleam.
  const framesPerBlock = 75
  const masksFor = (part: 'shield' | 'word') => {
    if (!timing.periods[part] || (design.gleam && !design.gleam[part])) {
      return []
    }
    const { left, width } = lightBounds(part, layout.width)
    const size = width * layout.height
    const masks = Array.from(
      { length: framesPerBlock },
      () => new Uint8Array(size),
    )
    const blocks: string[] = []
    for (
      let first = layout.loopFrame;
      first < frames.length;
      first += framesPerBlock
    ) {
      const count = Math.min(framesPerBlock, frames.length - first)
      for (let i = 0; i < count; i++) {
        const frame = frames[first + i]!
        inkMask(frame.data, frame.width, left, width, frame.height, masks[i]!)
      }
      const compressed = brotliCompressSync(
        encodeMaskBlock(masks.slice(0, count)),
        {
          params: { [zlib.BROTLI_PARAM_QUALITY]: 11 },
        },
      )
      blocks.push(compressed.toString('base64'))
    }
    return blocks
  }
  const masks = {
    framesPerBlock,
    shield: masksFor('shield'),
    word: masksFor('word'),
  }
  const outputs: Array<[URL, Buffer | string]> = headerSources.map(
    (source, i) => [new URL(source, root), packed[i]!],
  )
  // PNG dimensions and checksums differ. Share only the equal base64
  // span after the IDAT header. No PNG parsing is needed at startup.
  const full = animation.toString('base64')
  const short = compactPng.toString('base64')
  const start = Math.ceil((compactPng.indexOf('IDAT') + 4) / 3) * 4
  let end = start
  while (end < short.length && short[end] === full[end]) {
    end++
  }
  // Align the shared range to whole Base64 groups for binary reads.
  end -= end % 4
  const compact = {
    prefix: short.slice(0, start),
    end,
    suffix: short.slice(end),
  }
  outputs.push(
    [sheetUrl, animation],
    [
      new URL('src/utils/terminal/header/fallback.generated.mts', root),
      headerRowsSource(design.textShield, design.blockFallback),
    ],
    [
      new URL('src/utils/terminal/header/text-motion.generated.json', root),
      textMotionSource(
        design,
        artwork,
        await readFile(new URL('dev/designer/header.html', root), 'utf8'),
      ),
    ],
  )
  outputs.push([
    new URL(headerSprites, root),
    JSON.stringify(
      {
        ...layout,
        masks,
        light: {
          left,
          right,
          positions,
          shield: !!masks.shield.length,
          word: !!masks.word.length,
        },
        dots: still.toString('base64'),
        compact,
      },
      null,
      2,
    ) + '\n',
  ])
  if (config) {
    outputs.push([designPath, JSON.stringify(design, null, 2) + '\n'])
  }
  await Promise.all(
    outputs.map(async ([file, bytes]) => {
      const current = await readFile(file).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            throw error
          }
          return undefined
        },
      )
      if (current?.equals(Buffer.from(bytes))) {
        return
      }
      if (check) {
        throw new Error(
          `Stale ${file.pathname}. Run pnpm run snapshots:header-gleam.`,
        )
      }
      await writeAssetAtomically(fileURLToPath(file), bytes)
    }),
  )
}

export async function checkHeaderGleam() {
  await refreshHeaderGleam(true)
}

if (isMainModule(import.meta.url)) {
  const { values } = parseArgs({
    options: { config: { type: 'string' }, check: { type: 'boolean' } },
  })
  await refreshHeaderGleam(values.check, values.config)
}

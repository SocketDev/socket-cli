import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brotliCompressSync, constants as zlib } from 'node:zlib'

import { decodePngRgba, encodePng } from '@termless/core'

import {
  designPath,
  frameViewBox,
  prepareHeaderArtwork,
  readLogo,
} from './artwork.mts'
import { sampleBlockArtwork } from './block-artwork.mts'
import { density, parseDesign } from './design.mts'
import { buildHighlights, playbackRates } from './highlights.mts'
import {
  headerMotionFingerprint,
  headerMotionProfile,
  unicodeBlockMotion,
} from './motion-asset.mts'
import { animationTiming, mapGleamPhase, replayIssue } from './timing.mts'
import {
  type GleamColors,
  canCropSheet,
  frameSchedule,
  gleamChannel,
  gleamDuration,
  gleamPosition,
  gleamWeight,
  headerColumns,
  headerFps,
  headerImageColumns,
  headerInkColumns,
  shieldTileWidth,
  spriteCrop,
} from '../../../src/utils/terminal/header/art.mts'
import {
  gleamShift,
  inkMask,
  lightBounds,
} from '../../../src/utils/terminal/header/light.mts'
import {
  highlightsUrl,
  sheetUrl,
} from '../../../src/utils/terminal/header/sheet.mts'
import { optimizeLosslessPng } from '../../assets/codecs/oxipng.mts'
import { writeAssetAtomically } from '../../assets/codecs/write.mts'
import { isMainModule } from '../../lib/is-main-module.mts'

import type { Design, Field } from './design.mts'
import type { GleamSkew } from '../../../src/utils/terminal/header/light.mts'
import type { RgbaImage } from '@termless/core'

const frameMs = 1000 / headerFps

export const headerSources = [
  'scripts/refresh/header/full.generated.png',
  'scripts/refresh/header/pixelated.generated.png',
  'scripts/refresh/header/dotted.generated.png',
] as const
export const headerSprites = 'src/utils/terminal/header/sprites.generated.json'

// Read the ink bounds from the resting image. Its right padding is outside the letters.
const designerTemplate = new URL(
  '../../../dev/designer/header.html',
  import.meta.url,
)

function readGleamColors() {
  return headerMotionProfile(readFileSync(designerTemplate, 'utf8')).gleamColors
}

export function rasterWordGleam(
  layout: Design['layout'],
  word: Field,
  width: number,
  height: number,
  shear = headerMotionProfile(readFileSync(designerTemplate, 'utf8')).wordShear,
): GleamSkew {
  const [, top, frameWidth, frameHeight] = frameViewBox(layout)
    .split(' ')
    .map(Number)
  const scaleY = height / frameHeight!
  return {
    centerY: (word.y + word.height / (2 * density) - top!) * scaleY,
    shear: (shear * (width / frameWidth!)) / scaleY,
  }
}

function createGleamPainter(
  { data, height, width }: RgbaImage,
  colors: GleamColors = readGleamColors(),
  word?: { left: number; skew: GleamSkew },
) {
  const ink: Array<{
    offset: number
    x: number
    shiftedX: number
    opacity: number
    pale: boolean
  }> = []
  let left = width
  let right = 0
  let minShift = 0
  let maxShift = 0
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
    const shift =
      word && x >= word.left
        ? gleamShift(Math.floor(offset / 4 / width), word.skew)
        : 0
    minShift = Math.min(minShift, shift)
    maxShift = Math.max(maxShift, shift)
    ink.push({
      offset,
      x,
      shiftedX: x + shift,
      opacity: (data[offset + 3]! / 255) * Math.min(1, Math.max(r, g, b) / 200),
      pale: Math.max(r, g, b) - Math.min(r, g, b) < 60,
    })
  }

  // Share the light profile by column after projecting each row onto the sweep.
  const span = Math.max(1, right - left)
  const scale = (headerColumns - 1) / span
  const columns = Array.from(
    { length: right - left + 1 + maxShift - minShift },
    (_, x) => (x + minShift) * scale,
  )
  const paint = (
    elapsed: number,
    enabled = (_column: number) => true,
    light?: RgbaImage,
  ) => {
    const position = gleamPosition(elapsed)
    const weights = columns.map(column => gleamWeight(column, position))
    const pixels = light?.data ?? new Uint8Array(data.length)
    for (const { offset, opacity, pale, shiftedX, x } of ink) {
      const weight = weights[shiftedX - left - minShift]!
      if (!weight || !enabled((x - left) * scale)) {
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
          gleamChannel(0, channel, weight, pale, colors) / alpha,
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

export function gleamFrames(
  image: RgbaImage,
  word?: { left: number; skew: GleamSkew },
) {
  return paintGleamFrames(createGleamPainter(image, undefined, word).paint)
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
  prepared?: ReturnType<typeof createGleamPainter>,
): Promise<HeaderMotionSheet | undefined> {
  if (!artwork.animated && design.gleam === undefined) {
    return undefined
  }
  const painter =
    prepared ??
    (() => {
      const image = decodePngRgba(artwork.images[2])
      return createGleamPainter(image, undefined, {
        left: image.width * artwork.inkSplit,
        skew: rasterWordGleam(
          design.layout,
          artwork.fields.word,
          image.width,
          image.height,
        ),
      })
    })()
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
  const frames = motion?.frames ?? gleamFrames(dotted)
  const layout = packHeaderSprites(dotted, frames, motion)
  return { ...layout, dots: encodePng(frames[layout.loopFrame] ?? dotted) }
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
  // Fit 50 shield tiles per row. This keeps the sheet under iTerm2's
  // 4,096 px Metal limit so it can draw each tile at full resolution.
  const sheetWidth = Math.max(
    width,
    Math.min(3500, (frames.length + 1) * width),
  )
  // A sweep lights only a few cells. Keep whole cells so Kitty and canvas
  // can place the compact tiles without scaling or shifting any pixels.
  const cell = Number.isInteger(width / headerImageColumns)
    ? width / headerImageColumns
    : width
  let firstGleam = loopFrame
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
    if (right && firstGleam === loopFrame) {
      firstGleam = gleamWidths.length
    }
    const start = right ? Math.floor(left / cell) * cell : 0
    // A blank tile still clears the previous Kitty placement.
    gleamWidths.push(Math.max(cell, Math.ceil(right / cell) * cell - start))
    return start
  })
  const split = shieldTileWidth(width)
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
  const sweepHeight = rows * height
  pack(loopFrame, frames.length, false)
  const sheetHeight = rows * height
  const layout = {
    width,
    height,
    sheetWidth,
    sheetHeight,
    firstGleam,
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
  function encodeRows(height: number) {
    return encodePng({
      width: sheetWidth,
      height,
      data: data.subarray(0, sheetWidth * height * 4),
    })
  }
  const periods = motion?.periods ?? { shield: 0, word: 0 }
  // Some slower rates sample different gleam tiles but still use only
  // the first particle rows. Check every source tile once at build time.
  const crops = new Map<number, number[]>()
  if (canCropSheet(periods)) {
    for (let fps = 1; fps < headerFps; fps++) {
      const timeline = frameSchedule({ frameEnds, loopFrame }, fps)
      let required = height
      for (let i = 0; i < timeline.frameEnds.length; i++) {
        const crop = spriteCrop(layout, timeline.source(i))
        required = Math.max(required, crop.top + height)
      }
      const limit = required <= compactHeight ? compactHeight : sweepHeight
      if (required <= limit && limit < sheetHeight) {
        const rates = crops.get(limit) ?? []
        rates.push(fps)
        crops.set(limit, rates)
      }
    }
  }
  return {
    ...layout,
    frameEnds,
    loopStartMs,
    periods,
    sheet: encodeRows(sheetHeight),
    cropped: Array.from(crops, ([size, rates]) => ({
      rates,
      png: encodeRows(size),
    })),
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

function pngPatch(full: string, compactPng: Buffer) {
  // PNG dimensions and checksums differ. Share only the equal base64
  // span after the IDAT header. No PNG parsing is needed at startup.
  const short = compactPng.toString('base64')
  const start = Math.ceil((compactPng.indexOf('IDAT') + 4) / 3) * 4
  let end = start
  while (end < short.length && short[end] === full[end]) {
    end++
  }
  // Align the shared range to whole Base64 groups for binary reads.
  end -= end % 4
  return {
    prefix: short.slice(0, start),
    end,
    suffix: short.slice(end),
  }
}

export async function refreshHeaderGleam(check = false, config?: string) {
  const root = new URL('../../../', import.meta.url)
  const design = parseDesign(await readFile(config ?? designPath, 'utf8'))
  const artwork = await prepareHeaderArtwork(await readLogo(), design)
  const timing = animationTiming(design, artwork.fields)
  const issue = replayIssue(timing, design.gleam)
  if (issue) {
    throw new Error('The CLI logo must replay every five seconds. ' + issue)
  }
  const images = artwork.images
  const dotted = decodePngRgba(images[2])
  const template = await readFile(designerTemplate, 'utf8')
  const blockMotion = unicodeBlockMotion(design, artwork, template)
  const wordSkew = rasterWordGleam(
    design.layout,
    artwork.fields.word,
    dotted.width,
    dotted.height,
    blockMotion.wordShear,
  )
  const painter = createGleamPainter(dotted, blockMotion.gleamColors, {
    left: dotted.width * artwork.inkSplit,
    skew: wordSkew,
  })
  const motion = await buildHeaderMotion(artwork, design, painter)
  const frames = motion?.frames ?? paintGleamFrames(painter.paint)
  const { cropped, sheet, ...layout } = packHeaderSprites(
    dotted,
    frames,
    motion,
  )
  const [packed, still, animation, optimized] = await Promise.all([
    Promise.all(images.map(image => optimizeLosslessPng(image))),
    // Show the first particle frame while loading or when motion is off.
    optimizeLosslessPng(
      encodePng(frames[layout.loopFrame] ?? dotted),
      'zopfli',
    ),
    optimizeLosslessPng(sheet, 6),
    Promise.all(
      cropped.map(async ({ png, rates }) => ({
        rates,
        png: await optimizeLosslessPng(png, 6),
      })),
    ),
  ])
  const { left, right } = painter
  const positions = layout.frameEnds
    .slice(0, layout.loopFrame)
    .map((_, i) =>
      gleamPosition(
        mapGleamPhase(layout.frameEnds[i - 1] ?? 0, timing.sweep, timing.base),
      ),
    )
  // The light always starts with the dots. After the sweep, even a
  // late tick only paints particles. Keep every mask up to that cutoff
  // so an uncached frame rate can still draw its exact highlights.
  const maskFrames = Math.ceil(
    (timing.sweepMs * timing.loopFrames) / timing.loopMs,
  )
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
    for (let first = 0; first < maskFrames; first += framesPerBlock) {
      const count = Math.min(framesPerBlock, maskFrames - first)
      for (let i = 0; i < count; i++) {
        const frame = frames[layout.loopFrame + first + i]!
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
    frameCount: maskFrames,
    framesPerBlock,
    shield: masksFor('shield'),
    word: masksFor('word'),
  }
  const light = {
    left,
    right,
    positions,
    shield: !!masks.shield.length,
    word: !!masks.word.length,
    wordAngleDegrees: blockMotion.wordAngleDegrees,
    wordSkew,
  }
  const { data, opening } = buildHighlights(
    layout,
    frames,
    light,
    blockMotion.gleamColors,
  )
  for (const fps of playbackRates) {
    if (!opening[fps]) {
      throw new Error(
        `Missing cached highlights at ${fps} FPS. Check the strip sizes and cache budget in highlights.mts.`,
      )
    }
  }
  const outputs: Array<[URL, Buffer | string]> = headerSources.map(
    (source, i) => [new URL(source, root), packed[i]!],
  )
  const full = animation.toString('base64')
  const crops = []
  for (const { png, rates } of optimized) {
    const patch = pngPatch(full, png)
    // If compression changes the shared bytes, ship only the full sheet.
    if (patch.prefix.length + patch.suffix.length < png.length / 20) {
      crops.push({ rates, ...patch })
    }
  }
  outputs.push(
    [sheetUrl, animation],
    [highlightsUrl, data],
    [
      new URL('src/utils/terminal/header/unicode-block.generated.json', root),
      JSON.stringify(
        {
          artwork: sampleBlockArtwork(
            dotted,
            decodePngRgba(await artwork.boltMask()),
            artwork.inkSplit,
            design,
          ),
          imagePadding:
            headerImageColumns - headerInkColumns(dotted.width, right),
          motion: blockMotion,
        },
        null,
        2,
      ) + '\n',
    ],
  )
  outputs.push([
    new URL(headerSprites, root),
    JSON.stringify(
      {
        ...layout,
        motionHash: headerMotionFingerprint(blockMotion),
        designHash: createHash('sha256')
          .update(JSON.stringify(design))
          .digest('hex'),
        masks,
        light,
        opening,
        dots: still.toString('base64'),
        crops,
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
  if (values.config && !values.check) {
    // Start a fresh process so the previews read the newly written sprite metadata.
    const editor = fileURLToPath(new URL('editor.mts', import.meta.url))
    const { error, status } = spawnSync(process.execPath, [editor], {
      stdio: 'inherit',
    })
    if (error) {
      throw error
    }
    if (status !== 0) {
      throw new Error('Could not refresh the Designer and command mockups.')
    }
  }
}

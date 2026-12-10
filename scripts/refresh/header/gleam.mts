import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { decodePngRgba, encodePng } from '@termless/core'

import {
  gleamChannel,
  gleamDuration,
  gleamPosition,
  gleamWeight,
  headerColumns,
} from '../../../src/utils/terminal/header/art.mts'
import { optimizeLosslessPng } from '../../assets/oxipng.mts'
import { writeAssetAtomically } from '../../assets/write.mts'
import { isMainModule } from '../../lib/is-main-module.mts'

import type { RgbaImage } from '@termless/core'

const frameMs = 40
const introFrames = 52
const pixelBand = 18
const feather = 4

export const headerSources = [
  'scripts/refresh/header/full.png',
  'scripts/refresh/header/pixelated.png',
  'scripts/refresh/header/dotted.png',
] as const
export const headerSprites = 'src/utils/terminal/header/sprites.generated.json'

// Read the ink bounds from the resting image. Its right padding is outside the wordmark.
export function gleamFrames({ data, height, width }: RgbaImage) {
  const ink = []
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
      opacity: Math.min(1, Math.max(r, g, b) / 200),
      pale: Math.max(r, g, b) - Math.min(r, g, b) < 60,
    })
  }

  // Every ink pixel in a column receives the same sweep weight.
  const span = Math.max(1, right - left)
  const columns = Array.from(
    { length: right - left + 1 },
    (_, x) => (x / span) * (headerColumns - 1),
  )
  const frames: RgbaImage[] = []
  for (let elapsed = 0; elapsed <= gleamDuration; elapsed += frameMs) {
    const position = gleamPosition(elapsed)
    const weights = columns.map(column => gleamWeight(column, position))
    const pixels = data.slice()
    for (const { offset, opacity, pale, x } of ink) {
      const weight = weights[x - left]!
      if (!weight) {
        continue
      }
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[offset + channel]!
        const lit = gleamChannel(value, channel, weight, pale)
        pixels[offset + channel] = Math.round(value + (lit - value) * opacity)
      }
    }
    frames.push({ data: pixels, width, height })
  }
  return frames
}

function wipeFrame(
  full: RgbaImage,
  pixelated: RgbaImage,
  dotted: RgbaImage,
  edge: number,
): Uint8Array {
  const { width } = full
  const data = full.data.slice()
  for (let offset = 0; offset < data.length; offset += 4) {
    const x = (offset / 4) % width
    if (x >= edge) {
      continue
    }
    const distance = edge - x
    if (distance >= pixelBand + feather) {
      data.set(dotted.data.subarray(offset, offset + 4), offset)
      continue
    }
    const entering = distance < feather
    const leaving = distance > pixelBand
    if (!entering && !leaving) {
      data.set(pixelated.data.subarray(offset, offset + 4), offset)
      continue
    }
    const from = entering ? full.data : pixelated.data
    const to = entering ? pixelated.data : dotted.data
    const weight = (entering ? distance : distance - pixelBand) / feather
    const fromAlpha = from[offset + 3]! * (1 - weight)
    const toAlpha = to[offset + 3]! * weight
    const alpha = fromAlpha + toAlpha
    for (let channel = 0; channel < 3; channel += 1) {
      data[offset + channel] = alpha
        ? Math.round(
            (from[offset + channel]! * fromAlpha +
              to[offset + channel]! * toAlpha) /
              alpha,
          )
        : 0
    }
    data[offset + 3] = Math.round(alpha)
  }
  return data
}

export function buildHeaderSprites(
  fullPng: Uint8Array,
  pixelatedPng: Uint8Array,
  dottedPng: Uint8Array,
) {
  const full = decodePngRgba(fullPng)
  const pixelated = decodePngRgba(pixelatedPng)
  const dotted = decodePngRgba(dottedPng)
  const { height, width } = full
  for (const image of [pixelated, dotted]) {
    if (image.width !== width || image.height !== height) {
      throw new Error('Header source images must have the same dimensions.')
    }
  }
  const gleam = gleamFrames(dotted)
  const intro = Array.from({ length: introFrames }, (_, index) => {
    // Hold the first frame briefly before the wipe, and the dots at the end.
    const progress = Math.min(1, Math.max(0, (index - 6) / 39))
    if (!progress) {
      return full.data
    }
    if (progress === 1) {
      return dotted.data
    }
    return wipeFrame(
      full,
      pixelated,
      dotted,
      progress * (width + pixelBand + feather),
    )
  })
  return {
    width,
    height,
    introFrames,
    gleamFrames: gleam.length,
    dots: encodePng(dotted),
    sheet: encodePng({
      width,
      height: height * (introFrames + gleam.length),
      data: Buffer.concat([...intro, ...gleam.map(frame => frame.data)]),
    }),
  }
}

export async function refreshHeaderGleam(check = false) {
  const root = new URL('../../../', import.meta.url)
  const sourcePaths = headerSources.map(source =>
    fileURLToPath(new URL(source, root)),
  )
  const spritesPath = fileURLToPath(new URL(headerSprites, root))
  const sources = await Promise.all(sourcePaths.map(source => readFile(source)))
  const { dots, sheet, ...layout } = buildHeaderSprites(
    sources[0]!,
    sources[1]!,
    sources[2]!,
  )
  const optimized = await Promise.all(
    sources.map(async (source, index) => ({
      path: sourcePaths[index]!,
      png: await optimizeLosslessPng(source),
      size: source.length,
    })),
  )
  const smaller = optimized.filter(({ png, size }) => png.length < size)
  const sprites = {
    ...layout,
    dots: (await optimizeLosslessPng(dots)).toString('base64'),
    sheet: (await optimizeLosslessPng(sheet)).toString('base64'),
  }
  const json = JSON.stringify(sprites, null, 2) + '\n'
  const current = await readFile(spritesPath, 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return undefined
    },
  )
  if (check) {
    if (smaller.length || current !== json) {
      throw new Error(
        'Header PNGs are stale. Run pnpm run snapshots:header-gleam.',
      )
    }
    return
  }
  await Promise.all(
    smaller.map(({ path, png }) => writeAssetAtomically(path, png)),
  )
  if (current !== json) {
    await writeAssetAtomically(spritesPath, json)
  }
}

export async function checkHeaderGleam() {
  await refreshHeaderGleam(true)
}

if (isMainModule(import.meta.url)) {
  await refreshHeaderGleam()
}

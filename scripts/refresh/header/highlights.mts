import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'

import {
  type GleamColors,
  frameSchedule,
  headerFps,
  headerLayers,
  particleCrops,
} from '../../../src/utils/terminal/header/art.mts'
import {
  inkMask,
  lightStrip,
  paintStrip,
} from '../../../src/utils/terminal/header/light.mts'
import {
  type HighlightEntry,
  highlightKey,
} from '../../../src/utils/terminal/header/sheet.mts'

import type { GleamInk } from '../../../src/utils/terminal/header/light.mts'
import type { RgbaImage } from '@termless/core'

type Layout = Parameters<typeof particleCrops>[0]
type Tile = { key: string; width: number; pixels: Uint8Array }

export const playbackRates = [headerFps, 60, 30, 15]

// Sample just inside the frame so rounding cannot pick the previous one.
export function sampleTime(i: number, fps: number) {
  return (1000 * i) / fps + 0.001
}

// Sample the first sweep at the same display rates as the designer.
// Never round a live frame to fit the cache. Different rates can use
// different particle frames for the very same gleam.
export function buildHighlights(
  layout: Layout,
  frames: RgbaImage[],
  light: GleamInk & {
    positions: number[]
    shield: boolean
    word: boolean
  },
  colors: GleamColors,
) {
  const opening: Record<number, HighlightEntry> = {}
  const chunks: Buffer[] = []
  const duration = layout.loopStartMs ?? 0
  const maxBytes = 630_000
  function* strips(fps: number) {
    const schedule = frameSchedule(layout, fps)
    for (let i = 0; i < schedule.loopFrame; i++) {
      const elapsed = sampleTime(i, fps)
      if (elapsed >= duration) {
        break
      }
      const tick = headerLayers(schedule.frameEnds, schedule.loopFrame, elapsed)
      const overlay = schedule.source(tick.overlay)
      const tracks = particleCrops(layout, elapsed + duration)
      for (const part of ['shield', 'word'] as const) {
        const base = tracks?.[part].index ?? schedule.source(tick.base)
        const key = highlightKey(part, base, overlay)
        const position = light.positions[overlay]
        if (!light[part] || position === undefined || base < layout.loopFrame) {
          continue
        }
        const strip = lightStrip(
          position,
          part,
          layout.width,
          layout.height,
          light,
        )
        if (!strip) {
          continue
        }
        yield { base, key, strip }
      }
    }
  }

  let bytes = 0
  for (const fps of new Set([60, ...playbackRates])) {
    const tiles: Tile[] = []
    const index: Record<string, number> = {}
    let stride = 0
    if (bytes >= maxBytes) {
      break
    }
    for (const { base, key, strip } of strips(fps)) {
      if (key in index) {
        continue
      }
      const frame = frames[base]!
      const mask = inkMask(
        frame.data,
        frame.width,
        strip.left - strip.offset,
        strip.stride,
        frame.height,
      )
      const pixels = new Uint8Array(strip.width * frame.height * 4)
      if (!paintStrip(mask, strip, frame.height, colors, pixels)) {
        index[key] = -1
        continue
      }
      stride = Math.max(stride, strip.width)
      index[key] = tiles.length
      tiles.push({ key, width: strip.width, pixels })
    }
    if (!tiles.length || layout.height > 10_000) {
      continue
    }
    // Put strips next to each other at their real widths. Narrow strips
    // share a row instead of leaving a full tile's worth of padding.
    // Keep frames in order so DEFLATE can still match neighboring frames.
    // Three strip widths balance compressed size and padding in the saved
    // art. Widen the rows if Kitty’s height limit needs more room.
    const maxRows = Math.floor(10_000 / layout.height)
    const columns = Math.max(3, Math.ceil(tiles.length / maxRows))
    const width = Math.min(
      stride * columns,
      tiles.reduce((sum, tile) => sum + tile.width, 0),
    )
    let x = 0
    let top = 0
    for (const tile of tiles) {
      if (x + tile.width > width) {
        x = 0
        top += layout.height
      }
      index[tile.key] = top * width + x
      x += tile.width
    }
    const height = top + layout.height
    if (width > 10_000 || width * height * 4 > 4 * 1024 * 1024) {
      continue
    }
    const pixels = Buffer.alloc(width * height * 4)
    for (const tile of tiles) {
      const startPixel = index[tile.key]!
      for (let y = 0; y < layout.height; y++) {
        const start = y * tile.width * 4
        pixels.set(
          tile.pixels.subarray(start, start + tile.width * 4),
          (startPixel + y * width) * 4,
        )
      }
    }
    const encoded = deflateSync(pixels, { level: 9 })
    const keys = Buffer.from(JSON.stringify(index))
    const end = bytes + keys.length + encoded.length
    if (end > maxBytes) {
      continue
    }
    const digest = createHash('sha256')
      .update(keys)
      .update(encoded)
      .digest('hex')
    // Some refresh rates use an exact subset of these strips. Test every
    // frame at build time. Avoid loading a much faster rate for a slow screen.
    const rates: number[] = []
    candidates: for (let rate = Math.ceil(fps * 0.75); rate < fps; rate++) {
      for (const { key } of strips(rate)) {
        if (!(key in index)) {
          continue candidates
        }
      }
      rates.push(rate)
    }
    opening[fps] = {
      ...(rates.length && { rates }),
      start: bytes,
      end,
      width,
      height,
      digest,
      indexBytes: keys.length,
    }
    chunks.push(keys, encoded)
    bytes = end
  }
  return { data: Buffer.concat(chunks), opening }
}

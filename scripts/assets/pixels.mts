import { readFile } from 'node:fs/promises'

import { diff, initBlazediff } from '@blazediff/core-wasm'
import sharp from 'sharp'

import type { Image } from '@blazediff/core-wasm'

const wasm = new URL(
  import.meta.resolve('@blazediff/core-wasm/wasm/blazediff_bg.wasm'),
)
let ready: Promise<void> | undefined

export async function decodePixels(source: Buffer, density?: number) {
  const { data, info } = await sharp(source, {
    failOn: 'error',
    limitInputPixels: 100_000_000,
    ...(density === undefined ? {} : { density }),
  })
    .rotate()
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data }
}

export async function diffPixels(
  before: Image,
  after: Image,
  threshold: number,
) {
  ready ??= readFile(wasm)
    .then(bytes => initBlazediff(Uint8Array.from(bytes)))
    .catch(error => {
      ready = undefined
      throw error
    })
  await ready
  return await diff(before, after, { threshold, antialiasing: false })
}

// Rasterize the vector at each density so 2× exposes details between 1× pixels.
export async function assertSameSvgPixels(
  source: Buffer | string,
  candidate: Buffer | string,
): Promise<void> {
  const before = typeof source === 'string' ? Buffer.from(source) : source
  const after =
    typeof candidate === 'string' ? Buffer.from(candidate) : candidate
  if (before.equals(after)) {
    return
  }
  for (const scale of [1, 2]) {
    // Finish each pair before allocating the next pair of RGBA buffers.
    // eslint-disable-next-line no-await-in-loop
    const [a, b] = await Promise.all([
      decodePixels(before, 72 * scale),
      decodePixels(after, 72 * scale),
    ])
    if (a.width !== b.width || a.height !== b.height) {
      throw new Error(
        `SVG dimensions changed at ${scale}× (${a.width}×${a.height} to ${b.width}×${b.height}).`,
      )
    }
    if (a.data.equals(b.data)) {
      continue
    }
    // BlazeDiff measures visible differences. Exact bytes also catch alpha-only changes.
    // eslint-disable-next-line no-await-in-loop
    const result = await diffPixels(a, b, 0)
    const offset = a.data.findIndex((value, i) => value !== b.data[i])
    const pixel = Math.floor(offset / 4)
    const x = pixel % a.width
    const y = Math.floor(pixel / a.width)
    const count = result.kind === 'compared' ? result.count : 0
    throw new Error(
      `SVG pixels changed at ${scale}×. First RGBA difference at (${x}, ${y}). BlazeDiff counted ${count} differing pixels.`,
    )
  }
}

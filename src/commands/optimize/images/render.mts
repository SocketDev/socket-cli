import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

import { Resvg, initWasm } from '@resvg/resvg-wasm'

export class SvgSizeLimitError extends Error {}

const maxPixels = 16_000_000
const checkScales = [1, 2]
const maxSourcePixels = maxPixels / Math.max(...checkScales) ** 2

let ready: Promise<void> | undefined

export async function loadRenderer() {
  const wasm = import.meta.url.endsWith('.mts')
    ? createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')
    : new URL('resvg.generated.wasm', import.meta.url)
  await initWasm(await readFile(wasm))
}

export function renderSvg(source: Buffer, scale: number) {
  const svg = new Resvg(source, {
    fitTo: { mode: 'zoom', value: scale },
    font: { loadSystemFonts: false },
  })
  try {
    if (svg.width * svg.height * scale ** 2 > maxPixels) {
      throw new SvgSizeLimitError(
        `Kept your SVG. The ${scale}× check would use too much memory. ` +
          `Try a copy with up to ${maxSourcePixels / 1_000_000} million pixels.`,
      )
    }
    const image = svg.render()
    try {
      return { width: image.width, height: image.height, pixels: image.pixels }
    } finally {
      image.free()
    }
  } finally {
    svg.free()
  }
}

export async function loadSvgRenderer() {
  await (ready ??= loadRenderer())
}

export async function assertSvgPixels(source: Buffer, candidate: Buffer) {
  await loadSvgRenderer()
  for (const scale of checkScales) {
    const a = renderSvg(source, scale)
    const b = renderSvg(candidate, scale)
    if (
      a.width !== b.width ||
      a.height !== b.height ||
      Buffer.compare(a.pixels, b.pixels) !== 0
    ) {
      throw new Error(`SVG pixels changed at ${scale}×. Kept the original.`)
    }
  }
}

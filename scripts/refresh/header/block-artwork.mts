import { shieldWordGap, textLogoRows } from './text-fallback.mts'
import {
  type BlockArtwork,
  type BlockCell,
  blockBoltColumns,
  blockShieldColumns,
} from '../../../src/utils/terminal/header/block-grid.mts'

import type { Design } from './design.mts'

// The shield uses six columns of ink and a warm white background
// for the bolt. A raster edge can contain both colors in one pixel.
const shieldColors = [
  0xff00aa, 0xe719c0, 0xd029d5, 0xb837e6, 0xa044f5, 0x8c50ff,
]
const boltColor = 0xf7f3ef
const wordColumn = blockShieldColumns + shieldWordGap

type Raster = { width: number; height: number; data: ArrayLike<number> }
type Sample = [r: number, g: number, b: number, weight: number]

interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}

function samplePart(image: Raster, left: number, right: number, mask?: Raster) {
  const { data, height, width } = image
  const bounds: Bounds = { left: right, right: left, top: height, bottom: 0 }
  const weighted = (x: number, y: number) => {
    const i = (y * width + x) * 4
    const alpha = data[i + 3]! / 255
    const aperture = mask ? mask.data[i + 3]! / 255 : 0
    return alpha * (1 - aperture)
  }
  for (let y = 0; y < height; y++) {
    for (let x = left; x < right; x++) {
      if (weighted(x, y) < 0.08) {
        continue
      }
      bounds.left = Math.min(bounds.left, x)
      bounds.right = Math.max(bounds.right, x + 1)
      bounds.top = Math.min(bounds.top, y)
      bounds.bottom = Math.max(bounds.bottom, y + 1)
    }
  }
  function sum(area: Bounds): Sample {
    const sample: Sample = [0, 0, 0, 0]
    for (let y = area.top; y < area.bottom; y++) {
      for (let x = area.left; x < area.right; x++) {
        addColor(sample, data, (y * width + x) * 4, weighted(x, y))
      }
    }
    return sample
  }
  const average = shade(sum(bounds))
  return (column: number, row: number, columns: number, rows: number) => {
    const w = bounds.right - bounds.left
    const h = bounds.bottom - bounds.top
    const x = (n: number) => bounds.left + Math.round((w * n) / columns)
    const y = (n: number) => bounds.top + Math.round((h * n) / rows)
    return (
      shade(
        sum({
          left: x(column),
          right: x(column + 1),
          top: y(row),
          bottom: y(row + 1),
        }),
      ) ??
      average ??
      0
    )
  }
}

type BlockGeometry = Pick<Design, 'textShield' | 'blockFallback'>

export function blockGeometry(
  design: BlockGeometry,
  color = (_column: number, _row: number, _columns: number, _rows: number) => 0,
): BlockArtwork {
  const glyphs = textLogoRows(design.textShield, design.blockFallback)
  const columns = Array.from(glyphs[0]!).length
  const inkColumns = Math.max(
    wordColumn + 1,
    ...glyphs.map(row => Array.from(row.trimEnd()).length),
  )
  const rows = glyphs.map((line, row) =>
    Array.from(line, (glyph, column): BlockCell => {
      const ink =
        glyph === ' ' && column >= wordColumn
          ? 0
          : color(column, row, inkColumns, glyphs.length)
      const hasBolt = blockBoltColumns[row]?.some(value => value === column)
      return hasBolt ? [glyph, ink, boltColor] : [glyph, ink]
    }),
  )
  return { columns, inkColumns, wordColumn, rows }
}

// Project the image's colors onto the approved glyph grid. Sampling cannot
// move the outline, wordmark, or the background cells that form the bolt.
export function sampleBlockArtwork(
  image: Raster,
  bolt: Raster,
  inkSplit: number,
  design: BlockGeometry & Pick<Design, 'shieldOutline' | 'shieldOutlineColor'>,
): BlockArtwork {
  const split = Math.round(image.width * inkSplit)
  const shieldInk =
    design.shieldOutline && design.shieldOutlineColor
      ? samplePart(image, 0, split, bolt)
      : undefined
  const wordInk = samplePart(image, split, image.width)
  return blockGeometry(design, (column, row, columns, rows) => {
    if (column < blockShieldColumns) {
      return (
        shieldInk?.(column, row, blockShieldColumns, rows) ??
        shieldColors[column]!
      )
    }
    return column < wordColumn
      ? 0
      : wordInk(column - wordColumn, row, columns - wordColumn, rows)
  })
}

function addColor(
  sample: Sample,
  data: ArrayLike<number>,
  offset: number,
  weight: number,
) {
  sample[0] += data[offset]! * weight
  sample[1] += data[offset + 1]! * weight
  sample[2] += data[offset + 2]! * weight
  sample[3] += weight
}

function shade([r, g, b, weight]: Sample) {
  if (weight) {
    return (
      (Math.round(r / weight) << 16) |
      (Math.round(g / weight) << 8) |
      Math.round(b / weight)
    )
  }
  return undefined
}

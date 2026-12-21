import { mixTextColor, particleTint, textMotionColor } from './text-motion.mts'

import type {
  TextMotionLayers,
  TextMotionLighting,
  textMotionFrame,
} from './text-motion.mts'

// Terminal glyphs tile a cell in two columns and either two or three rows.
const quadrants = Array.from(' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█')
const sextants = Array.from({ length: 64 }, (_, mask) => {
  switch (mask) {
    case 0:
      return ' '
    case 21:
      return '▌'
    case 42:
      return '▐'
    case 63:
      return '█'
    default:
      return String.fromCodePoint(
        0x1fb00 + mask - 1 - Number(mask > 21) - Number(mask > 42),
      )
  }
})

export const blockShieldColumns = 6
export const blockBoltColumns = [[2], [1, 2, 3], [2]] as const

export type BlockCell = readonly [glyph: string, ink: number, bolt?: number]
export interface BlockArtwork {
  columns: number
  inkColumns: number
  wordColumn: number
  rows: ReadonlyArray<readonly BlockCell[]>
}

export const blockGlyph = (mask: number, rows: number) =>
  (rows === 3 ? sextants : quadrants)[mask]!

export const blockMask = (glyph: string, rows: number) =>
  (rows === 3 ? sextants : quadrants).indexOf(glyph)

export const blockRgb = (ink: number) => [
  ink >>> 16,
  (ink >>> 8) & 255,
  ink & 255,
]

// Sample each visible sextant or quadrant at its center. A whole character
// can contain six different points along a particle path.
export function blockTiles(
  { inkColumns, rows }: BlockArtwork,
  cellWidth = 2,
  cellHeight = 6,
) {
  const tiles = rows.flatMap((cells, row) =>
    cells.flatMap(([glyph, ink, bolt], column) => {
      const shield = column < blockShieldColumns
      const divisions = shield || blockMask(glyph, 2) < 0 ? 3 : 2
      const mask = blockMask(glyph, divisions)
      const edge = (n: number) =>
        row * cellHeight + Math.round((n * cellHeight) / divisions)
      const points = []
      for (let i = 0; i < divisions * 2; i++) {
        const filled = mask & (1 << i)
        const color = filled ? ink : bolt
        if (color === undefined) {
          continue
        }
        const line = Math.floor(i / 2)
        const kind: 'bolt' | 'shield' | 'word' = !filled
          ? 'bolt'
          : shield
            ? 'shield'
            : 'word'
        points.push({
          row,
          column,
          bit: 1 << i,
          divisions,
          x: (column + (i % 2) / 2) * cellWidth,
          y: edge(line),
          width: cellWidth / 2,
          height: edge(line + 1) - edge(line),
          kind,
          color: blockRgb(color),
        })
      }
      return points
    }),
  )
  const shield = blockTileBounds(tiles.filter(tile => tile.kind !== 'word'))
  const word = blockTileBounds(tiles.filter(tile => tile.kind === 'word'))
  return tiles.map(tile => {
    const x = tile.x + tile.width / 2
    const y = tile.y + tile.height / 2
    const part = tile.kind === 'word' ? word : shield
    return {
      ...tile,
      u: x / (inkColumns * cellWidth),
      v: y / (rows.length * cellHeight) - 0.5,
      driftX: (2 * (x - part.left)) / part.width - 1,
      driftY: (2 * (y - part.top)) / part.height - 1,
    }
  })
}

export function blockTileBounds(
  tiles: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
) {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const tile of tiles) {
    left = Math.min(left, tile.x)
    top = Math.min(top, tile.y)
    right = Math.max(right, tile.x + tile.width)
    bottom = Math.max(bottom, tile.y + tile.height)
  }
  return { left, top, width: right - left, height: bottom - top }
}

export function blockMotionHandoff({ inkColumns, wordColumn }: BlockArtwork) {
  return (wordColumn - 0.5) / inkColumns
}

export function blockMotionSlant(
  { inkColumns, rows }: BlockArtwork,
  wordShear: number,
) {
  return (wordShear * 2 * rows.length) / inkColumns
}

type BlockTile = ReturnType<typeof blockTiles>[number]
type BlockColors = readonly [
  foreground: number,
  background: number | undefined,
  glyph?: string,
]
type BlockFrame = ReturnType<typeof textMotionFrame>

interface BlockProjection {
  index: number
  word: boolean
  rest: BlockColors
  foreground: BlockTile[]
  background: BlockTile[]
  tint?: ReturnType<typeof particleTint>
}

// Sample one foreground and background per character using terminal geometry.
export function projectBlockArtwork(
  artwork: BlockArtwork,
  lighting: TextMotionLighting,
) {
  const cells: BlockProjection[][] = artwork.rows.map((row, i) =>
    row.map(([, ink, bolt], column) => ({
      index: i * artwork.columns + column,
      word: column >= blockShieldColumns,
      rest: [ink, bolt],
      foreground: [],
      background: [],
    })),
  )
  for (const tile of blockTiles(artwork)) {
    const cell = cells[tile.row]![tile.column]!
    const group = tile.kind === 'bolt' ? cell.background : cell.foreground
    group.push(tile)
  }
  for (const cell of cells.flat()) {
    const { foreground, word } = cell
    if (foreground.length) {
      const x = foreground.reduce((sum, tile) => sum + tile.driftX, 0)
      const tint = particleTint(
        x / foreground.length,
        word ? 'word' : 'shield',
        lighting,
      )
      const coverage = foreground.length / (2 * foreground[0]!.divisions)
      cell.tint = {
        color: tint.color,
        opacity: tint.opacity * (0.5 + coverage * 0.5),
      }
    }
  }
  return cells
}

function packColor(r: number, g: number, b: number) {
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)
}

function gleamColor(
  tiles: readonly BlockTile[],
  frame: BlockFrame,
  slant: number,
  lighting: TextMotionLighting,
  gleam: number,
  ink?: readonly number[],
) {
  let r = 0
  let g = 0
  let b = 0
  for (const tile of tiles) {
    const color = textMotionColor(tile, frame, slant, lighting, gleam, ink)
    r += color[0]!
    g += color[1]!
    b += color[2]!
  }
  return packColor(r / tiles.length, g / tiles.length, b / tiles.length)
}

export function sampleBlockCell(
  cell: BlockProjection,
  frame: BlockFrame,
  layers: TextMotionLayers,
  slant: number,
  lighting: TextMotionLighting,
  intensity = 0.94,
): BlockColors {
  const { background, foreground, index, rest, tint, word } = cell
  const gleam = (word ? layers.wordGleam : layers.shieldGleam)
    ? frame.activity * intensity
    : 0
  const particles = word ? layers.wordParticles : layers.shieldParticles
  const lights = word ? frame.wordLights : frame.lights
  const light = tint && particles ? lights.get(index) : undefined
  if ((!gleam || (!foreground.length && !background.length)) && !light) {
    return rest
  }
  const [ink, bolt] = rest
  let color = ink
  if (foreground.length) {
    // Solid shield cells can light a diagonal pair. Leave the bolt and
    // the outer edge alone, since they already need both terminal colors.
    if (
      light?.bit &&
      tint &&
      !word &&
      foreground.length === 6 &&
      bolt === undefined
    ) {
      const base = gleam
        ? gleamColor(foreground, frame, slant, lighting, gleam)
        : ink
      const [r, g, b] = mixTextColor(
        blockRgb(base),
        tint.color,
        light.level * intensity * 0.44,
      )
      return [base, packColor(r!, g!, b!), blockGlyph(63 ^ light.bit, 3)]
    }
    // Tint the ink first so overlapping gleam blends out the glint.
    const lit =
      light && tint
        ? mixTextColor(
            foreground[0]!.color,
            tint.color,
            light.level * tint.opacity * intensity,
          )
        : undefined
    if (gleam) {
      color = gleamColor(foreground, frame, slant, lighting, gleam, lit)
    } else if (lit) {
      color = packColor(lit[0]!, lit[1]!, lit[2]!)
    }
  }
  const aperture =
    gleam && frame.bolt && background.length
      ? gleamColor(background, frame, slant, lighting, gleam)
      : bolt
  return color === ink && aperture === bolt ? rest : [color, aperture]
}

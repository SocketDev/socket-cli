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

export const blockShieldColumns = 5
export const blockBoltColumns = [[], [1, 2, 3], [2]] as const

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
      const divisions = shield ? 3 : 2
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
  function bounds(word: boolean) {
    const part = tiles.filter(tile => (tile.kind === 'word') === word)
    const left = Math.min(...part.map(tile => tile.x))
    const top = Math.min(...part.map(tile => tile.y))
    return {
      left,
      top,
      width: Math.max(...part.map(tile => tile.x + tile.width)) - left,
      height: Math.max(...part.map(tile => tile.y + tile.height)) - top,
    }
  }
  const shield = bounds(false)
  const word = bounds(true)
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

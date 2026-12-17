import {
  type BlockArtwork,
  type BlockCell,
  blockShieldColumns,
  blockTiles,
} from './block-grid.mts'
import {
  particleTint,
  textMotionColor,
  textMotionFrame,
} from './text-motion.mts'
import fallback from './unicode-block.generated.json' with { type: 'json' }

export const unicodeBlockArtwork: BlockArtwork =
  fallback.artwork as unknown as BlockArtwork
export const headerRows = unicodeBlockArtwork.rows.map(row =>
  row.map(([glyph]) => glyph).join(''),
)
export const headerTextColumns = unicodeBlockArtwork.columns

const { artwork, motion } = fallback
export const logoGleamColors = motion.gleamColors
const handoff = (artwork.wordColumn - 0.5) / artwork.inkColumns
const slant = (motion.wordShear * 2 * artwork.rows.length) / artwork.inkColumns
const layers = {
  shieldGleam: motion.timing.shieldGleam,
  shieldParticles: Boolean(motion.timing.particleMs),
  wordGleam: motion.timing.wordGleam,
  wordParticles: Boolean(motion.timing.wordParticleMs),
}

export const blockSweepMs = motion.timing.sweepMs
export const blockHasMotion = Boolean(
  blockSweepMs || layers.shieldParticles || layers.wordParticles,
)

// A terminal cell has one foreground and one background. Average only
// the visible tiles of each so a tiny spark cannot light the whole cell.
function groupBlockTiles() {
  const tiles = blockTiles(unicodeBlockArtwork).map(tile => ({
    ...tile,
    tint:
      tile.kind === 'shield'
        ? particleTint(tile.driftX, motion.lighting)
        : undefined,
  }))
  const samples = unicodeBlockArtwork.rows.map(row =>
    row.map(() => ({
      foreground: [] as typeof tiles,
      background: [] as typeof tiles,
    })),
  )
  for (const tile of tiles) {
    const cell = samples[tile.row]![tile.column]!
    const group = tile.kind === 'bolt' ? cell.background : cell.foreground
    group.push(tile)
  }

  return samples
}
let grouped: ReturnType<typeof groupBlockTiles> | undefined

type Samples = ReturnType<typeof groupBlockTiles>[number][number]['foreground']

function averageInk(
  group: Samples,
  frame: ReturnType<typeof textMotionFrame>,
  ink: number,
) {
  if (!group.length) {
    return ink
  }
  let r = 0,
    g = 0,
    b = 0
  for (const tile of group) {
    const color = textMotionColor(tile, frame, layers, slant, motion.lighting)
    r += color[0]!
    g += color[1]!
    b += color[2]!
  }
  return (
    (Math.round(r / group.length) << 16) |
    (Math.round(g / group.length) << 8) |
    Math.round(b / group.length)
  )
}

// Keep a private copy of the last colors for each terminal. The glyphs never
// change. Compare at cell boundaries so a sextant is never split in half.
export function createBlockFrame() {
  const samples = (grouped ??= groupBlockTiles())
  const rows = unicodeBlockArtwork.rows.map(cells => ({
    cells: cells.map(cell => [...cell] as [string, number, number?]),
    dirty: new Uint8Array(cells.length),
    start: 0,
    end: 0,
  }))
  let wordWasActive = false
  function update(elapsed: number) {
    const frame = textMotionFrame(elapsed, handoff, motion)
    const wordActive = Boolean(
      (layers.wordGleam && frame.activity) || frame.wordLights.length,
    )
    // Visit the lettering once more when its last light leaves.
    const columns =
      wordActive || wordWasActive ? headerTextColumns : blockShieldColumns
    wordWasActive = wordActive
    let changed = false
    for (let row = 0; row < rows.length; row++) {
      const line = rows[row]!
      const originals = unicodeBlockArtwork.rows[row]!
      const groups = samples[row]!
      line.start = columns
      line.end = 0
      for (let column = 0; column < columns; column++) {
        const cell = line.cells[column]!
        const original = originals[column]!
        const group = groups[column]!
        const ink = averageInk(group.foreground, frame, original[1])
        const bolt =
          original[2] === undefined
            ? undefined
            : averageInk(group.background, frame, original[2])
        const dirty = cell[1] !== ink || cell[2] !== bolt
        line.dirty[column] = Number(dirty)
        if (dirty) {
          cell[1] = ink
          if (bolt !== undefined) {
            cell[2] = bolt
          }
          line.start = Math.min(line.start, column)
          line.end = column + 1
          changed = true
        }
      }
    }
    return changed
  }
  return { rows, update }
}

export function animatedBlockRows(elapsed: number) {
  const frame = createBlockFrame()
  frame.update(elapsed)
  return frame.rows.map(row => encodeBlockCells(row.cells))
}

export function animatedBlockLogo(elapsed: number) {
  return animatedBlockRows(elapsed).join('\n')
}

// Keep colors packed until an actual foreground or background change.
function ansiRgb(ink: number) {
  return `${ink >>> 16};${(ink >>> 8) & 255};${ink & 255}`
}

export function headerRow(row: number, color: boolean): string {
  return color
    ? encodeBlockCells(unicodeBlockArtwork.rows[row]!)
    : headerRows[row]!
}

export function encodeBlockCells(
  cells: readonly BlockCell[],
  start = 0,
  end = cells.length,
  dirty?: Uint8Array,
  resetForeground = true,
) {
  let result = ''
  let previous: number | undefined
  let background: number | undefined
  for (let column = start; column < end; column++) {
    // A particle and a distant gleam often change the same row. Move
    // across the gap without resending the glyphs or their ANSI colors.
    if (dirty && !dirty[column]) {
      const gap = column
      while (column < end && !dirty[column]) {
        column++
      }
      if (column === end) {
        break
      }
      result += column === gap + 1 ? '\x1b[C' : `\x1b[${column - gap}C`
    }
    const [glyph, foreground, nextBackground] = cells[column]!
    if (nextBackground !== background) {
      result +=
        nextBackground === undefined
          ? '\x1b[49m'
          : `\x1b[48;2;${ansiRgb(nextBackground)}m`
      background = nextBackground
    }
    if (glyph !== ' ' && foreground !== previous) {
      result += `\x1b[38;2;${ansiRgb(foreground)}m`
      previous = foreground
    }
    result += glyph
  }
  return (
    result +
    (background === undefined ? '' : '\x1b[49m') +
    (resetForeground ? '\x1b[39m' : '')
  )
}

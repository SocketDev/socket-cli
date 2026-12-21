import { headerLogoGap } from './art.mts'
import {
  type BlockArtwork,
  type BlockCell,
  blockMotionHandoff,
  blockMotionSlant,
  blockShieldColumns,
  projectBlockArtwork,
  sampleBlockCell,
} from './block-grid.mts'
import { textMotionFrame } from './text-motion.mts'
import fallback from './unicode-block.generated.json' with { type: 'json' }

import type { TextMotion } from './text-motion.mts'

export const unicodeBlockArtwork: BlockArtwork =
  fallback.artwork as unknown as BlockArtwork
export const headerRows = unicodeBlockArtwork.rows.map(row =>
  row.map(([glyph]) => glyph).join(''),
)
export const headerTextColumns = unicodeBlockArtwork.columns
// Count the clear space after the last letter in both logo formats.
const trailing = headerTextColumns - unicodeBlockArtwork.inkColumns
export const blockLogoGap = Math.max(
  1,
  fallback.imagePadding + headerLogoGap - trailing,
)

export function fitBlockGap(columns: number, detailWidth: number) {
  return Math.max(
    1,
    Math.min(blockLogoGap, columns - headerTextColumns - detailWidth),
  )
}

const motion = fallback.motion as unknown as TextMotion & typeof fallback.motion
export const logoGleamColors = motion.gleamColors
const handoff = blockMotionHandoff(unicodeBlockArtwork)
const slant = blockMotionSlant(unicodeBlockArtwork, motion.wordShear)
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

let grouped: ReturnType<typeof projectBlockArtwork> | undefined

// Compare complete cells. A particle can move to another sextant without
// changing either color. Restore the resting glyph when it leaves.
export function createBlockFrame({ repeatGleam = true } = {}) {
  const samples = (grouped ??= projectBlockArtwork(
    unicodeBlockArtwork,
    motion.lighting,
  ))
  const rows = unicodeBlockArtwork.rows.map(cells => ({
    cells: cells.map(cell => [...cell] as [string, number, number?]),
    dirty: new Uint8Array(cells.length),
    start: 0,
    end: 0,
  }))
  let wordWasActive = false
  function update(elapsed: number) {
    const frame = textMotionFrame(elapsed, handoff, motion, repeatGleam)
    const wordActive = Boolean(
      (layers.wordGleam && frame.activity) || frame.wordLights.size,
    )
    // Visit the lettering once more when its last light leaves.
    const columns =
      wordActive || wordWasActive ? headerTextColumns : blockShieldColumns
    wordWasActive = wordActive
    let changed = false
    for (let row = 0; row < rows.length; row++) {
      const line = rows[row]!
      const groups = samples[row]!
      line.start = columns
      line.end = 0
      for (let column = 0; column < columns; column++) {
        const cell = line.cells[column]!
        const [
          ink,
          background,
          glyph = unicodeBlockArtwork.rows[row]![column]![0],
        ] = sampleBlockCell(
          groups[column]!,
          frame,
          layers,
          slant,
          motion.lighting,
        )
        const dirty =
          cell[0] !== glyph || cell[1] !== ink || cell[2] !== background
        line.dirty[column] = Number(dirty)
        if (dirty) {
          cell[0] = glyph
          cell[1] = ink
          if (background === undefined) {
            cell.length = 2
          } else {
            cell[2] = background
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

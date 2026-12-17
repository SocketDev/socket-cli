import { headerColumns } from '../../../src/utils/terminal/header/art.mts'
import {
  blockGlyph,
  blockMask,
  blockShieldColumns,
} from '../../../src/utils/terminal/header/block-grid.mts'

const blockWordmarkColumn = 5
const defaultBlockRows = [
  '     ▗▄▖       ▗       ▖    ',
  '     ▚▄ ▗▀▚ ▞▀▘▐▄▘ ▞▚ ▝▛▘   ',
  '     ▄▄▘▝▄▞ ▚▄▖▐ ▚ ▜▙  ▚▄   ',
] as const
// Keep the shallow roof and pointed base visible on the tile grid.
// The top center cell needs two colors to keep the roof transparent.
// Start the bolt in the next row, where it can use the background color.
const defaultSextantShield = ['🬭🬹🬹🬹🬭', '█🬴 🬸█', '🬁🬎🬻🬎🬀'] as const

// Keep older designs centered as the shield width changes.
function resizeShieldRow(cells: string[], row: number) {
  const masks = cells.map(glyph => blockMask(glyph, 3))
  const tiles = Array.from({ length: 3 }, (_, y) => {
    const pixels = masks.flatMap(mask =>
      [0, 1].map(x => (mask >> (y * 2 + x)) & 1),
    )
    if (cells.length > blockShieldColumns) {
      return pixels.slice(1, -1)
    }
    const extend = row * 3 + y >= 1 && row * 3 + y <= 6
    return [extend ? pixels[0]! : 0, ...pixels, extend ? pixels.at(-1)! : 0]
  })
  return Array.from({ length: blockShieldColumns }, (_, column) => {
    let mask = 0
    for (const [y, pixels] of tiles.entries()) {
      mask |= pixels[column * 2]! << (y * 2)
      mask |= pixels[column * 2 + 1]! << (y * 2 + 1)
    }
    return blockGlyph(mask, 3)
  }).join('')
}

export function parseSextantShield(input: unknown): string[] {
  if (input === undefined) {
    return [...defaultSextantShield]
  }
  if (!Array.isArray(input) || input.length !== defaultSextantShield.length) {
    throw new Error(`Use ${defaultSextantShield.length} text shield rows.`)
  }
  const earlierDefaults = [
    ['🬭🬹🬹🬹🬭', '█🬝🬀🬬█', '🬁🬎🬵🬎🬀'],
    ['🬻█🬬🬺', '█🬐🬠█', '🬊🬺█🬆'],
    ['🬹█🬝█🬹', '█🬴 🬸█', '🬂🬬🬻🬝🬂'],
    ['🬹🬻█🬬🬺🬹', '██🬐🬠██', '🬂🬊🬺█🬆🬂'],
    ['🬹🬹█🬬🬹🬹', '██🬐🬠██', '🬁🬎🬺█🬎🬀'],
    ['🬭🬹█🬬🬹🬭', '🬬█🬐🬯█🬝', ' 🬂🬎🬎🬂 '],
    ['🬭🬵🬹🬱🬭', '█🬝🬀🬬█', '🬁🬬🬵🬝🬀'],
    ['🬭🬵🬹🬱🬭', '█🬝🬆▐█', '🬁🬬🬵🬝🬀'],
  ]
  if (earlierDefaults.some(rows => rows.every((row, i) => row === input[i]))) {
    return [...defaultSextantShield]
  }
  return input.map((row: unknown, i) => {
    const cells = typeof row === 'string' ? Array.from(row) : []
    if (
      cells.length < 4 ||
      cells.length > 6 ||
      cells.some(glyph => blockMask(glyph, 3) < 0)
    ) {
      throw new Error(`Use ${blockShieldColumns} text shield cells per row.`)
    }
    return cells.length === blockShieldColumns
      ? cells.join('')
      : resizeShieldRow(cells, i)
  })
}

export function parseBlockWordmark(input: unknown): string[] {
  if (input === undefined) {
    return [...defaultBlockRows]
  }
  if (!Array.isArray(input) || input.length !== defaultSextantShield.length) {
    throw new Error(`Use ${defaultSextantShield.length} block rows.`)
  }
  return input.map((row: unknown) => {
    if (
      typeof row === 'string' &&
      row.trimEnd().length <= headerColumns &&
      Array.from(row).every(glyph => blockMask(glyph, 2) >= 0)
    ) {
      return row.trimEnd().padEnd(headerColumns)
    }
    throw new Error(
      `Use block characters or spaces, up to ${headerColumns} per row.`,
    )
  })
}

export function textLogoRows(
  shield: readonly string[],
  wordmark: readonly string[],
) {
  return shield.map(
    (row, i) => row + ' ' + wordmark[i]!.slice(blockWordmarkColumn),
  )
}

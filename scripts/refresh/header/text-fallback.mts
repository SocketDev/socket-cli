import { headerColumns } from '../../../src/utils/terminal/header/art.mts'
import {
  blockGlyph,
  blockMask,
  blockShieldColumns,
} from '../../../src/utils/terminal/header/block-grid.mts'

const blockWordmarkColumn = 5
export const shieldWordGap = 2
const legacyBase = '     ▄▄▘▝▄▞ ▚▄▖▐ ▚ ▜▙  ▚▄   '
const defaultBlockRows = [
  '     ▗▄▖       ▗       ▖    ',
  '     ▚▄ ▗▀▚ ▞▀▘▐▄▘ ▞▚ ▝▛▘   ',
  '     🬋🬋🬀🬁🬋🬅 🬈🬋🬃🬉 🬈 🬊🬌  🬈🬋   ',
] as const
// The wider shield leaves solid cells for the bolt tip and moving dots.
const defaultSextantShield = ['🬹█🬝█🬺🬓', '█🬴🬏🬡█▌', '🬁🬎🬺🬝🬆 '] as const

// Keep older designs centered as the shield width changes.
function resizeShieldRow(cells: string[], row: number) {
  const masks = cells.map(glyph => blockMask(glyph, 3))
  const tiles = Array.from({ length: 3 }, (_, y) => {
    const pixels = masks.flatMap(mask =>
      [0, 1].map(x => (mask >> (y * 2 + x)) & 1),
    )
    const extra = blockShieldColumns - cells.length
    const extend = row * 3 + y >= 1 && row * 3 + y <= 6
    return [
      ...Array(extra).fill(extend ? pixels[0] : 0),
      ...pixels,
      ...Array(extra).fill(extend ? pixels.at(-1) : 0),
    ]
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
    ['🬹█🬝🬬🬺🬓', '█🬴🬏🬡█▌', '🬁🬎🬹🬝🬆 '],
    ['🬹██🬬█🬹', '🬬█🬮🬡█🬝', ' 🬊🬺█🬆 '],
    ['🬭🬹🬹🬹🬭', '█🬴🬑🬸█', '🬁🬎🬻🬎🬀'],
    ['🬭🬹🬹🬹🬭', '█🬝🬈🬬█', '🬁🬎🬶🬎🬀'],
    ['🬹█🬥█🬹', '🬬🬺🬢🬻🬝', ' 🬊█🬆 '],
    ['🬹█🬥█🬹', '🬬🬺🬢🬻🬝', ' 🬂🬎🬂 '],
    ['🬭🬹🬹🬹🬭', '█🬴 🬸█', '🬁🬎🬻🬎🬀'],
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
      cells.length > blockShieldColumns ||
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
  if (
    input[2] === legacyBase &&
    input[0] === defaultBlockRows[0] &&
    input[1] === defaultBlockRows[1]
  ) {
    return [...defaultBlockRows]
  }
  return input.map((row: unknown) => {
    const cells = typeof row === 'string' ? Array.from(row.trimEnd()) : []
    if (
      typeof row === 'string' &&
      cells.length <= headerColumns &&
      cells.every(glyph => blockMask(glyph, 2) >= 0 || blockMask(glyph, 3) >= 0)
    ) {
      return cells.join('') + ' '.repeat(headerColumns - cells.length)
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
  // Consume a spare trailing space before moving the header details.
  const lines = shield.map((row, i) =>
    Array.from(
      row +
        ' '.repeat(shieldWordGap) +
        Array.from(wordmark[i]!.trimEnd()).slice(blockWordmarkColumn).join(''),
    ),
  )
  const width = Math.max(headerColumns + 1, ...lines.map(line => line.length))
  return lines.map(line => line.join('') + ' '.repeat(width - line.length))
}

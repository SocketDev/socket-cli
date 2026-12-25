import {
  helpCornerKey,
  helpPalette,
  helpRowStyles,
  terminalColors,
} from '../../src/utils/terminal/help/palette.mts'
import rowCorners from '../../src/utils/terminal/help/row-corners.generated.json' with {
  type: 'json',
}

export const helpRowsFile = 'src/utils/terminal/help/row-corners.generated.json'

// This check runs before the native build. It needs no browser or terminal.
export function checkHelpRows(tiles: Record<string, unknown> = rowCorners) {
  const unused = new Set(Object.keys(tiles))
  const errors: string[] = []
  for (const [theme, colors] of Object.entries(helpPalette)) {
    for (const [name, [fill, border]] of Object.entries(
      helpRowStyles(colors),
    )) {
      const key = helpCornerKey(fill, border)
      unused.delete(key)
      const label = [theme, name, key].join(' ')
      const tile = tiles[key]
      if (typeof tile !== 'string') {
        errors.push('Missing tile for ' + label)
        continue
      }
      const bytes = Buffer.from(tile, 'base64')
      if (bytes.length !== 6 * 6 * 4 || bytes.toString('base64') !== tile) {
        errors.push('Invalid 6×6 RGBA tile for ' + label)
        continue
      }
      // Sample the outside corner, both straight edges and the inside.
      const inside = fill ?? terminalColors.bg
      const edge = border ?? inside
      const expected = [terminalColors.bg, edge, edge, inside]
      if (
        [0, 5, 30, 35].some(
          (i, n) =>
            '#' + bytes.toString('hex', i * 4, i * 4 + 4) !==
            expected[n] + 'ff',
        )
      ) {
        errors.push('Wrong colors for ' + label)
      }
    }
  }
  for (const key of unused) {
    errors.push('Unused tile ' + key)
  }
  if (errors.length) {
    throw new Error(
      [
        helpRowsFile,
        ...errors,
        'Run node scripts/refresh/header/command-rows.mts',
      ].join('\n'),
    )
  }
}

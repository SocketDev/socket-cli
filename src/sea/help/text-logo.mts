import {
  headerRow,
  headerRows,
  headerShieldColumns,
  headerWordmarkColumn,
} from '../../utils/terminal/header/art.mts'
import textMotion from '../../utils/terminal/header/text-motion.generated.json' with {
  type: 'json',
}
import {
  textMotionColor,
  textMotionFrame,
} from '../../utils/terminal/header/text-motion.mts'

const width = Math.max(
  ...headerRows.map(row => Array.from(row.trimEnd()).length),
)
const wordSlant = (textMotion.wordShear * 2 * headerRows.length) / width
const handoff = (headerShieldColumns + headerWordmarkColumn) / (2 * width)
const layers = {
  shieldGleam: textMotion.timing.shieldGleam,
  shieldParticles: true,
  wordGleam: textMotion.timing.wordGleam,
  wordParticles: Boolean(textMotion.timing.wordParticleMs),
}
const colors = new Map<string, number[]>()

function rgb(color: string) {
  let value = colors.get(color)
  if (!value) {
    value = color.split(';').map(Number)
    colors.set(color, value)
  }
  return value
}

export function animatedTextLogo(elapsed: number) {
  const frame = textMotionFrame(elapsed, handoff, textMotion)
  return headerRows
    .map((_, row) =>
      headerRow(row, true, -Infinity, (base, column, bolt) => {
        const x = column + 0.5
        const y = (row + 0.5) / headerRows.length
        const color = textMotionColor(
          {
            color: rgb(base),
            kind: bolt
              ? 'bolt'
              : column < headerShieldColumns
                ? 'shield'
                : 'word',
            u: x / width,
            v: y - 0.5,
            driftX:
              column < headerShieldColumns
                ? (x * 2) / headerShieldColumns - 1
                : ((x - headerWordmarkColumn) * 2) /
                    (width - headerWordmarkColumn) -
                  1,
            driftY: y * 2 - 1,
          },
          frame,
          layers,
          wordSlant,
          textMotion.lighting,
          0.94,
          0.32,
        )
        return color.map(Math.round).join(';')
      }),
    )
    .join('\n')
}

// Match the dotted wordmark on a two-by-four grid per terminal cell.
// Ordinary spaces keep the gaps blank in fonts that draw inactive Braille dots.
export const headerRows = [
  '⣴⣾⡄⣦ ⣴⠛⠻⠆ ⣀⡀  ⣀⣀ ⣿ ⢀⡀ ⣀⡀ ⣀⣶⣀',
  '⣿⢼⠗⣿ ⠙⠳⢦⡀⣾⠉⢹⡆⣾⠉⠙⠃⣿⣴⡋ ⣾⣭⣽⡆⠉⣿⠉',
  '⠈⠘⡿⠁ ⠻⠶⠾⠃⠙⠶⠞⠁⠙⠶⠾⠃⠿⠈⠳⠄⠙⠶⠶⠂ ⠻⠶',
] as const

export const headerColumns = headerRows[0].length

const shades = [
  'ACIDFFFFGFFGFFGEFFFHHFFGFFEF',
  'AIIDFFFFGFEFFFFFFEFFFEEEGFEF',
  'AICDFGEEFGFFGFFGGFGGHGFFHFFF',
]
const palette = [
  '255;0;170',
  '220;35;204',
  '181;58;233',
  '140;80;255',
  '247;243;239',
  '233;228;230',
  '216;209;220',
  '191;181;201',
  '255;255;255',
]

const rgb = palette.map(shade => shade.split(';').map(Number))
export const gleamDuration = 1000
export const gleamInterval = 4000
const gleamRadius = 3
const peakColor = [255, 250, 255]
const edgeColor = [134, 83, 239]

// Travel past both ends so the shield lights first and the final t fades to rest.
export function gleamPosition(elapsed: number): number {
  if (elapsed < 0 || elapsed >= gleamDuration) {
    return -Infinity
  }
  return (
    (elapsed / gleamDuration) * (headerColumns - 1 + 2 * gleamRadius) -
    gleamRadius
  )
}

export function gleamWeight(column: number, position: number): number {
  const distance = Math.abs(column - position)
  return distance < gleamRadius
    ? (1 + Math.cos((Math.PI * distance) / gleamRadius)) / 2
    : 0
}

// A violet edge makes the bright center visible on the pale wordmark.
export function gleamChannel(
  value: number,
  channel: number,
  weight: number,
  pale: boolean,
): number {
  const peak = peakColor[channel]!
  const edge = pale ? edgeColor[channel]! : peak
  const tinted = value + (edge - value) * weight
  const center = Math.max(0, (weight - 0.8) / 0.2)
  return Math.round(tinted + (peak - tinted) * center)
}

export function headerRow(
  row: number,
  color: boolean,
  sweep = -Infinity,
): string {
  const text = headerRows[row]!
  if (!color) {
    return text
  }
  let result = ''
  let previous = ''
  for (let i = 0; i < text.length; i += 1) {
    const index = shades[row]!.charCodeAt(i) - 65
    const weight = gleamWeight(i, sweep)
    const shade = weight
      ? rgb[index]!.map((value, channel) =>
          gleamChannel(value, channel, weight, index >= 4 && index <= 7),
        ).join(';')
      : palette[index]!
    if (shade !== previous) {
      result += `\x1b[38;2;${shade}m`
      previous = shade
    }
    result += text[i]
  }
  return result + '\x1b[39m'
}

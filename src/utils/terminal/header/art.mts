import { headerRows } from './fallback.generated.mts'

export { headerRows }

// Keep the vector gleam calibrated independently of the wider text shield.
export const headerColumns = 28
export const headerShieldColumns = 5
export const headerWordmarkColumn = headerShieldColumns + 1
export const headerWordmarkOffset = headerShieldColumns - 4
export const headerTextColumns = headerColumns + headerWordmarkOffset
export function headerInkWidth(rows: readonly string[]) {
  return Math.max(
    headerWordmarkColumn + 1,
    ...rows.map(row => Array.from(row.trimEnd()).length),
  )
}
export const headerBoltColor = '247;243;239'
const shieldColors = [
  '255;0;170',
  '226;31;198',
  '198;48;222',
  '169;63;239',
  '140;80;255',
]
const boltColumns = [[], [1, 2, 3], [2]]

export const headerImageColumns = 40
export const headerLogoGap = 4

// Sprite rows include transparent space beyond the rightmost letter.
export function headerInkColumns(width: number, right: number) {
  return Math.ceil(((right + 1) * headerImageColumns) / width)
}

export const headerFps = 120
export const copyFeedbackMs = 3000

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

export const gleamDuration = 1000
export const gleamInterval = 4000
export const gleamRadius = 3
const peakColor = [255, 250, 255]
const edgeColor = [134, 83, 239]

// Cull the sweep and repeating particles independently. Keep both endpoints
// exact even when a display period doesn't divide the animation duration.
export function frameSchedule(
  {
    frameEnds: ends,
    loopFrame: split,
  }: { frameEnds: number[]; loopFrame: number },
  fps: number,
) {
  if (fps >= headerFps) {
    return {
      frameEnds: ends,
      loopFrame: split,
      source: (frame: number) => frame,
    }
  }
  const indices: number[] = []
  const frameEnds: number[] = []
  let loopFrame = 0
  for (const [first, end] of [
    [0, split],
    [split, ends.length],
  ] as const) {
    if (first === end) {
      continue
    }
    const start = ends[first - 1] ?? 0
    const duration = ends[end - 1]! - start
    const count = Math.min(
      end - first,
      Math.max(1, Math.round((duration * fps) / 1000)),
    )
    for (let i = 0; i < count; i++) {
      indices.push(first + Math.floor((i * (end - first)) / count))
      frameEnds.push(
        i + 1 === count ? ends[end - 1]! : start + ((i + 1) * duration) / count,
      )
    }
    if (end === split) {
      loopFrame = count
    }
  }
  return {
    frameEnds,
    loopFrame,
    source: (frame: number) => indices[frame] ?? frame,
  }
}

// Only the 60 Hz schedule stays inside the shared PNG prefix. Independent
// particle tracks can seek to any tile and need the complete sheet.
export function useCompactSheet(
  periods: { shield: number; word: number },
  fps: number,
) {
  const { shield, word } = periods
  return fps === 60 && !(shield && word && shield !== word)
}

export function compactPng(
  sheet: string,
  compact: { prefix: string; end: number; suffix: string },
) {
  return (
    compact.prefix +
    sheet.slice(compact.prefix.length, compact.end) +
    compact.suffix
  )
}

export function spriteCrop(
  layout: {
    width: number
    height: number
    loopFrame: number
    loopWidth: number
    tileStarts: number[]
    sheetWidth: number
    gleamWidths?: number[]
    gleamOffsets?: number[]
  },
  frame: number,
) {
  // Each entry counts pixels across rows of tiles, not rows of pixels.
  // The resting logo occupies the top-left corner of both sheets.
  const start = frame < 0 ? 0 : layout.tileStarts[frame]!
  const loop = frame >= layout.loopFrame
  return {
    offset: loop ? 0 : (layout.gleamOffsets?.[frame] ?? 0),
    left: start % layout.sheetWidth,
    top: Math.floor(start / layout.sheetWidth) * layout.height,
    width:
      frame < 0
        ? layout.width
        : loop
          ? layout.loopWidth
          : (layout.gleamWidths?.[frame] ?? layout.width),
    height: layout.height,
  }
}

// Both tracks share a row of tiles. Read the faster track from an earlier
// tile when it wraps, even if the slower track is midway through its cycle.
export function particleCrops(
  layout: Parameters<typeof spriteCrop>[0] & {
    periods: { shield: number; word: number }
    loopStartMs: number | null
    frameEnds: number[]
  },
  elapsed: number,
) {
  const { frameEnds, loopStartMs, periods } = layout
  if (
    loopStartMs === null ||
    elapsed < loopStartMs ||
    !periods.shield ||
    !periods.word ||
    periods.shield === periods.word
  ) {
    return undefined
  }
  function crop(period: number) {
    const phase = loopStartMs! + ((elapsed - loopStartMs!) % period)
    const index = timedSpriteFrame(frameEnds, phase)
    return { ...spriteCrop(layout, index), index }
  }
  const shield = crop(periods.shield)
  const word = crop(periods.word)
  const split = (layout.width * 7) / headerImageColumns
  return {
    shield: { ...shield, width: split },
    word: { ...word, left: word.left + split, width: layout.width - split },
  }
}

// The PNG stores the light tiles first and the particle tiles second.
// They play concurrently. The offset in the sheet is not a playback delay.
export function headerLayers(
  ends: readonly number[],
  split: number,
  elapsed: number,
  gleamElapsed = elapsed,
) {
  const offset = ends[split - 1] ?? 0
  const duration = (ends.at(-1) ?? 0) - offset
  const phase = duration ? offset + (elapsed % duration) : 0
  const base = duration ? timedSpriteFrame(ends, phase) : -1
  const overlay =
    gleamElapsed < offset ? timedSpriteFrame(ends, gleamElapsed) : -1
  const delay =
    base >= 0
      ? ends[base]! - phase
      : overlay >= 0
        ? ends[overlay]! - gleamElapsed
        : 0
  return { base, overlay, delay }
}

export function timedSpriteFrame(
  ends: readonly number[],
  elapsed: number,
): number {
  if (elapsed < 0 || elapsed >= (ends.at(-1) ?? 0)) {
    return -1
  }
  let first = 0
  let last = ends.length - 1
  while (first < last) {
    const middle = (first + last) >>> 1
    if (elapsed < ends[middle]!) {
      last = middle
    } else {
      first = middle + 1
    }
  }
  return first
}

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

function headerShade(row: number, column: number) {
  return shades[row]!.charCodeAt(column) - 65
}

export function headerCellColor(row: number, column: number) {
  return column < headerShieldColumns
    ? shieldColors[column]!
    : palette[headerShade(row, column - headerWordmarkOffset)]!
}

export function headerCellHasBolt(row: number, column: number) {
  return boltColumns[row]?.includes(column) === true
}

export function headerRow(
  row: number,
  color: boolean,
  sweep = -Infinity,
  paint?: (base: string, column: number, bolt: boolean) => string,
): string {
  const text = headerRows[row]!
  if (!color) {
    return text
  }
  let result = ''
  let previous = ''
  let background = ''
  for (const [i, glyph] of Array.from(text).entries()) {
    const base = headerCellColor(row, i)
    const weight = gleamWeight(i, sweep)
    const shade = weight
      ? base
          .split(';')
          .map((value, channel) =>
            gleamChannel(
              Number(value),
              channel,
              weight,
              i >= headerWordmarkColumn,
            ),
          )
          .join(';')
      : base
    const bolt = headerCellHasBolt(row, i)
      ? (paint?.(headerBoltColor, i, true) ?? headerBoltColor)
      : ''
    if (bolt !== background) {
      result += bolt ? `\x1b[48;2;${bolt}m` : '\x1b[49m'
      background = bolt
    }
    const foreground = paint && glyph !== ' ' ? paint(shade, i, false) : shade
    if (foreground !== previous) {
      result += `\x1b[38;2;${foreground}m`
      previous = foreground
    }
    result += glyph
  }
  return result + '\x1b[39m'
}

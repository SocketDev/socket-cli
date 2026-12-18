import { RGBA, StyledText } from '@opentui/core'

const dotBits = [
  [1, 2, 4, 64],
  [8, 16, 32, 128],
]
const sampleMarker = 256

/** Plot counts on a zero-based axis with Braille lines and visible sample points. */
export function formatAnalyticsTrend(
  entries: ReadonlyArray<readonly [string, number]>,
  width: number,
  plotRows: number,
  ceiling: number,
  tickWidth = String(ceiling).length,
): string {
  if (!entries.length) {
    return 'No data for this period'
  }
  const plotWidth = Math.max(1, width - tickWidth - 3)
  const maxX = plotWidth * 2 - 1
  const maxY = plotRows * 4 - 1
  const cells = new Uint16Array(plotWidth * plotRows)
  const lastIndex = Math.max(1, entries.length - 1)
  const points = entries.map(([, value], index) => {
    const count = Math.min(ceiling, Math.max(0, value))
    return {
      x: Math.round((index * maxX) / lastIndex),
      y: Math.round(maxY * (1 - count / ceiling)),
    }
  })

  const cellIndex = (x: number, y: number) =>
    Math.floor(y / 4) * plotWidth + Math.floor(x / 2)

  for (let i = 1; i < points.length; i += 1) {
    const start = points[i - 1]!
    const end = points[i]!
    const dx = end.x - start.x
    const dy = end.y - start.y
    const steps = Math.max(Math.abs(dx), Math.abs(dy))
    for (let step = 1; step < steps; step += 1) {
      const x = Math.round(start.x + (step * dx) / steps)
      const y = Math.round(start.y + (step * dy) / steps)
      const index = cellIndex(x, y)
      cells[index] = cells[index]! | dotBits[x % 2]![y % 4]!
    }
  }
  for (const { x, y } of points) {
    cells[cellIndex(x, y)] = sampleMarker
  }

  const ticks = Array<string>(plotRows).fill('')
  ticks[0] = String(ceiling)
  ticks[Math.floor((plotRows - 1) / 2)] = String(ceiling / 2)
  ticks[plotRows - 1] = '0'
  const lines = ticks.map((tick, row) => {
    const offset = row * plotWidth
    const plot = Array.from(
      cells.subarray(offset, offset + plotWidth),
      cell => {
        if (cell === sampleMarker) {
          return '●'
        }
        return cell ? String.fromCodePoint(0x2800 + cell) : ' '
      },
    ).join('')
    const axis = row === plotRows - 1 ? '└' : tick ? '┤' : '│'
    return `${tick.padStart(tickWidth)} ${axis} ${plot.trimEnd()}`
  })

  const first = entries[0]![0]
  const last = entries.at(-1)![0]
  const middle = entries[Math.floor(entries.length / 2)]![0]
  const middleStart = Math.floor((plotWidth - middle.length) / 2)
  const lastStart = plotWidth - last.length
  let dates = first
  if (entries.length > 1 && lastStart > first.length) {
    if (
      entries.length > 2 &&
      middleStart > first.length &&
      middleStart + middle.length < lastStart
    ) {
      dates = dates.padEnd(middleStart) + middle
    }
    dates = dates.padEnd(lastStart) + last
  }
  const axisIndent = ' '.repeat(tickWidth + 1)
  return [...lines, `${axisIndent}  ${dates}`].join('\n')
}

export function styleAnalyticsTrend(
  text: string,
  labels: string,
  series: string,
) {
  const labelColor = RGBA.fromHex(labels)
  const seriesColor = RGBA.fromHex(series)
  return new StyledText(
    text.split(/([●\u2800-\u28ff]+)/u).map((part, index) => ({
      __isChunk: true,
      text: part,
      fg: index % 2 === 0 ? labelColor : seriesColor,
      attributes: 0,
    })),
  )
}

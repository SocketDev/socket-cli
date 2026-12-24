export const maxWidth = 120

// Most preview cells have one code point per UTF-16 unit.
export function previewCellLength(value: string) {
  return /[\u{10000}-\u{10ffff}]/u.test(value)
    ? Array.from(value).length
    : value.length
}

export function reportColumnSize(
  name: string,
  values: string[],
  date: boolean,
  measure = previewCellLength,
) {
  const heading = name.length + 4
  if (date) {
    let minimum = heading
    for (const value of values) {
      minimum = Math.max(minimum, measure(value) + 1)
    }
    return { minimum }
  }
  // Only the 80th percentile up to the largest preferred width matters.
  // Count lengths in one pass and keep the actual longest value for Fit.
  const limit = 36
  const counts = new Uint32Array(limit + 1)
  let longest = 0
  let email = false
  for (const value of values) {
    const length = measure(value)
    longest = Math.max(longest, length)
    counts[Math.min(length, limit)]!++
    if (!email && value.includes('@')) {
      email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
    }
  }
  let rank = Math.ceil(values.length * 0.8)
  let commonLength = 0
  while (commonLength < limit && rank > counts[commonLength]!) {
    rank -= counts[commonLength]!
    commonLength++
  }
  const preferred = Math.min(
    email ? limit : 30,
    Math.max(email ? 20 : 12, commonLength + 3),
  )
  return {
    minimum: Math.max(heading, email ? 12 : 8),
    preferred,
    longest,
  }
}

export type ColumnWidth = number | 'fit' | null
export type ColumnSize = ReturnType<typeof reportColumnSize>

let collator: Intl.Collator | undefined

export function sortReportRows<T>(
  rows: readonly T[],
  direction: number,
  value: (row: T) => string,
  date = false,
) {
  // Read each cell once. Sort dates by the source timestamp, since labels
  // like "2 days ago" lose precision and change as time passes.
  if (!date) {
    collator ??= new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
    const compare = collator.compare
    return rows
      .map(row => ({ row, text: value(row) }))
      .sort((a, b) => direction * compare(a.text, b.text))
      .map(entry => entry.row)
  }
  const entries = rows.map(row => ({ row, time: Date.parse(value(row)) }))
  entries.sort((a, b) => {
    if (Number.isNaN(a.time) || Number.isNaN(b.time)) {
      return Number(Number.isNaN(a.time)) - Number(Number.isNaN(b.time))
    }
    return direction * (a.time - b.time)
  })
  return entries.map(entry => entry.row)
}

export function resizeColumn(size: ColumnSize, width: number) {
  return Math.max(size.minimum, Math.min(maxWidth, Math.round(width * 10) / 10))
}

export function createReportColumns(sizes: readonly ColumnSize[]) {
  const widths: ColumnWidth[] = sizes.map(() => null)
  const state = {
    widths,
    sortColumn: -1,
    direction: 1,
    sort(index: number) {
      state.direction = state.sortColumn === index ? -state.direction : 1
      state.sortColumn = index
    },
    resize(index: number, width: number, readTrack: (i: number) => number) {
      const next = resizeColumn(sizes[index]!, width)
      if (next === widths[index]) {
        return false
      }
      // Pin earlier flexible columns only on a real drag. Otherwise they
      // absorb the change and the divider stays under the old pointer.
      for (let i = 0; i < index; i++) {
        if (typeof widths[i] !== 'number') {
          widths[i] = Math.min(maxWidth, readTrack(i))
        }
      }
      widths[index] = next
      return true
    },
  }
  return state
}

// Auto columns share spare cells. A manual width can scroll in a browser.
// A fit request only takes space left after the other columns' minimums.
export function columnTracks(
  sizes: readonly ColumnSize[],
  widths: readonly ColumnWidth[],
  available: number,
) {
  const tracks = sizes.map((size, i) => {
    const width = widths[i]
    return typeof width === 'number' ? resizeColumn(size, width) : size.minimum
  })
  let spare = Math.max(
    0,
    available - tracks.reduce((sum, width) => sum + width, 0),
  )
  let weight = 0
  for (const [i, size] of sizes.entries()) {
    if (widths[i] === 'fit' && size.longest !== undefined) {
      const extra = Math.min(
        spare,
        resizeColumn(size, size.longest + 2) - tracks[i]!,
      )
      tracks[i]! += extra
      spare -= extra
    } else if (widths[i] == null) {
      weight += size.preferred ?? 0
    }
  }
  for (const [i, { preferred }] of sizes.entries()) {
    if (widths[i] == null && preferred) {
      const extra =
        weight === preferred ? spare : Math.floor((spare * preferred) / weight)
      tracks[i]! += extra
      spare -= extra
      weight -= preferred
    }
  }
  return tracks
}

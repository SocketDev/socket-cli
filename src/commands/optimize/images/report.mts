import path from 'node:path'

import { naturalCompare } from '../../../utils/sorts.mts'
import {
  csvCell,
  reportText,
  saveCsv,
} from '../../../utils/terminal/report-csv.mts'

export {
  csvCell,
  csvPath,
  reportText,
} from '../../../utils/terminal/report-csv.mts'

export type ImageResult = {
  file: string
  before: number
  after: number
  status: 'preview' | 'saved' | 'unchanged' | 'skipped' | 'error'
  message: string
}

// Group equal numbers together, with logo1 before logo01. Only use the
// folder to break ties between matching names.
export function compareImageFiles(a: ImageResult, b: ImageResult) {
  const left = path.basename(a.file)
  const right = path.basename(b.file)
  return (
    naturalCompare(left, right) ||
    left.length - right.length ||
    naturalCompare(a.file, b.file) ||
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  )
}

export function savings(before: number, after: number) {
  return before ? ((100 * (before - after)) / before).toFixed(1) : '0.0'
}

export function imageKilobytes(bytes: number) {
  // Ten bytes make one hundredth of a decimal kilobyte.
  return (Math.round(bytes / 10) / 100).toFixed(2) + ' kB'
}

// Use decimal units in the terminal. Keep exact byte counts in JSON and CSV.
export function imageSize(bytes: number) {
  if (bytes < 1000) {
    return bytes + ' B'
  }
  if (bytes < 1e6) {
    return imageKilobytes(bytes)
  }
  const [unit, scale] = bytes >= 1e9 ? ['GB', 1e9] : ['MB', 1e6]
  const size = bytes / scale
  return size.toFixed(size < 10 ? 2 : 1) + ' ' + unit
}

export function imageCsv(rows: readonly ImageResult[]) {
  const lines = [
    'File,Original bytes,Optimized bytes,Saved bytes,Saved %,Status,Verification',
  ]
  for (const { after, before, file, message, status } of rows) {
    lines.push(
      [
        csvCell(file),
        before,
        after,
        before - after,
        savings(before, after),
        status,
        csvCell(message),
      ].join(','),
    )
  }
  return lines.join('\r\n') + '\r\n'
}

export async function saveImageCsv(
  rows: readonly ImageResult[],
  destination: string,
) {
  return await saveCsv(destination, imageCsv(rows))
}

export function imageTable(
  rows: readonly ImageResult[],
  write: boolean,
  root: string,
) {
  let before = 0
  let after = 0
  const cells = rows.map(row => {
    before += row.before
    after += row.after
    const original = imageSize(row.before)
    const optimized = imageSize(row.after)
    // A small saving should never look like two identical sizes.
    const exact = original === optimized && row.before !== row.after
    return [
      exact ? row.before + ' B' : original,
      exact ? row.after + ' B' : optimized,
      savings(row.before, row.after) + '%',
      row.status === 'preview' ? 'ready' : row.status,
      reportText(path.relative(root, row.file) || path.basename(row.file)),
    ]
  })
  const headings = [
    'Before',
    'After',
    write ? 'Saved' : 'Savings',
    'Status',
    'File',
  ]
  const widths = headings.map(h => h.length)
  for (const row of cells) {
    row.forEach((value, i) => {
      widths[i] = Math.max(widths[i]!, value.length)
    })
  }
  const pad = (row: string[]) =>
    row.map((v, i) =>
      i < 3 ? v.padStart(widths[i]!) : i === 3 ? v.padEnd(widths[i]!) : v,
    )
  const summary = `${write ? 'Applied' : 'Preview'} · ${rows.length} ${rows.length === 1 ? 'image' : 'images'} · ${imageSize(before - after)} ${write ? 'saved' : 'smaller'} (${savings(before, after)}%)`
  const detail = (index: number, separator = '\n') => {
    const row = rows[index]!
    const original = imageKilobytes(row.before)
    const size =
      row.before === row.after
        ? original
        : `${original} → ${imageKilobytes(row.after)}`
    const lines = [reportText(row.file), size.replaceAll(' kB', '\u00a0kB')]
    if (row.message && row.message !== '0 changed pixels') {
      lines.push(reportText(row.message))
    }
    return lines.join(separator)
  }
  return {
    summary,
    headers: pad(headings),
    rows: cells.map(pad),
    detail,
    file: (index: number) => rows[index]?.file,
  }
}

export type ImageTable = ReturnType<typeof imageTable>

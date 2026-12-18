import { writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { reportLabels } from './view.mts'
import { isErrnoException } from '../../../utils/errno.mts'
import { naturalCompare } from '../../../utils/sorts.mts'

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

export function reportText(value: string) {
  return stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ')
}

export function csvCell(value: string) {
  // Quoting alone does not prevent spreadsheets from evaluating formulas.
  const safe = /^\s*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function savings(before: number, after: number) {
  return before ? ((100 * (before - after)) / before).toFixed(1) : '0.0'
}

// Use decimal units in the terminal. Keep exact byte counts in JSON and CSV.
export function imageSize(bytes: number) {
  if (bytes < 1000) {
    return bytes + ' B'
  }
  const [unit, scale] =
    bytes >= 1e9 ? ['GB', 1e9] : bytes >= 1e6 ? ['MB', 1e6] : ['kB', 1e3]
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

export function csvPath(destination: string) {
  const file = path.resolve(
    destination.startsWith('~/')
      ? path.join(os.homedir(), destination.slice(2))
      : destination,
  )
  if (!/\.csv$/iu.test(file)) {
    throw new Error(reportLabels.extension)
  }
  return file
}

export async function saveImageCsv(
  rows: readonly ImageResult[],
  destination: string,
) {
  const file = csvPath(destination)
  try {
    await writeFile(file, imageCsv(rows), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (isErrnoException(error) && error.code === 'EEXIST') {
      throw new Error('That file exists. Choose a new CSV name.')
    }
    throw error
  }
  return file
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
  const detail = (index: number) => {
    const row = rows[index]!
    const bytes =
      row.before === row.after
        ? row.before + ' bytes'
        : `${row.before} → ${row.after} bytes`
    return reportText(`${row.file} · ${bytes} · ${row.message}`)
  }
  return { summary, headers: pad(headings), rows: cells.map(pad), detail }
}

export type ImageTable = ReturnType<typeof imageTable>

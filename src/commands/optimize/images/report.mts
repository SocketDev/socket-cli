import path from 'node:path'

import { naturalCompare } from '../../../utils/sorts.mts'
import {
  formatImageTable,
  savings,
} from '../../../utils/terminal/image-report.mts'
import {
  csvCell,
  reportText,
  saveCsv,
} from '../../../utils/terminal/report-csv.mts'

import type {
  ImageMode,
  ImageOperation,
} from '../../../utils/terminal/image-report.mts'

export {
  imageSize,
  imageKilobytes,
  savings,
} from '../../../utils/terminal/image-report.mts'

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
  mode: ImageMode = 'text',
) {
  return formatImageTable(
    rows,
    write,
    file => reportText(path.relative(root, file) || path.basename(file)),
    reportText,
    mode,
  )
}

export type ImageTable = ReturnType<typeof imageTable>
export type UpdateImage = (
  index: number,
  action: ImageOperation,
  folder?: string,
) => Promise<ImageTable>

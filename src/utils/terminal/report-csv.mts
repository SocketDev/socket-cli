import { writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { isErrnoException } from '../errno.mts'

export function reportText(value: string) {
  return stripVTControlCharacters(value).replace(/\p{Cc}/gu, ' ')
}

export function csvCell(value: string) {
  // Quoting alone does not prevent spreadsheets from evaluating formulas.
  const safe = /^\s*[=+@-]|^[\t\r\n]/u.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function reportCsv(
  headers: readonly string[],
  rows: Iterable<ReadonlyArray<string | number | null | undefined>>,
) {
  const lines = [headers.map(csvCell).join(',')]
  for (const row of rows) {
    lines.push(
      row
        .map(value =>
          typeof value === 'number' && Number.isFinite(value)
            ? String(value)
            : csvCell(String(value ?? '')),
        )
        .join(','),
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
    throw new Error('Choose a file ending in .csv.')
  }
  return file
}

export async function saveCsv(destination: string, csv: string) {
  const file = csvPath(destination)
  try {
    await writeFile(file, csv, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (isErrnoException(error) && error.code === 'EEXIST') {
      throw new Error('That file exists. Choose a new CSV name.')
    }
    throw error
  }
  return file
}

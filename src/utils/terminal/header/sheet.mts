import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'

// Rolldown copies both assets beside the bundle, including in the SEA archive.
export const highlightsFilename = 'highlights.generated.bin'
export const highlightsUrl = new URL(highlightsFilename, import.meta.url)
export const sheetFilename = 'sprites.generated.png'
export const sheetUrl = new URL(sheetFilename, import.meta.url)

export function highlightKey(
  part: 'shield' | 'word',
  base: number,
  overlay: number,
) {
  return `${part}:${base}:${overlay}`
}

export type HighlightEntry = {
  rates?: number[]
  start: number
  end: number
  indexBytes: number
  digest: string
  width: number
  height: number
}

// Read only the selected rate. A missing or stale cache leaves the live
// painter in charge. The caller can release the pixels after the upload.
export function readHighlights(
  entry: HighlightEntry | undefined,
  url = highlightsUrl,
) {
  if (!entry) {
    return undefined
  }
  const { digest, end, height, indexBytes, start, width } = entry
  try {
    const data = Buffer.allocUnsafe(end - start)
    const fd = openSync(url, 'r')
    try {
      if (readSync(fd, data, 0, data.length, start) !== data.length) {
        return undefined
      }
    } finally {
      closeSync(fd)
    }
    if (createHash('sha256').update(data).digest('hex') !== digest) {
      return undefined
    }
    const index: Record<string, number> = JSON.parse(
      data.toString('utf8', 0, indexBytes),
    )
    return { data: data.subarray(indexBytes), index, width, height }
  } catch {
    return undefined
  }
}

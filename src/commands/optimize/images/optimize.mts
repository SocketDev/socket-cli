import { createHash } from 'node:crypto'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'

import { optimizeLosslessPng } from './codecs/oxipng.mts'
import { pngSkipReason } from './codecs/png-format.mts'
import { readImageSource } from './codecs/read.mts'
import { checkSvg } from './codecs/svg.mts'
import { saveImageCopy, writeAssetAtomically } from './codecs/write.mts'
import { SvgSizeLimitError, assertSvgPixels } from './render.mts'
import { compareImageFiles } from './report.mts'
import { errorMessage } from '../../../utils/errors.mts'

import type { ImageResult } from './report.mts'

// Read titles and individual failures before the result becomes plain text.
export function imageErrorMessage(
  error: unknown,
  seen = new Set<unknown>(),
): string {
  if (typeof error === 'string') {
    return error
  }
  const title =
    error &&
    typeof error === 'object' &&
    'title' in error &&
    typeof error.title === 'string'
      ? error.title.trim()
      : ''
  const message = error instanceof Error ? error.message : errorMessage(error)
  const lines = [title, message !== title ? message : '']
  if (error instanceof AggregateError && !seen.has(error)) {
    seen.add(error)
    for (const part of error.errors) {
      if (!seen.has(part)) {
        lines.push('• ' + imageErrorMessage(part, seen))
      }
    }
    seen.delete(error)
  }
  return lines.filter(Boolean).join('\n') || errorMessage(error)
}

// Bind a confirmed save to the bytes that passed the preview. Keep neither
// the image nor its digest in the JSON report.
const checkedSources = new WeakMap<ImageResult, string>()

const ignored = new Set(['.git', '.hg', '.svn', 'node_modules'])
const extension = /\.(?:png|svg)$/iu

async function* imageFiles(root: string): AsyncGenerator<string | ImageResult> {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    yield {
      file: root,
      before: 0,
      after: 0,
      status: 'error',
      message: imageErrorMessage(error),
    }
    return
  }
  for (const entry of entries) {
    const file = path.join(root, entry.name)
    if (entry.isDirectory() && !ignored.has(entry.name)) {
      yield* imageFiles(file)
    } else if (entry.isFile() && extension.test(entry.name)) {
      yield file
    }
  }
}

export async function optimizeImage(
  file: string,
  write: boolean,
  preview?: ImageResult,
  copy?: { folder: string; root: string },
): Promise<ImageResult> {
  let before = 0
  try {
    const { size, source } = await readImageSource(file)
    before = size
    if (!source) {
      return {
        file,
        before,
        after: before,
        status: 'skipped',
        message: 'File exceeds 32 MiB.',
      }
    }
    if (
      preview &&
      (preview.file !== file ||
        checkedSources.get(preview) !==
          createHash('sha256').update(source).digest('hex'))
    ) {
      throw new Error('File changed since preview. Recheck it before saving.')
    }
    let candidate: Buffer
    if (file.toLowerCase().endsWith('.svg')) {
      const svg = checkSvg(source, true)
      if (typeof svg === 'string') {
        return {
          file,
          before,
          after: before,
          status: 'skipped',
          message: svg,
        }
      }
      if (svg !== source) {
        await assertSvgPixels(source, svg)
      }
      candidate = svg
    } else {
      const reason = pngSkipReason(source, true)
      if (
        reason ||
        source.readUInt32BE(16) * source.readUInt32BE(20) > 40_000_000
      ) {
        return {
          file,
          before,
          after: before,
          status: 'skipped',
          message: reason ?? 'The PNG has more than 40 million pixels.',
        }
      }
      candidate = await optimizeLosslessPng(source)
    }
    if (candidate.length >= before) {
      return {
        file,
        before,
        after: before,
        status: 'unchanged',
        message: 'No smaller verified file.',
      }
    }
    if (copy) {
      await saveImageCopy(
        copy.folder,
        path.relative(copy.root, file) || path.basename(file),
        candidate,
      )
    } else if (write) {
      await writeAssetAtomically(file, candidate, source)
    }
    const result: ImageResult = {
      file,
      before,
      after: candidate.length,
      status: write ? 'saved' : 'preview',
      message: '0 changed pixels',
    }
    if (!write) {
      checkedSources.set(
        result,
        createHash('sha256').update(source).digest('hex'),
      )
    }
    return result
  } catch (error) {
    return {
      file,
      before,
      after: before,
      status: error instanceof SvgSizeLimitError ? 'skipped' : 'error',
      message: imageErrorMessage(error),
    }
  }
}

export async function optimizeImages(
  target: string,
  write: boolean,
  onImage?: (count: number) => void,
) {
  const root = path.resolve(target)
  const stat = await lstat(root)
  if (stat.isSymbolicLink()) {
    throw new Error('Choose a file or folder, not a symlink.')
  }
  const resolved = await realpath(root)
  if (stat.isFile() && extension.test(root)) {
    onImage?.(1)
    return [await optimizeImage(resolved, write)]
  }
  if (!stat.isDirectory()) {
    throw new Error('Choose a PNG, an SVG or a folder.')
  }
  const rows: ImageResult[] = []
  // Limit memory to one pair of decoded images at a time.
  let count = 0
  for await (const file of imageFiles(resolved)) {
    if (typeof file === 'string') {
      onImage?.(++count)
      rows.push(await optimizeImage(file, write))
    } else {
      rows.push(file)
    }
  }
  return rows.sort(compareImageFiles)
}

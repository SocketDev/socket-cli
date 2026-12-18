import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'

import { optimizeLosslessPng } from './codecs/oxipng.mts'
import { isSimplePng } from './codecs/png-format.mts'
import { svgCandidate } from './codecs/svg.mts'
import { writeAssetAtomically } from './codecs/write.mts'
import { SvgSizeLimitError, assertSvgPixels } from './render.mts'
import { compareImageFiles } from './report.mts'
import { errorMessage } from '../../../utils/errors.mts'

import type { ImageResult } from './report.mts'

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
      message: errorMessage(error),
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
): Promise<ImageResult> {
  let before = 0
  try {
    const stat = await lstat(file)
    before = stat.size
    if (!stat.isFile() || (await realpath(file)) !== file) {
      throw new Error('Expected a regular file without symlinks.')
    }
    if (before > 32 * 1024 * 1024) {
      return {
        file,
        before,
        after: before,
        status: 'skipped',
        message: 'File exceeds 32 MiB.',
      }
    }
    const source = await readFile(file)
    let candidate: Buffer
    if (file.toLowerCase().endsWith('.svg')) {
      const svg = svgCandidate(source, true)
      if (!svg) {
        return {
          file,
          before,
          after: before,
          status: 'skipped',
          message: 'SVG needs a feature the pixel check cannot verify.',
        }
      }
      if (svg !== source) {
        await assertSvgPixels(source, svg)
      }
      candidate = svg
    } else {
      if (
        !isSimplePng(source, { keepBackground: true }) ||
        source.readUInt32BE(16) * source.readUInt32BE(20) > 40_000_000
      ) {
        return {
          file,
          before,
          after: before,
          status: 'skipped',
          message:
            'PNG size, animation, bit depth or metadata cannot be verified.',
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
    if (write) {
      // A slow encode must not clobber edits made during the scan.
      if (
        (await realpath(file)) !== file ||
        !(await readFile(file)).equals(source)
      ) {
        throw new Error('File changed during the scan. Try again.')
      }
      await writeAssetAtomically(file, candidate)
    }
    return {
      file,
      before,
      after: candidate.length,
      status: write ? 'saved' : 'preview',
      message: '0 changed pixels',
    }
  } catch (error) {
    return {
      file,
      before,
      after: before,
      status: error instanceof SvgSizeLimitError ? 'skipped' : 'error',
      message: errorMessage(error),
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

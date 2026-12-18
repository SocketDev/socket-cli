import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { ssim } from '@blazediff/ssim'

import { decodePixels, diffPixels } from './pixels.mts'
import {
  PngQualityError,
  isSimplePng,
  samePngDisplayMetadata,
} from '../../src/commands/optimize/images/codecs/png-format.mts'

import type { Image } from '@blazediff/ssim'

const run = promisify(execFile)
const slimdeer = fileURLToPath(
  new URL('../bin/slimdeer.js', import.meta.resolve('oxlint-plugin-slimdeer')),
)

export { decodePixels } from './pixels.mts'

// SSIM converts RGB to luminance. Measuring each channel as opaque gray also checks alpha.
function channelImage({ data, height, width }: Image, channel: number): Image {
  const gray = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i += 4) {
    gray.fill(data[i + channel]!, i, i + 3)
    gray[i + 3] = 255
  }
  return { width, height, data: gray }
}

export async function samePngAppearance(
  original: Image,
  candidate: Image,
): Promise<boolean> {
  const { height, width } = original
  if (
    width !== candidate.width ||
    height !== candidate.height ||
    original.data.length !== width * height * 4 ||
    original.data.length !== candidate.data.length
  ) {
    return false
  }
  if (original.data.every((value, i) => value === candidate.data[i])) {
    return true
  }
  for (let channel = 0; channel < 4; channel += 1) {
    const result = ssim(
      channelImage(original, channel),
      channelImage(candidate, channel),
      { windowSize: Math.min(width, height, 11) },
    )
    if (result.kind !== 'compared' || !(result.score >= 0.99)) {
      return false
    }
  }
  const result = await diffPixels(original, candidate, 0.05)
  return result.kind === 'compared' && result.count === 0
}

export async function optimizePerceptualPng(source: Buffer): Promise<Buffer> {
  // Slimdeer's WASM encoder accepts at most 40 megapixels.
  if (
    !isSimplePng(source) ||
    source.readUInt32BE(16) * source.readUInt32BE(20) > 40_000_000
  ) {
    return source
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'socket-png-'))
  try {
    const input = path.join(dir, 'original.png')
    const output = path.join(dir, 'candidate.png')
    await writeFile(input, source)
    let original: Image | undefined
    let rejection: PngQualityError | undefined
    // Each quality target is tried only after the previous candidate fails.
    /* eslint-disable no-await-in-loop */
    for (const target of [70, 75, 80, 85, 90, 95, 100]) {
      await run(
        process.execPath,
        [slimdeer, input, '-o', output, '--target', String(target)],
        { cwd: dir },
      )
      const candidate = await readFile(output)
      if (candidate.length >= source.length) {
        continue
      }
      original ??= await decodePixels(source)
      let pixels: Image
      try {
        if (!samePngDisplayMetadata(source, candidate)) {
          continue
        }
        pixels = await decodePixels(candidate)
      } catch (cause) {
        rejection = new PngQualityError('Cannot read Slimdeer candidate.', {
          cause,
        })
        continue
      }
      if (await samePngAppearance(original, pixels)) {
        return candidate
      }
      rejection = new PngQualityError(
        'Slimdeer candidate failed the visual checks.',
      )
    }
    /* eslint-enable no-await-in-loop */
    if (rejection) {
      throw rejection
    }
    return source
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}

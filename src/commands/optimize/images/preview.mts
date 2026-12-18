import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'

import { decodePngRgba } from './codecs/oxipng.mts'
import { isStaticPng } from './codecs/png-format.mts'
import { loadSvgRenderer, renderSvg } from './render.mts'
import { resizePixels } from '../../../utils/terminal/image-pixels.mts'

import type { Pixels } from '../../../utils/terminal/image-pixels.mts'

const maxFileBytes = 32 * 1024 * 1024
const maxPixels = 16_000_000
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export type ImageThumbnail = Pixels & {
  originalWidth: number
  originalHeight: number
}
export type ImagePreviewSource = (
  file: string,
) => Promise<ImageThumbnail | undefined>

export async function loadImagePreview(file: string) {
  if ((await realpath(file)) !== file) {
    return undefined
  }
  const handle = await open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxFileBytes) {
      return undefined
    }
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    return bytesRead === bytes.length ? await imageThumbnail(bytes) : undefined
  } finally {
    await handle.close()
  }
}

export async function imageThumbnail(source: Buffer) {
  let image: Pixels
  if (source.subarray(0, 8).equals(pngSignature)) {
    if (
      source.length < 33 ||
      source.readUInt32BE(16) * source.readUInt32BE(20) > maxPixels ||
      source.readUInt32BE(16) === 0 ||
      source.readUInt32BE(20) === 0 ||
      !isStaticPng(source)
    ) {
      return undefined
    }
    image = decodePngRgba(source)
  } else {
    await loadSvgRenderer()
    const { height, pixels, width } = renderSvg(source, 1)
    image = { data: pixels, width, height }
  }
  const scale = Math.min(1, 96 / Math.max(image.width, image.height))
  return {
    ...resizePixels(
      image,
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    ),
    originalWidth: image.width,
    originalHeight: image.height,
  }
}

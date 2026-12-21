import { decodePngRgba } from './codecs/oxipng.mts'
import { isStaticPng } from './codecs/png-format.mts'
import { readImageSource } from './codecs/read.mts'
import { checkSvg } from './codecs/svg.mts'
import { loadSvgRenderer, renderSvg } from './render.mts'
import { resizePixels } from '../../../utils/terminal/image-pixels.mts'

import type { Pixels } from '../../../utils/terminal/image-pixels.mts'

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
  const { source } = await readImageSource(file)
  if (!source) {
    return undefined
  }
  // Don't turn an unsupported SVG into a misleading partial preview.
  if (
    file.toLowerCase().endsWith('.svg')
      ? typeof checkSvg(source, true) === 'string'
      : !source.subarray(0, 8).equals(pngSignature)
  ) {
    return undefined
  }
  return await imageThumbnail(source)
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

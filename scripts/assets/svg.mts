import { svgCandidate } from './codecs/svg.mts'

export {
  minifySvg,
  needsOriginalMarkup,
} from './codecs/svg.mts'

export async function optimizeSvgAsset(source: Buffer): Promise<Buffer> {
  const candidate = svgCandidate(source)
  if (!candidate || candidate === source) {
    return source
  }
  const { assertSameSvgPixels } = await import('./pixels.mts')
  await assertSameSvgPixels(source, candidate)
  return candidate
}

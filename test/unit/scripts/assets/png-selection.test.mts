import { encodePng } from '@termless/core'
import { beforeEach, expect, it, vi } from 'vitest'

import { optimizePerceptualPng } from '../../../../scripts/assets/png.mts'
import { optimizeAsset } from '../../../../scripts/assets/run.mts'
import { optimizeLosslessPng } from '../../../../src/commands/optimize/images/codecs/oxipng.mts'
import { PngQualityError } from '../../../../src/commands/optimize/images/codecs/png-format.mts'

vi.mock('../../../../src/commands/optimize/images/codecs/oxipng.mts', () => ({
  optimizeLosslessPng: vi.fn(),
}))
vi.mock('../../../../scripts/assets/png.mts', () => ({
  optimizePerceptualPng: vi.fn(),
}))

const source = Buffer.from(
  encodePng({ width: 1, height: 1, data: Uint8Array.of(10, 20, 30, 255) }),
)
const lossless = vi.mocked(optimizeLosslessPng)
const slimdeer = vi.mocked(optimizePerceptualPng)
const select = () => optimizeAsset('logo.png', source, false)

beforeEach(() => vi.resetAllMocks())

it.each(['oxipng', 'slimdeer'])(
  'keeps the other verified result when %s fails its quality gate',
  async rejected => {
    const [invalid, valid] =
      rejected === 'oxipng' ? [lossless, slimdeer] : [slimdeer, lossless]
    invalid.mockRejectedValue(new PngQualityError('Pixels changed'))
    const verified = Buffer.alloc(19)
    valid.mockResolvedValue(verified)
    expect(await select()).toBe(verified)
    expect(invalid).toHaveBeenCalledWith(source)
    expect(valid).toHaveBeenCalledWith(source)
  },
)

it.each([
  [16, 19],
  [19, 16],
  [16, 16],
])(
  'compares verified sizes %i and %i, favoring lossless on a tie',
  async (a, b) => {
    const exact = Buffer.alloc(a)
    const perceptual = Buffer.alloc(b)
    lossless.mockResolvedValue(exact)
    slimdeer.mockResolvedValue(perceptual)
    expect(await select()).toBe(a <= b ? exact : perceptual)
  },
)

it('reports the quality failure when neither encoder offers verified savings', async () => {
  const failure = new PngQualityError('Changed alpha')
  lossless.mockResolvedValue(source)
  slimdeer.mockRejectedValue(failure)
  await expect(select()).rejects.toBe(failure)
  lossless.mockRejectedValue(new PngQualityError('Changed dimensions'))
  await expect(select()).rejects.toBe(failure)
})

it('reports a tool error even when the other encoder has a usable result', async () => {
  lossless.mockResolvedValue(Buffer.alloc(12))
  const failure = new Error('Cannot start encoder')
  slimdeer.mockRejectedValue(failure)
  await expect(select()).rejects.toBe(failure)
})

it('keeps each pixel in the help reference strips', async () => {
  lossless.mockResolvedValue(source)
  slimdeer.mockResolvedValue(Buffer.alloc(1))
  const result = await optimizeAsset(
    'test/fixtures/help/light.png',
    source,
    false,
  )
  expect(result).toBe(source)
  expect(slimdeer).not.toHaveBeenCalled()
})

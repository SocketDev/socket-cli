import { crc32, deflateSync } from 'node:zlib'

import sharp from 'sharp'
import { expect, it } from 'vitest'

import {
  decodePixels,
  optimizePerceptualPng,
  samePngAppearance,
} from '../../../../scripts/assets/png.mts'
import {
  isSimplePng,
  isSlimdeerPng,
  samePngDisplayMetadata,
} from '../../../../src/commands/optimize/images/codecs/png-format.mts'

function chunk(type: string, bytes: Buffer) {
  const chunk = Buffer.alloc(bytes.length + 12)
  chunk.writeUInt32BE(bytes.length)
  chunk.write(type, 4)
  bytes.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

function samplePng(...metadata: Buffer[]) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(64, 0)
  header.writeUInt32BE(64, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...metadata,
    chunk('IDAT', deflateSync(Buffer.alloc(64 * (64 * 3 + 1)), { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

it('compresses a PNG, checks its decoded pixels, and skips re-encoding its output', async () => {
  const source = samplePng()
  const optimized = await optimizePerceptualPng(source)
  expect(optimized.length).toBeLessThan(source.length)
  expect(isSlimdeerPng(optimized)).toBe(true)
  expect((await decodePixels(optimized)).data).toEqual(
    (await decodePixels(source)).data,
  )
  expect(await optimizePerceptualPng(optimized)).toBe(optimized)
})

it('keeps color intent and physical pixel size when comparing candidates', async () => {
  const source = samplePng(
    chunk('sRGB', Buffer.from([1])),
    chunk('pHYs', Buffer.from('00000ec400000ec401', 'hex')),
  )
  expect(isSimplePng(source)).toBe(true)
  expect(samePngDisplayMetadata(source, samplePng())).toBe(false)
  const optimized = await optimizePerceptualPng(source)
  expect(samePngDisplayMetadata(source, optimized)).toBe(true)
  // A metadata mismatch can require starting Slimdeer for all seven targets.
}, 30_000)

it('preserves the source profile and skips images a single RGBA8 frame cannot verify', async () => {
  const png = await sharp({
    create: { width: 20, height: 20, channels: 4, background: 'white' },
  })
    .withIccProfile('p3')
    .png()
    .toBuffer()
  expect(isSimplePng(png)).toBe(false)
  expect(await optimizePerceptualPng(png)).toBe(png)
})

it('rejects a local pixel change, a changed alpha channel, and a dimension mismatch', async () => {
  const width = 128
  const height = 128
  const original = {
    width,
    height,
    data: Buffer.alloc(width * height * 4, 255),
  }
  const changed = Buffer.from(original.data)
  changed.fill(0, 0, 3)
  expect(
    await samePngAppearance(original, { width, height, data: changed }),
  ).toBe(false)
  changed.fill(255)
  for (let i = 3; i < changed.length; i += 4) {
    changed[i] = 180
  }
  expect(
    await samePngAppearance(original, { width, height, data: changed }),
  ).toBe(false)
  expect(await samePngAppearance(original, { ...original, width: 64 })).toBe(
    false,
  )
  changed.fill(255)
  changed[0] = 254
  expect(
    await samePngAppearance(original, { width, height, data: changed }),
  ).toBe(true)
})

it('only accepts PNG backgrounds when the encoder keeps them intact', () => {
  const white = samplePng(chunk('bKGD', Buffer.from('00ff00ff00ff', 'hex')))
  const black = samplePng(chunk('bKGD', Buffer.alloc(6)))
  expect(isSimplePng(white)).toBe(false)
  expect(isSimplePng(white, { keepBackground: true })).toBe(true)
  expect(samePngDisplayMetadata(white, black)).toBe(false)
  expect(samePngDisplayMetadata(white, samplePng())).toBe(false)
  expect(samePngDisplayMetadata(white, white)).toBe(true)
})

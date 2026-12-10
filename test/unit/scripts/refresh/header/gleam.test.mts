import { readFileSync } from 'node:fs'

import { decodePngRgba, encodePng } from '@termless/core'
import { expect, it } from 'vitest'

import { assertSamePngPixels } from '../../../../../scripts/assets/oxipng.mts'
import {
  buildHeaderSprites,
  gleamFrames,
  headerSources,
} from '../../../../../scripts/refresh/header/gleam.mts'
import artwork from '../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}

const alpha = (data: Uint8Array) => data.filter((_, i) => i % 4 === 3)

const solidFrame = (width: number, color: readonly number[]) =>
  encodePng({
    width,
    height: 1,
    data: Uint8Array.from({ length: width * 4 }, (_, i) => color[i % 4]!),
  })

it('ships the same shield-to-wordmark sweep that the frame renderer produces', () => {
  const [full, pixelated, dotted] = headerSources.map(source =>
    readFileSync(new URL(`../../../../../${source}`, import.meta.url)),
  )
  const { dots, sheet, ...layout } = buildHeaderSprites(
    full!,
    pixelated!,
    dotted!,
  )
  expect(artwork).toMatchObject(layout)
  for (const [original, encoded] of [
    [dots, artwork.dots],
    [sheet, artwork.sheet],
  ] as const) {
    const shipped = Buffer.from(encoded, 'base64')
    assertSamePngPixels(original, shipped)
    expect(shipped.byteLength).toBeLessThan(original.byteLength)
  }
  const frames = gleamFrames(decodePngRgba(Buffer.from(artwork.dots, 'base64')))
  const first = frames[0]!
  expect(frames.at(-1)!.data).toEqual(first.data)
  // Both the shield and the empty space behind it keep their opacity.
  const restingAlpha = alpha(first.data)
  expect(restingAlpha).toContain(0)
  expect(restingAlpha).toContain(255)
  for (const frame of frames) {
    expect(alpha(frame.data)).toEqual(restingAlpha)
  }

  // Check the moving pixels on the shield, middle letters, and final t.
  for (const [index, left, right] of [
    [4, 0, 44],
    [12, 90, 135],
    [22, 205, 235],
  ] as const) {
    const frame = frames[index]!
    const columns = []
    for (let i = 0; i < frame.data.length; i += 4) {
      if (
        [0, 1, 2].some(
          channel =>
            Math.abs(frame.data[i + channel]! - first.data[i + channel]!) > 30,
        )
      ) {
        columns.push((i / 4) % frame.width)
      }
    }
    expect(columns.length).toBeGreaterThan(0)
    expect(Math.min(...columns)).toBeGreaterThanOrEqual(left)
    expect(Math.max(...columns)).toBeLessThanOrEqual(right)
  }
})

it('wipes from full artwork to dots with a moving pixelated band', () => {
  const width = 96
  const full = [210, 10, 30, 255]
  const pixelated = [10, 120, 40, 255]
  const dotted = [20, 30, 220, 255]
  const { introFrames, sheet } = buildHeaderSprites(
    solidFrame(width, full),
    solidFrame(width, pixelated),
    solidFrame(width, dotted),
  )
  const { data } = decodePngRgba(sheet)
  const pixel = (frame: number, column: number) => {
    const offset = (frame * width + column) * 4
    return Array.from(data.subarray(offset, offset + 4))
  }
  expect(pixel(0, 0)).toEqual(full)
  expect(pixel(0, width - 1)).toEqual(full)
  const middle = Math.floor(introFrames / 2)
  expect(pixel(middle, 0)).toEqual(dotted)
  expect(pixel(middle, 52)).toEqual(pixelated)
  expect(pixel(middle, width - 1)).toEqual(full)
  expect(pixel(introFrames - 1, 0)).toEqual(dotted)
  expect(pixel(introFrames - 1, width - 1)).toEqual(dotted)
})

it('requires the three source images to use the same canvas', () => {
  const transparent = [0, 0, 0, 0]
  const full = solidFrame(4, transparent)
  const pixelated = solidFrame(2, transparent)
  expect(() => buildHeaderSprites(full, pixelated, full)).toThrow(
    'Header source images must have the same dimensions.',
  )
})

it('rejects changes to the dimensions, color, or alpha', () => {
  const data = Uint8Array.of(20, 40, 60, 255, 80, 100, 120, 128)
  const original = encodePng({ width: 2, height: 1, data })
  expect(() =>
    assertSamePngPixels(original, encodePng({ width: 1, height: 2, data })),
  ).toThrow('dimensions')
  for (const channel of [0, 1, 2, 3]) {
    const changed = data.slice()
    changed[channel] = changed[channel]! - 1
    expect(() =>
      assertSamePngPixels(
        original,
        encodePng({ width: 2, height: 1, data: changed }),
      ),
    ).toThrow('pixel data')
  }
})

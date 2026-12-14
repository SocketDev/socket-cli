import { expect, it } from 'vitest'

import {
  createMaskReader,
  decodeMaskBlock,
} from '../../../../../../src/utils/terminal/header/light.mts'

it('restores signed changes per pixel and leaves a short final block intact', () => {
  const target = new Uint8Array(6)
  // Start with two pixels. The first goes down twice and the second wraps.
  decodeMaskBlock(Uint8Array.of(5, 255, 3, 255, 255, 1, 1), 2, target)
  expect(target).toEqual(Uint8Array.of(5, 255, 4, 0, 2, 2))
  decodeMaskBlock(Uint8Array.of(10, 20, 0), 2, target.subarray(0, 2))
  expect(target.subarray(0, 2)).toEqual(Uint8Array.of(10, 20))
})

it('shares a block between frames and decodes a short last block', () => {
  const calls: number[] = []
  const read = createMaskReader(2, 3, block => {
    calls.push(block)
    return block === 0 ? Uint8Array.of(10, 1, 2) : Uint8Array.of(15, 0)
  })
  expect(read(0, 1)[0]).toBe(10)
  expect(read(1, 1)[0]).toBe(12)
  expect(read(2, 1)[0]).toBe(15)
  expect(read(0, 1)[0]).toBe(10)
  expect(calls).toEqual([0, 1, 0])
})

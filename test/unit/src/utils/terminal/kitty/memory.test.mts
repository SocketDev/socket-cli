import { expect, it } from 'vitest'

import {
  shareImage,
  sharedImageName,
} from '../../../../../../src/utils/terminal/kitty/memory.mts'

it('uses a short single-component memory name on the wire', () => {
  const name = sharedImageName()
  expect(name).toMatch(/^\/s[\w-]{16}$/u)
  expect(Buffer.from(name).toString('base64')).toHaveLength(24)
})

it('does not create an empty object', () => {
  expect(shareImage(Buffer.alloc(0))).toBeUndefined()
})

it.skipIf(
  process.platform !== 'darwin' || !process.getBuiltinModule?.('node:ffi'),
)('removes unclaimed shared memory once and drops its exit listener', () => {
  const count = process.listenerCount('exit')
  const image = shareImage(Buffer.from('image'))
  try {
    expect(image?.name).toMatch(/^\/s[\w-]{16}$/u)
    expect(process.listenerCount('exit')).toBe(count + 1)
    expect(image!.release()).toBe(false)
    expect(process.listenerCount('exit')).toBe(count)
  } finally {
    image?.release()
  }
})

it.skipIf(
  process.platform !== 'darwin' || !process.getBuiltinModule?.('node:ffi'),
)(
  'releases overlapping transfers independently and can start another sweep',
  () => {
    const count = process.listenerCount('exit')
    const frames = Array.from(
      { length: 4 },
      () => shareImage(Buffer.from('pixels'))!,
    )
    try {
      expect(new Set(frames.map(frame => frame.name)).size).toBe(4)
      expect(frames[2]!.release()).toBe(false)
      expect(frames[2]!.release()).toBe(false)
      expect(process.listenerCount('exit')).toBe(count + 3)
      expect(frames[0]!.release()).toBe(false)
    } finally {
      for (const frame of frames) {
        frame?.release()
      }
    }
    expect(shareImage(Buffer.from('next'))?.release()).toBe(false)
    expect(process.listenerCount('exit')).toBe(count)
  },
)

import { expect, it } from 'vitest'

import { shareImage } from '../../../../../../src/utils/terminal/kitty/memory.mts'

it('does not create an empty object', () => {
  expect(shareImage(Buffer.alloc(0))).toBeUndefined()
})

it.skipIf(
  process.platform !== 'darwin' || !process.getBuiltinModule?.('node:ffi'),
)('removes unclaimed shared memory once and drops its exit listener', () => {
  const count = process.listenerCount('exit')
  const image = shareImage(Buffer.from('image'))
  try {
    expect(image?.name).toMatch(/^\/socket-[0-9a-f]{20}$/u)
    expect(process.listenerCount('exit')).toBe(count + 1)
    expect(image!.release()).toBe(false)
    expect(process.listenerCount('exit')).toBe(count)
  } finally {
    image?.release()
  }
})

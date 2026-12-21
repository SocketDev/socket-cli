import { closeSync, fstatSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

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

it.skipIf(process.platform !== 'darwin')(
  'falls back when the runtime has no FFI module',
  () => {
    const getBuiltinModule = process.getBuiltinModule.bind(process)
    const lookup = vi
      .spyOn(process, 'getBuiltinModule')
      .mockImplementation(name =>
        name === 'node:ffi' ? undefined : getBuiltinModule(name),
      )
    try {
      expect(shareImage(Buffer.from('image'))).toBeUndefined()
    } finally {
      lookup.mockRestore()
    }
  },
)

it
  .skipIf(process.platform !== 'darwin')
  .for(['open throws', 'open fails', 'invalid fd', 'mmap fails', 'copy fails'])(
  'releases native resources when shared image %s',
  (failure, { onTestFinished }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'socket-kitty-fixture-'))
    const fd = openSync(path.join(root, 'image'), 'w+')
    onTestFinished(() => {
      try {
        closeSync(fd)
      } catch (error) {
        if (
          !(error instanceof Error) ||
          Reflect.get(error, 'code') !== 'EBADF'
        ) {
          throw error
        }
      } finally {
        rmSync(root, { force: true, recursive: true })
      }
    })
    const dlclose = vi.fn()
    const shmUnlink = vi.fn(() => 0)
    const munmap = vi.fn(() => 0)
    const memcpy = vi.fn(() => {
      throw new Error('copy rejected')
    })
    const getBuiltinModule = process.getBuiltinModule.bind(process)
    const lookup = vi
      .spyOn(process, 'getBuiltinModule')
      .mockImplementation(name => {
        if (name !== 'node:ffi') {
          return getBuiltinModule(name)
        }
        return {
          dlclose,
          dlopen: () => ({
            lib: {},
            functions: {
              __shm_open() {
                if (failure === 'open throws') {
                  throw new Error('shared memory unavailable')
                }
                if (failure === 'invalid fd') {
                  return 2 ** 30
                }
                return failure === 'open fails' ? -1 : fd
              },
              memcpy,
              mmap: () => (failure === 'mmap fails' ? 0n : 123n),
              munmap,
              shm_unlink: shmUnlink,
            },
          }),
        }
      })
    const count = process.listenerCount('exit')
    try {
      expect(shareImage(Buffer.from('image'))).toBeUndefined()
      expect(dlclose).toHaveBeenCalledOnce()
      expect(process.listenerCount('exit')).toBe(count)
      if (failure === 'mmap fails' || failure === 'copy fails') {
        expect(shmUnlink).toHaveBeenCalledOnce()
        expect(() => fstatSync(fd)).toThrow()
      } else if (failure === 'invalid fd') {
        expect(shmUnlink).toHaveBeenCalledOnce()
      } else {
        expect(shmUnlink).not.toHaveBeenCalled()
      }
      expect(munmap).toHaveBeenCalledTimes(failure === 'copy fails' ? 1 : 0)
    } finally {
      lookup.mockRestore()
    }
  },
)

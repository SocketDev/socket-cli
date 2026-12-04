import { afterEach, describe, expect, it, vi } from 'vitest'

const previousArgv = process.argv
const previousNodeOptions = process.env['NODE_OPTIONS']

afterEach(() => {
  process.argv = previousArgv
  if (previousNodeOptions === undefined) {
    delete process.env['NODE_OPTIONS']
  } else {
    process.env['NODE_OPTIONS'] = previousNodeOptions
  }
  vi.resetModules()
})

describe('heap sizing flags', () => {
  it.each([
    [512, 4],
    [513, 8],
    [1024, 8],
    [1025, 16],
    [2048, 16],
    [2049, 32],
    [4096, 32],
    [4097, 64],
    [8192, 64],
    [8193, 104],
  ])(
    'scales the semi-space limit for a %i MiB old-space cap',
    async (oldSpace, expected) => {
      process.argv = [process.execPath, 'flags.test.mts']
      process.env['NODE_OPTIONS'] = `--max-old-space-size=${oldSpace}`
      vi.resetModules()
      const { getMaxOldSpaceSizeFlag, getMaxSemiSpaceSizeFlag } = await import(
        '../../../src/flags.mts'
      )

      expect(getMaxOldSpaceSizeFlag()).toBe(oldSpace)
      expect(getMaxSemiSpaceSizeFlag()).toBe(expected)
    },
  )
})

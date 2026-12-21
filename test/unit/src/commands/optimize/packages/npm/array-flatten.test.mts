/**
 * @file Tests for @socketregistry/array-flatten npm package override.
 */
import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: flattenLegacy,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)
const flatten = flattenLegacy?.flatten

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  // array-flatten v3 unit tests.
  // https://github.com/blakeembrey/array-flatten/blob/v3.0.0/src/index.spec.ts
  describe('v3 API', () => {
    it('should flatten an array', () => {
      const result = flatten([1, [2, [3, [4, [5]]], 6, [[7], 8], 9], 10])

      expect(result).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    })

    it('should work with array-like', () => {
      const result = flatten('test')

      expect(result).toEqual(['t', 'e', 's', 't'])
    })

    it('should work with readonly array', () => {
      const input = [1, [2, [3, [4]]]] as const
      const result = flatten(input)

      expect(result).toEqual([1, 2, 3, 4])
    })

    it('should work with arguments', () => {
      const result = flatten(
        (function () {
          return arguments
        })(),
      )

      expect(result).toEqual([])
    })

    it('should work with mixed types', () => {
      // eslint-disable-next-line unicorn/consistent-function-scoping
      const fn = (x: string) => x
      const input = [1, ['test', [fn, [true]]]]
      const result = flatten(input)

      expect(result).toEqual([1, 'test', fn, true])
    })

    it('should work with tuples', () => {
      const input: [number, [number, number], [number]] = [1, [1, 2], [3]]
      const result = flatten(input)

      expect(result).toEqual([1, 1, 2, 3])
    })
  })

  // array-flatten v2 unit tests.
  // https://github.com/blakeembrey/array-flatten/blob/v2.1.2/test.js
  describe('v2 API', () => {
    describe('flatten', () => {
      it('should flatten an array', () => {
        const result = flattenLegacy([
          1,
          [2, [3, [4, [5]]], 6, [[7], 8], 9],
          10,
        ])

        expect(result).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      })

      it('should throw on non-array', () => {
        expect(() => {
          flattenLegacy('test')
        }).toThrow(TypeError)
      })

      it('should work with non-array', () => {
        const result = flattenLegacy.from('test')

        expect(result).toEqual(['t', 'e', 's', 't'])
      })
    })

    describe('depth', () => {
      it('should flatten an array to a specific depth', () => {
        const result = flattenLegacy.depth([1, [2, [3], 4], 5], 1)

        expect(result).toEqual([1, 2, [3], 4, 5])
      })

      it('should clone an array when no depth is specified', () => {
        const array = [1, [2, 3]]
        const clone = flattenLegacy.depth(array, 0)

        expect(clone !== array).toBe(true)
        expect(clone).toEqual(array)
      })

      it('should throw on non-array', () => {
        expect(() => {
          flattenLegacy.depth('test', 10)
        }).toThrow(TypeError)
      })

      it('should throw on non-numeric depth', () => {
        expect(() => {
          flattenLegacy.fromDepth('test', 'test')
        }).toThrow(TypeError)
      })

      it('should work with "from"', () => {
        const result = flattenLegacy.fromDepth('test', 1)

        expect(result).toEqual(['t', 'e', 's', 't'])
      })
    })
  })

  // array-flatten v1 unit tests.
  // https://github.com/blakeembrey/array-flatten/blob/v1.1.1/test.js
  describe('v1 API', () => {
    it('should flatten an array', () => {
      const res = flattenLegacy([1, [2, [3, [4, [5]]], 6, [[7], 8], 9], 10])

      expect(res).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    })

    it('should flatten an array to a specific depth', () => {
      const res = flattenLegacy([1, [2, [3], 4], 5], 1)

      expect(res).toEqual([1, 2, [3], 4, 5])
    })

    it('should clone an array when no depth is specified', () => {
      const array = [1, [2, 3]]
      const clone = flattenLegacy(array, 0)

      expect(clone !== array).toBe(true)
      expect(clone).toEqual(array)
    })

    it('fills holes with undefined, even in nested arrays', () => {
      const sparse = [1]
      sparse[2] = 3
      expect(flattenLegacy(sparse)).toStrictEqual([1, undefined, 3])
      expect(flattenLegacy([sparse], 1)).toStrictEqual([1, undefined, 3])
    })

    it('accepts one-arg array-likes like v1', () => {
      function grab(...values: unknown[]) {
        void values
        // eslint-disable-next-line prefer-rest-params
        return arguments
      }
      expect(flattenLegacy(grab(1, [2], 3))).toEqual([1, 2, 3])
    })

    it('still rejects non-array-likes like v2', () => {
      expect(() => flattenLegacy({})).toThrow(TypeError)
    })
  })
})

it.skipIf(skip)('rejects a non-numeric depth without coercing it', () => {
  expect(() => flattenLegacy.depth([[1]], '1')).toThrow(
    'Expected the depth to be a number',
  )
})

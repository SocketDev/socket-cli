/**
 * @file Tests for array.prototype.filter NPM package override. Ported 1:1 from
 *   upstream v1.0.4 (28594fd0b9640eb92bf62598265ed4c4dcbbb32e):
 *   https://github.com/es-shims/Array.prototype.filter/blob/28594fd0b9640eb92bf62598265ed4c4dcbbb32e/test/tests.js.
 */

import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: filter,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

const truthy = () => true
const oddIndexes = (_x: unknown, i: number) => i % 2 !== 0

const canDistinguishSparseFromUndefined = 0 in [undefined]
const undefinedIfNoSparseBug = canDistinguishSparseFromUndefined
  ? undefined
  : {
      valueOf() {
        return 0
      },
    }

const createArrayLikeFromArray = (arr: unknown[]) => {
  const o: Record<string, unknown> = {}
  for (let i = 0; i < arr.length; i += 1) {
    if (i in arr) {
      o[i] = arr[i]
    }
  }
  o['length'] = arr.length
  return o
}

const getTestArr = () => {
  const arr: unknown[] = [
    2,
    3,
    4,
    undefinedIfNoSparseBug,
    true,
    'hej',
    undefined,
    false,
    0,
  ]
  delete arr[1]
  return arr
}

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('throws when a non-function is provided', () => {
    const nonFunctions = [
      undefined,
      undefined,
      true,
      false,
      0,
      42,
      NaN,
      Infinity,
      '',
      'foo',
      [],
      {},
      /a/g,
    ]
    for (let i = 0, { length } = nonFunctions; i < length; i += 1) {
      const nonFunction = nonFunctions[i]
      expect(() => filter([], nonFunction)).toThrow(TypeError)
    }
  })

  it('does not change the array it is called on', () => {
    const arr = getTestArr()
    const copy = getTestArr()
    filter(arr, truthy)
    expect(arr).toEqual(copy)

    const arrayLike = createArrayLikeFromArray(arr)
    filter(arrayLike, truthy)
    expect(arrayLike).toEqual(createArrayLikeFromArray(copy))
  })

  it('properly filters according to the callback', () => {
    const expected = [undefinedIfNoSparseBug, 'hej', false]

    const result = filter(getTestArr(), oddIndexes)
    expect(result).toEqual(expected)

    const arrayLikeResult = filter(
      createArrayLikeFromArray(getTestArr()),
      oddIndexes,
    )
    expect(arrayLikeResult).toEqual(expected)
  })

  it('skips non-existing values', () => {
    const array = [1, 2, 3, 4]
    const arrayLike = createArrayLikeFromArray([1, 2, 3, 4])
    delete (array as Record<number, number>)[2]
    delete arrayLike[2]

    let i = 0
    filter(array, () => {
      i += 1
    })
    expect(i).toBe(3)

    i = 0
    filter(arrayLike, () => {
      i += 1
    })
    expect(i).toBe(3)
  })

  it('passes the correct values to the callback', () => {
    const expectedValue = {}
    const arr = [expectedValue]
    const context = {}
    filter(
      arr,
      function (this: unknown, value: unknown, key: number, list: unknown[]) {
        expect(arguments.length).toBe(3)
        expect(value).toBe(expectedValue)
        expect(key).toBe(0)
        expect(list).toBe(arr)
        expect(this).toBe(context)
      },
      context,
    )
  })

  it('does not visit elements added to the array after it has begun', () => {
    const arr = [1, 2, 3]
    let i = 0
    filter(arr, (a: number) => {
      i += 1
      arr.push(a + 3)
    })
    expect(arr).toEqual([1, 2, 3, 4, 5, 6])
    expect(i).toBe(3)

    const arrayLike = createArrayLikeFromArray([1, 2, 3]) as {
      length: number
      [index: number]: number
    }
    i = 0
    filter(arrayLike, (a: number) => {
      i += 1
      arrayLike[arrayLike['length']] = a + 3
      arrayLike['length'] += 1
    })
    expect(Array.from(arrayLike)).toEqual([1, 2, 3, 4, 5, 6])
    expect(i).toBe(3)
  })

  it('does not visit elements deleted from the array after it has begun', () => {
    const arr = [1, 2, 3]
    const actual: Array<[number, unknown]> = []
    filter(arr, (x: unknown, i: number) => {
      actual.push([i, x])
      delete arr[1]
    })
    expect(actual).toEqual([
      [0, 1],
      [2, 3],
    ])
  })

  describe('empty array', () => {
    it('returns a new empty array', () => {
      const arr: unknown[] = []
      const actual = filter(arr, truthy)
      expect(actual).not.toBe(arr)
      expect(actual).toEqual(arr)
    })
  })

  it('list arg boxing', () => {
    let called = false
    filter('f', (item: string, _index: number, list: unknown) => {
      expect(item).toBe('f')
      expect(typeof list).toBe('object')
      expect(Object.prototype.toString.call(list)).toBe('[object String]')
      called = true
    })
    expect(called).toBe(true)
  })
})

/**
 * @file Tests for set-function-length NPM package override. Ported 1:1 from
 *   upstream v1.2.2 (2290d3ea):
 *   https://github.com/ljharb/set-function-length/blob/2290d3ea/test/index.js.
 */
import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: setFunctionLength,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('throws on non-functions', () => {
    const nonFunctions = [
      undefined,
      undefined,
      true,
      false,
      0,
      42,
      '',
      'foo',
      /a/g,
      [],
      {},
    ]
    for (let i = 0, { length } = nonFunctions; i < length; i += 1) {
      const nonFn = nonFunctions[i]
      expect(() => setFunctionLength(nonFn)).toThrow(TypeError)
    }
  })

  it('throws on non-integer lengths', () => {
    const nonIntegers = [
      undefined,
      undefined,
      true,
      false,
      '',
      'foo',
      /a/g,
      [],
      {},
      1.5,
      0xff_ff_ff_ff + 1,
    ]
    for (let i = 0, { length } = nonIntegers; i < length; i += 1) {
      const nonInt = nonIntegers[i]
      expect(() => setFunctionLength(function () {}, nonInt)).toThrow(TypeError)
    }
  })

  it('sets the length of a function', () => {
    const fns = [
      function zero() {},
      function one(_x: unknown) {},
      function two(_x: unknown, _y: unknown) {},
    ]
    for (let i = 0, { length } = fns; i < length; i += 1) {
      const fn = fns[i]!
      const origLength = fn.length
      const newLength = origLength * 2 + 12
      expect(setFunctionLength(fn, newLength)).toBe(fn)
      expect(fn.length).toBe(newLength)
    }
  })

  it('sets the length loosely', () => {
    const fn = function zero() {}
    expect(setFunctionLength(fn, 42, true)).toBe(fn)
    expect(fn.length).toBe(42)
  })
})

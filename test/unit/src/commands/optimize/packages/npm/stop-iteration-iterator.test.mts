/**
 * @file Tests for stop-iteration-iterator NPM package override. Ported 1:1 from
 *   upstream v1.1.0 (8bd65798):
 *   https://github.com/ljharb/stop-iteration-iterator/blob/8bd657987cf89d59ac9909a01a1a24b17e6171be/test/index.js.
 */

import { describe, expect, it } from 'vitest'

import path from 'node:path'

import { createNpmFallbackLoader } from '../../../../../../utils/npm-fallback.mts'
import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: stopIterationIterator,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('is a function', () => {
    expect(typeof stopIterationIterator).toBe('function')
  })

  it('throws a SyntaxError when StopIteration is not supported', () => {
    expect(() => stopIterationIterator()).toThrow(SyntaxError)
  })
})

describe(
  `${eco} > ${sockRegPkgName} legacy iterator completion`,
  { skip },
  () => {
    const load = createNpmFallbackLoader({
      disabledPaths: [],
      setupScript: 'globalThis.StopIteration = Error.prototype',
    })

    it('translates the sentinel and stops reading from the legacy iterator', () => {
      const entry = path.join(pkgPath, 'index.js')
      const wrap = load(entry)
      const failure = new Error('legacy read failed')
      const failing = wrap({
        next() {
          throw failure
        },
      })
      expect(() => failing.next()).toThrow(failure)
      expect(failing.next()).toEqual({ done: true, value: undefined })
      let calls = 0
      const source = wrap({
        next() {
          calls++
          if (calls === 1) {
            return 'first'
          }
          throw load.errors.Error.prototype
        },
      })
      expect(source.next()).toEqual({ done: false, value: 'first' })
      expect(source.next()).toEqual({ done: true, value: undefined })
      expect(source.next()).toEqual({ done: true, value: undefined })
      expect(calls).toBe(2)
    })
  },
)

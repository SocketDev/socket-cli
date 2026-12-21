/**
 * @file Tests for number-is-nan NPM package override. Ported 1:1 from upstream
 *   v1.0.1 (8982e8c4):
 *   https://github.com/sindresorhus/number-is-nan/blob/8982e8c42c724434bfa107f8bb65c19d4b16930d/test.js.
 */

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { createNpmFallbackLoader } from '../../../../../../utils/npm-fallback.mts'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: numberIsNan,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('returns true for NaN', () => {
    expect(numberIsNan(NaN)).toBe(true)
  })

  it('returns false for non-NaN values', () => {
    expect(numberIsNan()).toBe(false)
    expect(numberIsNan(true)).toBe(false)
    expect(numberIsNan(false)).toBe(false)
    expect(numberIsNan(undefined)).toBe(false)
    expect(numberIsNan(0)).toBe(false)
    expect(numberIsNan(Infinity)).toBe(false)
    expect(numberIsNan(-Infinity)).toBe(false)
    expect(numberIsNan('')).toBe(false)
    expect(numberIsNan('unicorn')).toBe(false)
    expect(numberIsNan({})).toBe(false)
    expect(numberIsNan([])).toBe(false)
  })
})

it.skipIf(skip)('preserves strict NaN checks without Number.isNaN', () => {
  const load = createNpmFallbackLoader({ disabledPaths: ['Number.isNaN'] })
  const isNaNValue: (value: unknown) => boolean = load(
    path.join(pkgPath, 'index.js'),
  )
  expect(isNaNValue(NaN)).toBe(true)
  expect(isNaNValue(Object(NaN))).toBe(false)
  expect(isNaNValue('NaN')).toBe(false)
  expect(isNaNValue(0)).toBe(false)
})

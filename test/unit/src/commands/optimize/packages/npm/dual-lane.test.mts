import { expect, it } from 'vitest'

import { createDualLaneCompare } from '../../../../../../utils/npm-package.mts'

it('accepts equivalent results and returns the primary value', () => {
  const primary = { count: Number.NaN, optional: undefined, values: [3n] }
  const shadow = { values: [3n], optional: undefined, count: Number.NaN }
  const compare = createDualLaneCompare(
    'fixture',
    () => primary,
    'index.cjs',
    () => shadow,
    'index.js',
  )
  expect(compare()).toBe(primary)
})

it('distinguishes a missing property, different numbers, and an array hole', () => {
  const sparse: unknown[] = []
  sparse.length = 1
  for (const [primary, shadow] of [
    [{ optional: undefined }, {}],
    [{ count: Number.NaN }, { count: Number.POSITIVE_INFINITY }],
    [sparse, [undefined]],
  ]) {
    const compare = createDualLaneCompare(
      'fixture',
      () => primary,
      'index.cjs',
      () => shadow,
      'index.js',
    )
    expect(compare).toThrow('entry lanes disagree')
  }
})

it('reports a different error class and preserves the primary error when classes agree', () => {
  const primary = new TypeError('bad input')
  const compare = (shadow: Error) =>
    createDualLaneCompare(
      'fixture',
      () => {
        throw primary
      },
      'index.cjs',
      () => {
        throw shadow
      },
      'index.js',
    )
  expect(compare(new TypeError('different wording'))).toThrow(primary)
  expect(compare(new RangeError('bad input'))).toThrow('entry lanes disagree')
})

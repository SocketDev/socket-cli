/**
 * @file Tests for aggregate-error NPM package override.
 */

import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: AggregateError,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('should create AggregateError with array of errors', () => {
    const errors = [new Error('error 1'), new Error('error 2')]
    const aggregateError = new AggregateError(errors)

    expect(aggregateError).toBeInstanceOf(Error)
    expect(aggregateError.message).toContain('error 1')
    expect(aggregateError.message).toContain('error 2')
    expect(Array.isArray(aggregateError.errors)).toBe(true)
    expect(aggregateError.errors.length).toBe(2)
  })

  it('should accept custom message', () => {
    const errors = [new Error('error 1')]
    const message = 'Multiple errors occurred'
    const aggregateError = new AggregateError(errors, message)

    expect(aggregateError.message).toBe(message)
    expect(aggregateError.errors.length).toBe(1)
  })

  it('should handle empty errors array', () => {
    const aggregateError = new AggregateError([])

    expect(Array.isArray(aggregateError.errors)).toBe(true)
    expect(aggregateError.errors.length).toBe(0)
  })

  it('instances are iterable like upstream majors 1-3', () => {
    const err = new AggregateError([new Error('one'), 'two'])
    const spread = [...err]
    expect(spread.length).toBe(2)
    expect(spread[0]).toBeInstanceOf(Error)
    expect(spread).toEqual(err.errors)
  })
})

it.skipIf(skip)('recognizes native aggregate errors via instanceof', () => {
  const native = new globalThis.AggregateError([new Error('one')], 'multiple')
  expect(native instanceof AggregateError).toBe(true)
  expect(new Error('one') instanceof AggregateError).toBe(false)
})
